"""The six checks and all the money maths. No AI in this file.

scan()   finds everything that looks wrong.
settle() works out what one finding is really worth.
"""
import re

from . import db

CHECKS = {"duplicate": "Duplicate payments", "price": "Contract pricing violations", "fee": "Incorrect service charges",
          "discount": "Missed contractual discounts", "math": "Invoice does not add up", "tax": "Wrong tax"}
TAX = r"(?:VAT|GST|(?:sales |value added )?tax|ضريبة القيمة المضافة)"
# In a contract, "tax" alone may be another tax, such as withholding tax
VAT = r"(?:VAT|GST|sales tax|value[- ]added tax|ضريبة القيمة المضافة)"
# An invoice line and a contract term are the same item if they share a code, or a name.
SAME = "t.supplier=i.supplier AND ((l.code<>'' AND t.code=l.code) OR lower(t.name)=lower(l.description))"
INVOICE = "i.supplier, i.invoice_no, i.invoice_date, i.po_number"


def suppliers() -> list[str]:
    return [r["supplier"] for r in db.rows("SELECT DISTINCT supplier FROM invoices ORDER BY 1")]


def scan(wanted: list[str], names: list[str], own: bool = False) -> list[dict]:
    """own: judge each invoice only by what is printed on it, without its contract."""
    blank = {"line_no": None, "code": "", "description": "", "related_invoice": None, "own": own}
    return [blank | r | {"check": c, "id": f"{c}:{r['invoice_no']}:{r.get('line_no') or 0}"}
            for c in CHECKS if c in wanted for r in (_tax(own) if c == "tax" else SCANS[c]()) if r["supplier"] in names]


def _duplicates():
    # Paid more than the invoice total
    yield from db.rows(f"""
        SELECT {INVOICE}, COUNT(*) || ' payments add up to ' || printf('%,.2f', SUM(p.amount)) || ' on an invoice of ' || printf('%,.2f', i.total) AS signal
        FROM invoices i JOIN payments p ON p.invoice_no=i.invoice_no AND p.supplier=i.supplier AND p.type='payment'
        GROUP BY i.invoice_no HAVING SUM(p.amount) > i.total + 0.01""")
    # Two invoice numbers with the same amount within 45 days
    yield from db.rows("""
        SELECT b.supplier, b.invoice_no, b.invoice_date, b.po_number, a.invoice_no AS related_invoice,
               'Same amount (' || printf('%,.2f', b.total) || ') as invoice ' || a.invoice_no || ', ' || CAST(julianday(b.invoice_date)-julianday(a.invoice_date) AS INT) || ' days apart' AS signal
        FROM invoices a JOIN invoices b ON a.supplier=b.supplier AND ABS(a.total-b.total)<0.01 AND (a.invoice_date, a.invoice_no) < (b.invoice_date, b.invoice_no)
         AND julianday(b.invoice_date)-julianday(a.invoice_date) <= 45
        GROUP BY b.invoice_no""")


def _prices():
    # Above any contract price valid until that day. Whether an amendment allows it is for the investigator to find out.
    return db.rows(f"""
        SELECT {INVOICE}, l.line_no, l.code, l.description, 'Charged ' || printf('%,.2f', l.unit_price) || ', contract says ' || printf('%,.2f', MIN(t.amount)) AS signal
        FROM invoice_lines l JOIN invoices i USING(invoice_no) JOIN contract_terms t ON t.type='price' AND {SAME} AND COALESCE(t.effective_from,'') <= i.invoice_date
        WHERE l.unit_price > t.amount + 0.001 GROUP BY l.invoice_no, l.line_no""")


