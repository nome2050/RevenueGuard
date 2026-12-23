"""Show a file with the errors marked on it."""
import json
import re
from pathlib import Path
from threading import Lock

import pypdfium2 as pdfium

from . import checks, db, scans
from .files import read_sheet, read_text, store

pdf_lock = Lock()  # the PDF library cannot do two things at once


def page_png(file: dict, n: int) -> bytes:
    if file["scan"]:
        return (store() / f"{file['name']}.{n}.scan.png").read_bytes()
    with pdf_lock:
        return scans.png(pdfium.PdfDocument((store() / file["name"]).read_bytes())[n].render(scale=2).to_pil())


def words(text: str) -> str:
    """A pattern that finds the text however it is spaced or wrapped."""
    return r"\s+".join(map(re.escape, text.split()))


def amount(n: float) -> str:
    return r"\b[^\d\n]{0,60}[^\n]{0,60}?" + re.escape(f"{n:,.2f}").replace(",", ",?").replace(r"\.00", r"(?:\.00?)?") + r"(?!\d)"


def places(file: dict, findings: list[dict]) -> list[dict]:
    """What to look for in this file, and the finding it belongs to."""
    out = []
    for f in findings:
        mark = {"finding": f["id"], "verdict": f["verdict"], "amount": f["amount"], "invoice_no": f["invoice_no"], "label": f["signal"]}
        if file["kind"] == "invoice" and file["ref"] in (f["invoice_no"], f["related_invoice"]):
            inv = db.one("SELECT * FROM invoices WHERE invoice_no=?", (file["ref"],))
            pattern = (words(f"{f['code']} {f['description']}") if f["line_no"] else checks.TAX + amount(inv["tax"]) if f["check"] == "tax"
                       else r"(?<!\w)(?:total|amount due)" + amount(inv["total"]))
            out.append({"mark": mark, "find": pattern, "row": True})
        elif file["kind"] == "payments":
            out.append({"mark": mark, "invoice": f["invoice_no"]})
        for quote, document in {(f["quote"], f["quote_source"]), (f["clause"] or {}).get("quote") and (f["clause"]["quote"], f["clause"]["document"]) or ("", "")}:
            if quote and document == file["name"]:
                out.append({"mark": mark | {"label": f"Used for {f['invoice_no']}"}, "find": words(quote), "quote": quote})
    return out


def view(file: dict, findings: list[dict]) -> dict:
    """The file in a form the browser can show, with a mark on everything a finding points at."""
    name, wanted = file["name"], places(file, findings)
    data, ext = (store() / name).read_bytes(), Path(name).suffix.lower()

    if ext in (".csv", ".xlsx"):
        rows = read_sheet(name, data)
        marks = [p["mark"] | {"row": i} for p in wanted for i, r in enumerate(rows)
                 if (p["invoice"] in r and "refund" not in r if "invoice" in p else re.search(p["find"], " ".join(r), re.I))]
        return {"type": "sheet", "rows": rows, "marks": marks}

    if file["scan"]:
        rows = json.loads(file["rows"])
        marks = [p["mark"] | {"page": r["page"], "box": r["box"]} for p in wanted for r in rows if re.search(p["find"], r["text"], re.I)]
        count = next(n for n in range(1, 9) if not (store() / f"{name}.{n}.scan.png").exists())
        return {"type": "pages", "pages": count, "scan": True, "located": bool(rows), "marks": marks}

    if ext == ".pdf":
        marks = []
        with pdf_lock:
            pdf = pdfium.PdfDocument(data)
            for n, page in enumerate(pdf):
                text, (w, h) = page.get_textpage(), page.get_size()
                for p in wanted:
                    if m := re.search(p["find"], text.get_text_range(), re.I):
                        boxes = [text.get_rect(i) for i in range(text.count_rects(m.start(), m.end() - m.start()))]
                        left, bottom, right, top = min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes)
                        if p.get("row"):  # mark the whole row
                            left, right = .07 * w, .95 * w
                        marks.append(p["mark"] | {"page": n, "box": [left / w, (h - top) / h, right / w, (h - bottom) / h]})
            return {"type": "pages", "pages": len(pdf), "scan": False, "located": True, "marks": marks}

    lines = read_text(name, data).splitlines()
    flat = [" ".join(ln.split()) for ln in lines]
    marks = [p["mark"] | {"row": i} for p in wanted for i, ln in enumerate(flat) if len(ln) > 5
             and (ln in p["quote"] or p["quote"] in ln if "quote" in p else re.search(p["find"], ln, re.I))]
    return {"type": "text", "lines": lines, "marks": marks}
