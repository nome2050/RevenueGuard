"""The six checks and all the money maths. No AI in this file.

scan()   finds everything that looks wrong.
settle() works out what one finding is really worth.
"""
import json
import re

from . import db, printed

CHECKS = {"duplicate": "Duplicate payments", "price": "Contract pricing violations", "fee": "Incorrect service charges",
          "discount": "Missed contractual discounts", "math": "Invoice does not add up", "tax": "Wrong tax"}
TAX = r"(?:VAT|GST|(?:sales |value added )?tax|TVA|MwSt|USt|IVA|BTW|MVA|KDV|ضريبة القيمة المضافة)"
# In a contract, "tax" alone may be another tax, such as withholding tax
VAT = r"(?:VAT|GST|sales tax|value[- ]added tax|ضريبة القيمة المضافة)"
# An invoice line and a contract term are the same item if they share a code, or a name.
SAME = "t.supplier=i.supplier AND ((l.code<>'' AND t.code=l.code) OR lower(t.name)=lower(l.description))"
INVOICE = "i.supplier, i.invoice_no, i.invoice_date, i.po_number"
IN_TIME = "julianday(p.payment_date)-julianday(i.invoice_date) <= t.days"


# A line may differ from quantity × price by the rounding of a price printed with two decimals, but never by more than a unit of money
SLACK = "0.02 + MIN(0.005*ABS(l.quantity), 1)"


def slack(quantity: float) -> float:
    return 0.02 + min(0.005 * abs(quantity), 1)


def suppliers() -> list[str]:
    return [r["supplier"] for r in db.rows("SELECT DISTINCT supplier FROM invoices ORDER BY 1")]