def _fees():
    return db.rows(f"""
        SELECT {INVOICE}, l.line_no, l.code, l.description, l.description || ' of ' || printf('%,.2f', l.amount)
               || CASE WHEN t.id IS NULL THEN ' is not in the contract' ELSE ' is above the cap of ' || printf('%,.2f', t.amount) END AS signal
        FROM invoice_lines l JOIN invoices i USING(invoice_no) LEFT JOIN contract_terms t ON t.type='fee' AND {SAME}
        WHERE l.amount > 0 AND NOT EXISTS (SELECT 1 FROM contract_terms t WHERE t.type='price' AND {SAME})
          AND (l.amount > t.amount + 0.01 OR (t.id IS NULL AND EXISTS (SELECT 1 FROM contract_terms b WHERE b.supplier=i.supplier AND b.type='other_charges_barred')))
        GROUP BY l.invoice_no, l.line_no""")


def _discounts():
    # MAX picks the highest step of the discount that the quantity reaches
    yield from db.rows(f"""
        SELECT {INVOICE}, l.line_no, l.code, l.description, MAX(t.min_quantity),
               printf('%,d', l.quantity) || ' units ordered, but the ' || printf('%g', t.percent) || '% volume discount is missing' AS signal
        FROM invoice_lines l JOIN invoices i USING(invoice_no) JOIN contract_terms t ON t.type='volume_discount' AND t.supplier=i.supplier AND l.quantity >= t.min_quantity
        WHERE l.amount > 0 AND NOT EXISTS (SELECT 1 FROM invoice_lines d WHERE d.invoice_no=l.invoice_no AND d.amount<0)
        GROUP BY l.invoice_no, l.line_no""")
    yield from db.rows(f"""
        SELECT {INVOICE}, 'Paid in full after ' || CAST(julianday(MIN(p.payment_date))-julianday(i.invoice_date) AS INT) || ' days, without the ' || printf('%g', t.percent) || '% early payment discount' AS signal
        FROM invoices i JOIN contract_terms t ON t.type='early_payment_discount' AND t.supplier=i.supplier
        JOIN payments p ON p.invoice_no=i.invoice_no AND p.supplier=i.supplier AND p.type='payment'
        GROUP BY i.invoice_no HAVING julianday(MIN(p.payment_date))-julianday(i.invoice_date) <= t.days AND SUM(p.amount) > i.total*(1-t.percent/100.0) + 0.01""")


def _math():
    yield from db.rows(f"""
        SELECT {INVOICE}, l.line_no, l.code, l.description, 'confirmed' AS verdict, 'The line is multiplied wrongly.' AS why, printf('%,.10g', l.quantity) || ' × '
               || printf('%,.2f', l.unit_price) || ' is ' || printf('%,.2f', l.quantity*l.unit_price) || ', but the line says ' || printf('%,.2f', l.amount) AS signal
        FROM invoice_lines l JOIN invoices i USING(invoice_no) WHERE l.amount > ROUND(l.quantity*l.unit_price, 2) + 0.02""")
    yield from db.rows(f"""
        SELECT {INVOICE}, 'confirmed' AS verdict, 'The final total is higher than its own lines and tax.' AS why,
               'The lines and tax add up to ' || printf('%,.2f', SUM(l.amount)+i.tax) || ', but the total says ' || printf('%,.2f', i.total) AS signal
        FROM invoices i JOIN invoice_lines l USING(invoice_no) GROUP BY i.invoice_no HAVING i.total > SUM(l.amount) + i.tax + 0.02""")


def _tax(own: bool = False):
    for i in db.rows("SELECT i.*, SUM(l.amount) AS net, COUNT(*) AS n FROM invoices i JOIN invoice_lines l USING(invoice_no) WHERE i.tax > 0 GROUP BY i.invoice_no"):
        rule = tax_rule(i, own)
        if rule and i["tax"] > i["net"] * rule["rate"] / 100 + 0.05 + 0.01 * i["n"]:  # suppliers may round the tax of each line
            yield {k: i[k] for k in ("supplier", "invoice_no", "invoice_date", "po_number")} | {
                "signal": f"Tax of {i['tax']:,.2f} was charged on {i['net']:,.2f}, but {rule['says']}", "why": "The tax is higher than the stated rate allows.",
                "verdict": "confirmed" if rule["rate"] else "needs_review"}


