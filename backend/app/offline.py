"""The backup for when there is no AI: fixed rules written for the sample documents. This is not the agent."""
import json
import re

from . import checks, db
from .tools import TOOLS, Verdict, summary

WORDS = {"duplicate": ("duplicate", "twice"), "price": ("pric", "rate", "overcharg"), "fee": ("fee", "charge "),
         "discount": ("discount", "rebate"), "math": ("add up", "arithmetic", "calculat"), "tax": ("tax", " vat")}


def plan(question: str, known: list[str]) -> dict:
    text = question.lower()
    return {"checks": [c for c, words in WORDS.items() if any(w in text for w in words)],
            "suppliers": [s for s in known if " ".join(s.lower().split()[:2]) in text]}


def terms(clauses: list[str]) -> list[dict]:
    """Contract terms, found by the wording of the sample contracts."""
    out, code, num = [], r"\((?:code|الرمز) ([A-Z]{2}-[A-Z]+)\)", lambda s: float(s.replace(",", ""))
    for c in clauses:
        find = lambda pattern: re.search(pattern, c)
        if m := find(r"the price of (.+?) " + code + r" is USD ([\d,.]+\d)"):
            out.append({"type": "price", "name": m[1], "code": m[2], "amount": num(m[3]), "quote": c})
        elif m := find(r"\d\.\d (.+?) " + code + r": (up to USD |بحد أقصى |USD )?([\d,.]+\d)"):
            out.append({"type": "fee" if m[3] and m[3] != "USD " else "price", "name": m[1], "code": m[2], "amount": num(m[4]), "quote": c})
        elif m := find(r"(?:deduct|خصم) (\d+)%.*?(?:within|خلال) (\d+)"):
            out.append({"type": "early_payment_discount", "percent": int(m[1]), "days": int(m[2]), "quote": c})
        elif m := find(r"(\d+)% discount .*? ([\d,]+) units or more"):
            out.append({"type": "volume_discount", "percent": int(m[1]), "min_quantity": num(m[2]), "quote": c})
        elif find(r"No other charge is payable|لا يستحق أي رسم آخر"):
            out.append({"type": "other_charges_barred", "quote": c})
        elif find(r"payable once|مرة واحدة"):
            out.append({"type": "refund_right", "quote": c})
    return out


def investigate(case: dict, say) -> list[Verdict]:
    return [Verdict(lead_id=lead["id"], **dict(zip(("verdict", "reason", "evidence_quote"), judge(lead, say)))) for lead in case["leads"]]


def judge(lead: dict, say) -> tuple:
    """Returns the verdict, the reason, and the quote that proves it."""
    def use(why, name, **args):
        text = next(t for t in TOOLS if t.name == name).invoke(args)
        say("tool", why=why, tool=name, args=args, result=summary(name, text))
        return json.loads(text)

    no, po, code, check = lead["invoice_no"], lead["po_number"], lead["code"], lead["check"]
    inv = use(f"{lead['signal']}. Opening the invoice.", "read_invoice", invoice_no=no)
    found = use("Is there an email about this invoice or order?", "search_documents", query=f"{no} {po} {code}", supplier=lead["supplier"])
    email = next((p["text"] for p in found if p["kind"] == "email" and any(x and x in p["text"] for x in (no, po, code))), "")

    if check in ("math", "tax"):  # only here if an email mentions the invoice
        return "needs_review", "The numbers are wrong, but an email mentions this invoice, so a person should read it first.", email

    if check == "price":
        use("Did a signed amendment change this price?", "search_documents", query=f"{code} amendment price effect from", supplier=lead["supplier"])
        now, line = checks.term(lead, "price"), next(x for x in inv["lines"] if x["line_no"] == lead["line_no"])
        if now["effective_from"] and line["unit_price"] <= now["amount"]:
            return "dismissed", f"A signed amendment set the price to {now['amount']:,.2f} from {now['effective_from']}, before this invoice.", now["quote"]
        if email:
            return "needs_review", "The supplier says a new rate was agreed by phone, but there is no signed amendment. A person should decide whether to claim.", email
        return "confirmed", "The unit price is above the contract price valid on the invoice date."

    if check == "duplicate" and lead["related_invoice"]:
        other = use("Comparing it with the invoice it resembles.", "read_invoice", invoice_no=lead["related_invoice"])
        if not po and not other["po_number"]:
            return "needs_review", f"Same amount as {other['invoice_no']}, and neither invoice names a purchase order. A person should compare them."
        if other["po_number"] != po:
            a = use("The order numbers differ. Is this a separate order?", "read_purchase_order", po_number=po)
            b = use("Checking the other order as well.", "read_purchase_order", po_number=other["po_number"])
            if "error" not in a and "error" not in b:
                return "dismissed", f"Two separate purchase orders: {a['description']} and {b['description']}.", inv["note"] or po
        use("Same order. Was the second invoice paid too?", "list_payments", invoice_no=no)
        return "confirmed", f"Same purchase order, items and amount as {other['invoice_no']}, billed again under a different number and paid."

    if email and check in ("fee", "discount"):
        if "approve" in email or "in place of" in email:
            return "dismissed", "An email from our own team agreed to this in writing.", email
        return "needs_review", "An email mentions this invoice, so a person should read it before claiming.", email

    if check == "discount":
        clause = checks.settle(lead)["clause"]["quote"]
        if code and code in clause.partition("does not apply to")[2]:
            return "dismissed", f"The clause excludes {lead['description'].lower()}s from this discount.", clause
        return "confirmed", "The order met the contract condition, but the discount was not applied."

    use("Has the supplier already refunded this?", "list_payments", invoice_no=no)
    refund = db.one("SELECT * FROM payments WHERE invoice_no=? AND type='refund'", (no,))
    if refund and checks.settle(lead)["amount"] <= 0:
        return "dismissed", f"Already refunded in full on {refund['payment_date']}.", refund["memo"]
    part = f" A refund of {refund['amount']:,.2f} was already received and is taken off." if refund else ""
    if check == "duplicate":
        return "confirmed", "The invoice was paid more than once." + part
    return "confirmed", ("The fee is above the contract cap." if "above the cap" in lead["signal"] else "The contract does not allow this charge and there is no written approval.") + part