def scan(wanted: list[str], names: list[str], own: bool = False) -> list[dict]:
    """own: judge each invoice only by what is printed on it, without its contract."""
    blank = {"line_no": None, "code": "", "description": "", "related_invoice": None, "own": own}
    leads = [blank | r | {"check": c, "id": f"{c}:{r['invoice_no']}:{r.get('line_no') or 0}"}
             for c in CHECKS if c in wanted for r in (_tax(own) if c == "tax" else SCANS[c]()) if r["supplier"] in names]
    # A copy that was also paid twice is flagged by both duplicate queries. Keep the copy: its claim covers both.
    return list({x["id"]: x for x in leads}.values())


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
        FROM invoices a JOIN invoices b ON a.supplier=b.supplier AND a.currency=b.currency AND b.total > 0 AND ABS(a.total-b.total)<0.01 AND (a.invoice_date, a.invoice_no) < (b.invoice_date, b.invoice_no)
         AND julianday(b.invoice_date)-julianday(a.invoice_date) <= 45
        GROUP BY b.invoice_no""")


def _prices():
    # Above any contract price valid until that day. Whether an amendment allows it is for the investigator to find out.
    return db.rows(f"""
        SELECT {INVOICE}, l.line_no, l.code, l.description, 'Charged ' || printf('%,.2f', l.unit_price) || ', contract says ' || printf('%,.2f', MIN(t.amount)) AS signal
        FROM invoice_lines l JOIN invoices i USING(invoice_no) JOIN contract_terms t ON t.type='price' AND {SAME} AND COALESCE(t.effective_from,'') <= i.invoice_date
        WHERE l.amount > 0 AND l.unit_price > t.amount + 0.001 GROUP BY l.invoice_no, l.line_no""")


def _fees():
    return db.rows(f"""
        SELECT {INVOICE}, l.line_no, l.code, l.description, l.description || ' of ' || printf('%,.2f', l.amount)
               || CASE WHEN t.id IS NULL THEN ' is not in the contract' ELSE ' is above the cap of ' || printf('%,.2f', t.amount) END AS signal
        FROM invoice_lines l JOIN invoices i USING(invoice_no) LEFT JOIN contract_terms t ON t.type='fee' AND {SAME} AND COALESCE(t.effective_from,'') <= i.invoice_date
        WHERE l.amount > 0 AND NOT EXISTS (SELECT 1 FROM contract_terms t WHERE t.type='price' AND {SAME})
          AND (l.amount > t.amount + 0.01 OR (t.id IS NULL AND EXISTS (SELECT 1 FROM contract_terms b WHERE b.supplier=i.supplier AND b.type='other_charges_barred')))
        GROUP BY l.invoice_no, l.line_no""")


def _discounts():
    # MAX picks the highest step of the discount that the quantity reaches
    yield from db.rows(f"""
        SELECT {INVOICE}, l.line_no, l.code, l.description, MAX(t.min_quantity),
               printf('%,d', l.quantity) || ' units ordered, but the ' || printf('%g', t.percent) || '% volume discount is missing' AS signal
        FROM invoice_lines l JOIN invoices i USING(invoice_no) JOIN contract_terms t ON t.type='volume_discount' AND t.supplier=i.supplier AND l.quantity >= t.min_quantity
         AND (COALESCE(t.code,'')='' OR t.code=l.code)
        WHERE l.amount > 0 AND l.invoice_no NOT IN (SELECT invoice_no FROM invoice_lines WHERE amount<0)  -- once, not once per line
        GROUP BY l.invoice_no, l.line_no""")
    yield from db.rows(f"""
        SELECT {INVOICE}, 'Paid in full after ' || CAST(julianday(MAX(CASE WHEN {IN_TIME} THEN p.payment_date END))-julianday(i.invoice_date) AS INT) || ' days, without the ' || printf('%g', t.percent) || '% early payment discount' AS signal
        FROM invoices i JOIN contract_terms t ON t.type='early_payment_discount' AND t.supplier=i.supplier
        JOIN payments p ON p.invoice_no=i.invoice_no AND p.supplier=i.supplier AND p.type='payment'
        GROUP BY i.invoice_no HAVING SUM(CASE WHEN {IN_TIME} THEN p.amount END) >= i.total*(1-t.percent/100.0) - 0.01
                                 AND SUM(p.amount) > i.total*(1-t.percent/100.0) + 0.01""")


def _math():
    yield from db.rows(f"""
        SELECT {INVOICE}, l.line_no, l.code, l.description,
               -- where the AI copied the numbers from an unusual layout, a person looks at the page first
               CASE WHEN json_extract(d.body,'$.copied') THEN 'needs_review' ELSE 'confirmed' END AS verdict,
               CASE WHEN json_extract(d.body,'$.copied') THEN 'The line is multiplied wrongly, or its quantity or price is printed in another unit. Look at the invoice.' ELSE 'The line is multiplied wrongly.' END AS why, printf('%,.10g', l.quantity) || ' × '
               || printf('%,.2f', l.unit_price) || ' is ' || printf('%,.2f', l.quantity*l.unit_price) || ', but the line says ' || printf('%,.2f', l.amount) AS signal
        FROM invoice_lines l JOIN invoices i USING(invoice_no) LEFT JOIN invoice_details d USING(invoice_no) WHERE l.amount > ROUND(l.quantity*l.unit_price, 2) + {SLACK}""")
    yield from db.rows(f"""
        SELECT {INVOICE}, 'confirmed' AS verdict, 'The final total is higher than its own lines and tax.' AS why,
               'The lines and tax add up to ' || printf('%,.2f', SUM(l.amount)+i.tax) || ', but the total says ' || printf('%,.2f', i.total) AS signal
        FROM invoices i JOIN invoice_lines l USING(invoice_no) GROUP BY i.invoice_no HAVING i.total > SUM(l.amount) + i.tax + 0.02""")


def _tax(own: bool = False):
    seen = {}  # a line that takes less than 1 off is rounding, which no tax is worked out on
    for i in db.rows("SELECT i.*, SUM(CASE WHEN l.amount > -1 AND l.amount < 0 THEN 0 ELSE l.amount END) AS net, COUNT(*) AS n FROM invoices i JOIN invoice_lines l USING(invoice_no) WHERE i.tax > 0 GROUP BY i.invoice_no"):
        rule = tax_rule(i, own, seen)
        if rule and i["tax"] > i["net"] * rule["rate"] / 100 + 0.05 + 0.01 * i["n"]:  # suppliers may round the tax of each line
            yield {k: i[k] for k in ("supplier", "invoice_no", "invoice_date", "po_number")} | {
                "signal": f"Tax of {i['tax']:,.2f} was charged on {i['net']:,.2f}, but {rule['says']}", "why": "The tax is higher than the stated rate allows.",
                "verdict": "confirmed" if rule["rate"] else "needs_review"}


SCANS = {"duplicate": _duplicates, "price": _prices, "fee": _fees, "discount": _discounts, "math": _math, "tax": _tax}


def tax_rate(text: str, tax: str = TAX) -> float | None:
    """The tax rate a text states. None if it states none, or more than one."""
    found = re.findall(rf"\b{tax}\b[^\n%\d]{{0,30}}(\d{{1,2}}(?:[.,]\d+)?)\s*%|(?<![\d.,])(\d{{1,2}}(?:[.,]\d+)?)\s*%\s*{tax}\b", text, re.I)
    rates = {float((a or b).replace(",", ".")) for a, b in found}
    return rates.pop() if len(rates) == 1 else None


def contract_tax(supplier: str) -> dict | None:
    """The tax rule in a supplier's contracts, or None."""
    for d in db.rows("SELECT name, text FROM files WHERE supplier=? AND kind IN ('contract','amendment')", (supplier,)):
        for sentence in re.split(r"(?<=[.;])\s+(?!\d)", d["text"]):
            clause = {"document": d["name"], "quote": sentence}
            if re.search(rf"(?<!not )(?<!n't )(?<!n’t )\binclu(?:de|des|ding|sive of) (?:all )?{TAX}\b", sentence, re.I):
                return {"rate": 0, "says": "the contract says prices already include tax", "clause": clause}
            if (rate := tax_rate(sentence, VAT)) is not None:
                return {"rate": rate, "says": f"the contract says {rate:g}%", "clause": clause}
    return None