SCANS = {"duplicate": _duplicates, "price": _prices, "fee": _fees, "discount": _discounts, "math": _math, "tax": _tax}


def tax_rate(text: str, tax: str = TAX) -> float | None:
    """The tax rate a text states. None if it states none, or more than one."""
    found = re.findall(rf"\b{tax}\b[^\n%\d]{{0,30}}(\d{{1,2}}(?:\.\d+)?)\s*%|(\d{{1,2}}(?:\.\d+)?)\s*%\s*{tax}\b", text, re.I)
    rates = {float(a or b) for a, b in found}
    return rates.pop() if len(rates) == 1 else None


def tax_rule(inv: dict, own: bool = False) -> dict | None:
    """The tax rate that should have been used: from the contract, or else the one printed on the invoice."""
    for d in [] if own else db.rows("SELECT name, text FROM files WHERE supplier=? AND kind IN ('contract','amendment')", (inv["supplier"],)):
        for sentence in re.split(r"(?<=[.;])\s+(?!\d)", d["text"]):
            clause = {"document": d["name"], "quote": sentence}
            if re.search(rf"(?<!not )\binclu(?:de|des|ding|sive of) (?:all )?{TAX}\b", sentence, re.I):
                return {"rate": 0, "says": "the contract says prices already include tax", "clause": clause}
            if (rate := tax_rate(sentence, VAT)) is not None:
                return {"rate": rate, "says": f"the contract says {rate:g}%", "clause": clause}
    if inv["tax_rate"] is not None:
        return {"rate": inv["tax_rate"], "says": f"the invoice itself says {inv['tax_rate']:g}%", "clause": None}
    return None


def term(lead: dict, type_: str, quantity: float = 1e12) -> dict | None:
    """The contract term for this finding, in the version valid on the invoice date."""
    named = type_ in ("price", "fee")
    return db.one("""SELECT * FROM contract_terms WHERE supplier=? AND type=? AND (? OR (code<>'' AND code=?) OR lower(name)=lower(?))
                     AND COALESCE(effective_from,'') <= ? AND COALESCE(min_quantity,0) <= ?
                     ORDER BY min_quantity DESC, COALESCE(effective_from,'') DESC, id LIMIT 1""",
                  (lead["supplier"], type_, not named, lead["code"], lead["description"], lead["invoice_date"], quantity))


