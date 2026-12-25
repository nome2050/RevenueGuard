"""The audit agents' own tools. The agent decides what to test and how to work it out; code computes every amount and
accepts a finding only with proof: the rule is the supplier's, its quote is in its document, the invoice exists, and every
number the calculation uses is printed on the invoice or in the rule."""
import ast
import hashlib
import json
import operator

from langchain_core.tools import tool

from . import db
from .contracts import flat

OPS = {ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul, ast.Div: operator.truediv}
FUNCS = {"min": min, "max": max, "round": round}


def _tree(expression: str) -> ast.Expression:
    if len(expression) > 500:
        raise ValueError("not a calculation: keep it under 500 characters")
    try:
        return ast.parse(expression, mode="eval")
    except Exception:  # syntax errors, and nesting too deep to parse
        raise ValueError("not a calculation")


def calculate(expression: str) -> float:
    """+ - * / ( ), numbers, min, max and round. Nothing else is ever run."""
    def value(n):
        if isinstance(n, ast.Constant) and type(n.value) in (int, float):
            out = n.value
        elif isinstance(n, ast.BinOp) and type(n.op) in OPS:
            try:
                out = OPS[type(n.op)](value(n.left), value(n.right))
            except ZeroDivisionError:
                raise ValueError("not a calculation: division by zero")
        elif isinstance(n, ast.UnaryOp) and isinstance(n.op, ast.USub):
            out = -value(n.operand)
        elif isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id in FUNCS and not n.keywords:
            out = FUNCS[n.func.id](*map(value, n.args))
        else:
            raise ValueError("not a calculation: only numbers, + - * / ( ), min, max and round")
        if abs(out) > 1e12:
            raise ValueError("not a calculation: the number is too large")
        return out
    try:
        return float(value(_tree(expression).body))
    except ValueError:
        raise
    except Exception as e:  # min(), round(1, 2, 3), nesting too deep … are refused, never a crash
        raise ValueError(f"not a calculation: {type(e).__name__}")


def numbers_in(expression: str) -> set[float]:
    return {float(n.value) for n in ast.walk(_tree(expression)) if isinstance(n, ast.Constant) and type(n.value) in (int, float)}


def rule_key(invoice_no: str, line_no: int, quote: str) -> str:
    """A finding's id from what it is about, not from database ids, so it stays the same when a contract is read again."""
    return f"rule:{invoice_no}:{line_no}:{hashlib.sha1(flat(quote).encode()).hexdigest()[:10]}"