def tax_rule(inv: dict, own: bool = False, seen: dict | None = None) -> dict | None:
    """The tax rate that should have been used: from the contract, or else the one printed on the invoice.
    seen: contract rules already looked up, per supplier, when many invoices are checked in one go."""
    if not own:
        seen = {} if seen is None else seen
        if inv["supplier"] not in seen:
            seen[inv["supplier"]] = contract_tax(inv["supplier"])
        if rule := seen[inv["supplier"]]:
            return rule
    if inv["tax_rate"] is not None:
        return {"rate": inv["tax_rate"], "says": f"the invoice itself says {inv['tax_rate']:g}%", "clause": None}
    return None


def term(lead: dict, type_: str, quantity: float = 1e12) -> dict | None:
    """The contract term for this finding, in the version valid on the invoice date."""
    named = type_ in ("price", "fee")
    return db.one("""SELECT * FROM contract_terms WHERE supplier=? AND type=? AND (? OR (code<>'' AND code=?) OR lower(name)=lower(?))
                     AND (type<>'volume_discount' OR COALESCE(code,'')='' OR code=?)
                     AND COALESCE(effective_from,'') <= ? AND COALESCE(min_quantity,0) <= ?
                     ORDER BY min_quantity DESC, COALESCE(effective_from,'') DESC, id LIMIT 1""",
                  (lead["supplier"], type_, not named, lead["code"], lead["description"], lead["code"], lead["invoice_date"], quantity))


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
        # The discount is owed on what the line should have cost, not on an overcharge that is claimed separately
        base = min(billed, qty * price["amount"]) if (price := term(lead, "price")) else billed
        steps = [(f"{clause['percent']:g}% of {base:,.2f}", base * clause["percent"] / 100)]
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