def settle(lead: dict, claimed: float = 0, credited: float = 0) -> dict:
    """The amount to claim back, step by step, and the clause behind it.

    claimed and credited: money and refunds already used by other findings on the same invoice.
    """
    no, check = lead["invoice_no"], lead["check"]
    inv = db.one("SELECT i.*, (SELECT SUM(amount) FROM invoice_lines WHERE invoice_no=i.invoice_no) AS net FROM invoices i WHERE invoice_no=?", (no,))
    line = db.one("SELECT * FROM invoice_lines WHERE invoice_no=? AND line_no=?", (no, lead["line_no"]))
    pays = db.rows("SELECT * FROM payments WHERE invoice_no=? AND supplier=?", (no, lead["supplier"]))
    paid = sum(p["amount"] for p in pays if p["type"] == "payment")
    refunded = sum(p["amount"] for p in pays if p["type"] == "refund")
    clause, rule = None, tax_rule(inv, lead.get("own", False))
    if line:  # a wrong multiplication is claimed by its own check, so the others use the lower amount
        qty, right = line["quantity"], round(line["quantity"] * line["unit_price"], 2)
        billed = min(line["amount"], right)

    if check == "duplicate":
        clause = term(lead, "refund_right")
        steps = [("Paid in total", paid) if pays else ("Billed again, not paid yet", inv["total"])] + ([] if lead["related_invoice"] else [("Invoice total", -inv["total"])])
    elif check == "price":
        clause = term(lead, "price")
        steps = [(f"Charged: {qty:,.10g} × {line['unit_price']:,.2f}", billed), (f"Contract: {qty:,.10g} × {clause['amount']:,.2f}", -qty * clause["amount"])]
    elif check == "fee":
        cap = term(lead, "fee")
        clause = cap or term(lead, "other_charges_barred")
        steps = [(f"Charged: {line['description']}", billed)] + ([("Most the contract allows", -cap["amount"])] if cap else [])
    elif check == "discount" and line:
        clause = term(lead, "volume_discount", qty)
        steps = [(f"{clause['percent']:g}% of {line['amount']:,.2f}", line["amount"] * clause["percent"] / 100)]
    elif check == "discount":
        clause = term(lead, "early_payment_discount")
        steps = [(f"{clause['percent']:g}% of {inv['total']:,.2f}", inv["total"] * clause["percent"] / 100)]
        if paid < inv["total"]:
            steps.append(("Discount already taken", paid - inv["total"]))
    elif check == "math" and line:
        steps = [("The line says", line["amount"]), (f"{qty:,.10g} × {line['unit_price']:,.2f}", -right)]
    elif check == "math":
        steps = [("The total says", inv["total"]), ("Lines added up", -inv["net"]), ("Tax", -inv["tax"])]
    else:
        clause = rule["clause"]
        steps = [("Tax charged", inv["tax"]), (f"Tax due: {rule['rate']:g}% of {inv['net']:,.2f}", -inv["net"] * rule["rate"] / 100)]

    if line and inv["tax"] and inv["net"] > 0:  # tax was paid on the overcharge too
        share = min(inv["tax"] / inv["net"], rule["rate"] / 100 if rule else 1)
        steps.append((f"Tax on it ({share * 100:.3g}%)", sum(v for _, v in steps) * share))
    owed = max(0, sum(v for _, v in steps))
    credit = min(owed, max(0, refunded - credited))
    if credit:
        steps.append(("Already refunded", -credit))
    unpaid = not pays  # billed too much, but there is still time to stop the payment
    room = max(0, (inv["total"] if unpaid else paid - refunded) - claimed)
    if owed - credit > room + 0.005:
        steps.append(("Not paid, or already in another claim", room - owed + credit))
    return {"amount": round(min(owed - credit, room), 2), "credit": credit, "unpaid": unpaid,
            "steps": [{"label": a, "value": round(v, 2)} for a, v in steps],
            "clause": {k: clause[k] for k in ("document", "quote")} if clause else None}


def gaps() -> list[str]:
    """What could not be checked. Saying nothing would look like a clean result."""
    out = []
    if names := [r["supplier"] for r in db.rows("SELECT DISTINCT supplier FROM invoices WHERE supplier NOT IN (SELECT supplier FROM contract_terms WHERE type='price')")]:
        out.append("No contract prices were found for " + ", ".join(names) + ". Their prices and extra charges could not be checked.")
    if n := sum(tax_rule(i) is None for i in db.rows("SELECT * FROM invoices WHERE tax > 0")):
        out.append(f"The tax rate of {n} invoice(s) could not be checked: neither the invoice nor the contract states one.")
    for r in db.rows("SELECT i.invoice_no, i.total, SUM(l.amount)+i.tax AS due FROM invoices i JOIN invoice_lines l USING(invoice_no) GROUP BY i.invoice_no HAVING due > i.total + 0.02"):
        out.append(f"{r['invoice_no']} does not add up, in your favour: its lines and tax make {r['due']:,.2f}, but its total is {r['total']:,.2f}.")
    if n := db.one("SELECT COUNT(*) n FROM payments p WHERE NOT EXISTS (SELECT 1 FROM invoices i WHERE i.invoice_no=p.invoice_no AND i.supplier=p.supplier)")["n"]:
        out.append(f"{n} payment(s) could not be matched to an invoice. Add the missing invoices to check them.")
    return out
