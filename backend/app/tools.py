"""What the AI investigator can do. Every tool only reads."""
import json
import re
from typing import Literal

from langchain_core.tools import tool
from pydantic import BaseModel, Field

from . import db


def as_json(result) -> str:
    return json.dumps(result, ensure_ascii=False)


@tool
def read_invoice(invoice_no: str) -> str:
    """Read one invoice: header, note, lines and total."""
    inv = db.one("SELECT * FROM invoices WHERE invoice_no=?", (invoice_no,))
    if not inv:
        return as_json({"error": f"No invoice {invoice_no}"})
    return as_json(inv | {"lines": db.rows("SELECT line_no,code,description,quantity,unit_price,amount FROM invoice_lines WHERE invoice_no=?", (invoice_no,))})


@tool
def list_payments(invoice_no: str) -> str:
    """List every payment and refund recorded against an invoice."""
    return as_json(db.rows("SELECT payment_id,payment_date,amount,type,memo FROM payments WHERE invoice_no=? ORDER BY payment_date", (invoice_no,)))


@tool
def read_purchase_order(po_number: str) -> str:
    """Read a purchase order."""
    return as_json(db.one("SELECT * FROM purchase_orders WHERE po_number=?", (po_number,)) or {"error": f"No purchase order {po_number}"})


@tool
def search_documents(query: str, supplier: str) -> str:
    """Search a supplier's contracts, amendments and emails. Use item codes, invoice or PO numbers, or key words
    (contracts may be in Arabic). Returns the best matching passages word for word."""
    words = " OR ".join(f'"{w}"' for w in re.findall(r"\w[\w\-.,]*", query)[:12])
    return as_json(db.rows("""SELECT p.document, f.kind, p.text FROM passages p JOIN files f ON f.name=p.document
                              WHERE passages MATCH ? AND f.supplier=? ORDER BY rank LIMIT 6""", (f"text: ({words})", supplier)) if words else [])


@tool
def query_data(sql: str) -> str:
    """Run one read-only SQLite SELECT when the other tools are not enough. Tables:
    invoices(invoice_no,supplier,invoice_date,po_number,note,total,currency), invoice_lines(invoice_no,line_no,code,description,
    quantity,unit_price,amount), payments(payment_id,supplier,invoice_no,payment_date,amount,type,memo),
    purchase_orders(po_number,supplier,order_date,description,approved_by),
    contract_terms(document,supplier,type,code,name,amount,percent,days,min_quantity,effective_from,quote)."""
    try:
        return as_json(db.read_only_query(sql))
    except Exception as e:
        return as_json({"error": str(e)})


TOOLS = [read_invoice, list_payments, read_purchase_order, search_documents, query_data]


class Verdict(BaseModel):
    lead_id: str
    verdict: Literal["confirmed", "dismissed", "needs_review"]
    reason: str = Field(description="One or two plain sentences for a finance manager")
    evidence_quote: str = Field("", description="Exact words from an invoice, contract, amendment, email or payment memo. Required to dismiss.")


class Verdicts(BaseModel):
    """Your decision on every lead in the case. This ends the investigation."""
    verdicts: list[Verdict]


def summary(name: str, text: str) -> str:
    """One short line about a tool result, for the screen."""
    try:
        r = json.loads(text)
    except ValueError:
        return text[:200]
    if not isinstance(r, (dict, list)):  # a plain number from calculate, say
        return text[:200]
    if "error" in r:
        return r["error"]
    if name == "read_invoice":
        return f"{r['invoice_no']}, {r['invoice_date']}, total {r['total']:,.2f}, {r['po_number']}"
    if name == "read_purchase_order":
        return f"{r['po_number']}: {r['description']}"
    if name == "list_payments":
        return "; ".join(f"{p['type']} {p['amount']:,.2f} on {p['payment_date']}" for p in r) or "No payments"
    if name == "list_rules":
        return f"{len(r['rules'])} rules for {r['supplier']}"
    if name == "search_documents":
        return f"{len(r)} passages in " + ", ".join(sorted({p["document"] for p in r})) if r else "Nothing found"
    return f"{len(r)} rows"