def tools_for(supplier: str, covered_by: list[dict]) -> tuple[list, list[dict]]:
    """The tools of one supplier's audit agent, and the list its proposals go to.
    covered_by: the cases the six checks found for this supplier, now and in earlier runs, so nothing is claimed twice."""
    covered = {(c["invoice_no"], c.get("line_no") or 0) for c in covered_by}
    # A copy of another invoice covers all of it; a whole-invoice tax or sums case covers only the invoice as a whole
    copies = {c["invoice_no"] for c in covered_by if c.get("check") == "duplicate"}
    proposals: list[dict] = []

    @tool
    def list_rules() -> str:
        """Every rule in this supplier's contracts: id, kind, what it covers, its numbers and its exact quote."""
        rows = db.rows("SELECT id, document, kind, description, applies_to, numbers, quote, effective_from FROM contract_rules WHERE supplier=?", (supplier,))
        return json.dumps({"supplier": supplier, "rules": [r | {"numbers": json.loads(r["numbers"] or "{}")} for r in rows]}, ensure_ascii=False)

    @tool("calculate")
    def calculate_tool(expression: str) -> str:
        """Work something out: + - * / ( ), min, max and round. Use it for every amount; never compute in your head."""
        try:
            return f"{calculate(expression):,.4f}".rstrip("0").rstrip(".")
        except ValueError as e:
            return str(e)

    @tool
    def propose_finding(invoice_no: str, rule_id: int, expression: str, reason: str, line_no: int = 0) -> str:
        """Propose that an invoice breaks a contract rule. expression: how much was overpaid, as a calculation that uses
        the rule's numbers and the invoice's own figures, for example "120 * (0.05 - 0.0412)". line_no: the invoice line,
        or 0 for the whole invoice. Code checks the proof and works out the amount; you never state an amount."""
        rule = db.one("SELECT * FROM contract_rules WHERE id=?", (rule_id,))
        inv = db.one("SELECT * FROM invoices WHERE invoice_no=?", (invoice_no,))
        line_no = line_no or 0
        if not rule or rule["supplier"] != supplier:
            return f"Refused: there is no rule {rule_id} for {supplier}. Use list_rules."
        if not inv:
            return f"Refused: there is no invoice {invoice_no}."
        if inv["supplier"] != supplier:
            return f"Refused: {invoice_no} is another supplier's invoice."
        lines = db.rows("SELECT line_no, quantity, unit_price, amount FROM invoice_lines WHERE invoice_no=?", (invoice_no,))
        line = next((l for l in lines if l["line_no"] == line_no), None)
        if line_no and not line:
            return f"Refused: {invoice_no} has no line {line_no}."
        document = db.one("SELECT text FROM files WHERE name=?", (rule["document"],))
        if not document or flat(rule["quote"]) not in flat(document["text"]):
            return "Refused: the rule's quote is no longer in its document."
        # A line case covers that line; a whole-invoice case covers every line; a whole-invoice proposal needs a case-free invoice
        if invoice_no in copies or (invoice_no, line_no) in covered or (not line_no and any(c[0] == invoice_no for c in covered)):
            return f"Refused: the standard checks already cover {invoice_no}{f' line {line_no}' if line_no else ''}. Look for something else."
        if any(p["invoice_no"] == invoice_no and p["line_no"] != line_no and 0 in (p["line_no"], line_no) for p in proposals):
            return "Refused: you already proposed a finding on this invoice. A line and its whole invoice cannot both be claimed."
        try:
            amount, used = round(calculate(expression), 2), numbers_in(expression)
        except ValueError as e:
            return f"Refused: {e}."
        if amount <= 0:
            return "Refused: the amount must be more than zero."
        # The proof: the calculation joins a rule figure with this invoice's own figures, and stays within what was billed
        billed = line["amount"] if line else inv["total"]
        facts = {abs(v) for l in ([line] if line else lines) for k, v in l.items() if k != "line_no"} | ({inv["total"], inv["tax"]} if not line else set())
        terms = {float(v) for v in json.loads(rule["numbers"] or "{}").values()}
        weak = [why for why, bad in [
            ("it is a single figure, not a calculation", len(used) < 2),
            ("it uses none of the rule's numbers", not used & terms),
            ("it uses none of this invoice's own figures", not used & facts),
            (f"it uses {', '.join(f'{n:g}' for n in sorted(used - facts - terms - {0.0, 1.0, 100.0}))}, printed neither on the invoice nor in the rule", used - facts - terms - {0.0, 1.0, 100.0}),
            (f"it is more than the {billed:,.2f} billed", amount > billed + 0.005),
            (f"the rule starts on {rule['effective_from']}, after the invoice date", (rule["effective_from"] or "") > (inv["invoice_date"] or ""))] if bad]
        key, old = rule_key(invoice_no, line_no, rule["quote"]), next((p for p in proposals if (p["invoice_no"], p["line_no"]) == (invoice_no, line_no)), None)
        if old and (old["proved"] or weak):
            return "Refused: you already proposed a finding on this " + ("line." if line_no else "invoice.")
        if old:  # a corrected, proved version replaces the weak one
            proposals.remove(old)
        proposals.append({"id": key, "invoice_no": invoice_no, "rule_id": rule_id, "line_no": line_no, "expression": expression, "amount": amount,
                          "reason": reason, "proved": not weak, "why": "; ".join(weak)})
        return (f"Accepted: {amount:,.2f}, at most what is left to claim on the invoice"
                + (f", but a person must judge it: {proposals[-1]['why']}." if weak else "."))

    return [list_rules, calculate_tool, propose_finding], proposals