def doubts(no: str | None) -> list[str]:
    """What could not be proven when this invoice was read, until a person checks it."""
    row = db.one("SELECT body FROM invoice_details WHERE invoice_no=?", (no,))
    return json.loads(row["body"]).get("doubts", []) if row else []


def unsure(lead: dict, document: str | None) -> str | None:
    """Why no error on this invoice may be called certain, or None. document: the contract the finding rests on."""
    for no in filter(None, (lead["invoice_no"], lead.get("related_invoice"))):
        if why := doubts(no):
            return f"Invoice {no} was not read with certainty ({'; '.join(why)}). Compare it with the document first."
    billed = db.one("SELECT currency FROM invoices WHERE invoice_no=?", (lead["invoice_no"],))["currency"]
    contract = db.one("SELECT text FROM files WHERE name=?", (document,)) if document else None
    agreed = printed.currency_of(contract["text"], billed) if contract else ""
    if billed and agreed and billed != agreed:
        return f"The invoice is in {billed} and the contract in {agreed}, so their amounts cannot be compared directly."
    return None


def gaps() -> list[str]:
    """What could not be checked. Saying nothing would look like a clean result."""
    out = []
    if names := [r["supplier"] for r in db.rows("SELECT DISTINCT supplier FROM invoices WHERE supplier NOT IN (SELECT supplier FROM contract_terms WHERE type='price')")]:
        out.append("No contract prices were found for " + ", ".join(names) + ". Their prices and extra charges could not be checked.")
    if n := db.one("SELECT COUNT(*) n FROM invoice_details WHERE json_extract(body,'$.doubts') IS NOT NULL")["n"]:
        out.append(f"{n} invoice(s) could not be read with certainty. Compare them with the document and mark them as checked.")
    seen = {}
    if n := sum(tax_rule(i, seen=seen) is None for i in db.rows("SELECT * FROM invoices WHERE tax > 0")):
        out.append(f"The tax rate of {n} invoice(s) could not be checked: neither the invoice nor the contract states one.")
    for r in db.rows("SELECT i.invoice_no, i.total, SUM(l.amount)+i.tax AS due FROM invoices i JOIN invoice_lines l USING(invoice_no) GROUP BY i.invoice_no HAVING due > i.total + 0.02"):
        out.append(f"{r['invoice_no']} does not add up, in your favour: its lines and tax make {r['due']:,.2f}, but its total is {r['total']:,.2f}.")
    if n := db.one("SELECT COUNT(*) n FROM payments p WHERE NOT EXISTS (SELECT 1 FROM invoices i WHERE i.invoice_no=p.invoice_no AND i.supplier=p.supplier)")["n"]:
        out.append(f"{n} payment(s) could not be matched to an invoice. Add the missing invoices to check them.")
    return out


NAMES = {"duplicate": "Not billed or paid twice", "fee": "Charge allowed by the contract", "discount": "Contract discount applied", "rule": "Contract rule"}


def invoice_report(no: str, findings: list[dict]) -> list[dict]:
    """Every check on one invoice, passed or not, with what was expected and what was found. Plain arithmetic and
    contract lookups; what the agents concluded is taken from the findings, never redone here."""
    inv = db.one("SELECT * FROM invoices WHERE invoice_no=?", (no,))
    lines = db.rows("SELECT * FROM invoice_lines WHERE invoice_no=? ORDER BY line_no", (no,))
    pays = db.rows("SELECT * FROM payments WHERE invoice_no=? AND supplier=?", (no, inv["supplier"]))
    mine = [f for f in findings if f["invoice_no"] == no]
    out = []
    doubt = doubts(no)

    def add(check, block, status, expected=None, actual=None, detail="", finding=None):
        out.append({"check": check, "block": block, "status": status, "expected": expected, "actual": actual,
                    "difference": None if expected is None or actual is None else round(actual - expected, 2), "detail": detail, "finding": finding})

    if doubt:
        add("Read with certainty", "summary", "review", detail="; ".join(doubt))
    net = round(sum(l["amount"] for l in lines), 2)
    for l in lines:
        right = round(l["quantity"] * l["unit_price"], 2)
        f = next((f for f in mine if f["check"] == "math" and f["line_no"] == l["line_no"]), None)
        add(f"Line {l['line_no']}: quantity × unit price", "lines", status(f) if f else "pass" if l["amount"] <= right + slack(l["quantity"]) else "fail", right, l["amount"], f"{l['quantity']:,.10g} × {l['unit_price']:,.2f}", f and f["id"])
    add("Lines and tax add up to the total", "summary", "pass" if inv["total"] <= net + inv["tax"] + 0.02 else "fail", round(net + inv["tax"], 2), inv["total"], f"{net:,.2f} + {inv['tax']:,.2f}")
    rule = tax_rule(inv) if inv["tax"] else None
    if not inv["tax"]:
        add("Tax matches the rate", "summary", "skipped", detail="no tax is added on this invoice")
    elif not rule:
        add("Tax matches the rate", "summary", "skipped", detail="neither the invoice nor the contract states a rate")
    else:
        due = round(net * rule["rate"] / 100, 2)
        tax_finding = next((f for f in mine if f["check"] == "tax"), None)
        add("Tax matches the rate", "summary", status(tax_finding) if tax_finding else "pass", due, inv["tax"], f"{net:,.2f} × {rule['rate']:g}%, {rule['says']}", tax_finding and tax_finding["id"])
    for l in lines:
        lead = {"supplier": inv["supplier"], "code": l["code"], "description": l["description"], "invoice_date": inv["invoice_date"]}
        if l["amount"] < 0:
            continue
        if t := term(lead, "price"):
            f = next((f for f in mine if f["check"] == "price" and f["line_no"] == l["line_no"]), None)
            add(f"Price of {l['description']} against the contract", "contract", status(f) if f else "pass" if l["unit_price"] <= t["amount"] + 0.001 else "fail",
                t["amount"], l["unit_price"], f"{t['document']}" + (f", from {t['effective_from']}" if t["effective_from"] else ""), f and f["id"])
        elif not (f := next((f for f in mine if f["check"] == "fee" and f["line_no"] == l["line_no"]), None)):
            if (cap := term(lead, "fee")) and cap["amount"] is not None:
                add(f"{l['description']} within the contract cap", "contract", "pass" if l["amount"] <= cap["amount"] + 0.01 else "fail", cap["amount"], l["amount"], cap["document"])
            else:
                add(f"Price of {l['description']} against the contract", "contract", "skipped", detail="no contract price for this item")
    for f in mine:
        if f["check"] in NAMES:
            add(NAMES[f["check"]], "contract" if f["check"] != "duplicate" else "payments", status(f), detail=f["reason"] or f["signal"], finding=f["id"])
    paid = round(sum(p["amount"] for p in pays if p["type"] == "payment"), 2)
    refunded = round(sum(p["amount"] for p in pays if p["type"] == "refund"), 2)
    if not pays:
        add("Paid no more than the total", "payments", "skipped", detail="no payment is recorded yet")
    else:
        add("Paid no more than the total", "payments", "pass" if paid - refunded <= inv["total"] + 0.01 else "fail", inv["total"], round(paid - refunded, 2),
            f"{sum(p['type'] == 'payment' for p in pays)} payment(s)" + (f", {refunded:,.2f} refunded" if refunded else ""))
    return out


def status(f: dict) -> str:
    """A finding's verdict as a check result."""
    return {"confirmed": "fail", "needs_review": "review", "dismissed": "explained"}[f["verdict"]]
