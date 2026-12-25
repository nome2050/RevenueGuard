"""Audit of reading files, contracts, checks and the viewer: one test per confirmed finding."""
import io
import threading
import time

import pypdfium2 as pdfium
import pytest
from docx import Document as WordDocument

from .test_app import FOREIGN, COPY, PAID, PRICE, acme, ai, bill, data, sums  # noqa: F401  (data: the autouse fixture)
from app import checks, config, contracts, db, files, llm, scans, viewer
from app.printed import has_date


def pay(**row):
    return {"payment_id": "1", "supplier": "Acme", "invoice_no": "A-1", "payment_date": "2026-01-05", "amount": "100", "type": "", "memo": ""} | row


# ---- files.py --------------------------------------------------------------------------------------------
def test_a_discount_line_printed_with_a_minus_sign_can_be_copied(monkeypatch):
    text = FOREIGN.replace("VAT 15%", "Discount      1      USD -500.00    USD -500.00\nVAT 15%").replace("675.00", "600.00").replace("5,175.00", "4,600.00")
    inv = COPY | {"tax": 600, "total": 4600, "lines": COPY["lines"] + [{"description": "Discount", "quantity": 1, "unit_price": -500, "amount": -500}]}
    monkeypatch.setattr(config, "MODEL", "test")
    monkeypatch.setattr(llm, "cached", lambda *a, ask: ask())
    monkeypatch.setattr(llm, "structured", lambda *a: files.Invoice(**inv))
    assert files.load([("bill.txt", text.encode())]) == []


def test_an_invoice_copied_without_its_number_is_refused(monkeypatch):
    monkeypatch.setattr(config, "MODEL", "test")
    monkeypatch.setattr(llm, "cached", lambda *a, ask: ask())
    monkeypatch.setattr(llm, "structured", lambda *a: files.Invoice(**COPY | {"invoice_no": ""}))
    assert "with certainty" in files.load([("bill.txt", FOREIGN.encode())])[0]


def test_a_line_break_the_ai_writes_as_backslash_n_does_not_lose_the_address_or_reach_the_screen():
    inv = files.Invoice(**COPY | {"buyer_address": "123 Bill St,\\nRedmond WA", "lines": [COPY["lines"][0] | {"description": "Fridge\\nBlack"}]})
    assert inv.lines[0].description == "Fridge Black"
    assert files.details(inv, "123 Bill St,\nRedmond WA")["buyer_address"] == "123 Bill St, Redmond WA"


def test_a_refund_printed_with_a_minus_sign_is_read(monkeypatch):
    advice = "REMITTANCE ADVICE\nGulf Logistics Co.\nRefund for GL-1004 on 2026-04-02: -8,400.00"
    ai(monkeypatch, files.Document(kind="payments", description="a remittance advice", supplier="Gulf Logistics Co.",
                                   payments=[files.PaymentRow(invoice_no="GL-1004", payment_date="2026-04-02", amount=-8400, refund=True)]))
    assert files.load([("advice.txt", advice.encode())]) == []


@pytest.mark.parametrize("kind, expected", [("Credit card", "payment"), ("Credit transfer", "payment"), ("Reversal", "refund"),
                                            ("Credit note", "refund"), ("credit", "refund"), ("Refund", "refund"), ("payment", "payment")])
def test_the_payment_type_decides_refunds(kind, expected):
    assert files.clean_payments([pay(type=kind)])[0][0]["type"] == expected


@pytest.mark.parametrize("day", ["2026-13-01", "2026-02-30"])
def test_an_impossible_payment_date_is_refused(day):
    with pytest.raises(ValueError, match="could not be read"):
        files.clean_payments([pay(payment_date=day)])


def test_an_amount_with_three_decimals_is_refused_not_guessed():
    with pytest.raises(ValueError, match="could not be read"):
        files.clean_payments([pay(amount="1.234")])  # 1,234 written the European way, or 1.234?


def test_two_uploads_with_the_same_name_are_both_kept():
    out = files.unpack([("invoice.pdf", b"one"), ("invoice.pdf", b"two"), ("invoice.pdf", b"one")])
    assert sorted(out.values()) == [b"one", b"two"]


# ---- scans.py and viewer.py ------------------------------------------------------------------------------
def huge_pdf() -> bytes:
    import io
    pdf = pdfium.PdfDocument.new()
    pdf.new_page(14400, 14400)  # 200 inches square: at the scan scale this would be 43,200 pixels a side
    out = io.BytesIO()
    pdf.save(out)
    return out.getvalue()


def test_a_huge_page_is_not_rendered_huge(monkeypatch):
    monkeypatch.setattr(scans, "straighten", lambda p: p)
    page, = scans.pages("big.pdf", huge_pdf())
    assert max(page.size) <= 5000
    files.store().mkdir(parents=True, exist_ok=True)
    (files.store() / "big.pdf").write_bytes(huge_pdf())
    from PIL import Image
    import io
    assert max(Image.open(io.BytesIO(viewer.page_png({"scan": 0, "name": "big.pdf"}, 0))).size) <= 5000


def test_reading_a_scan_waits_for_the_viewer_to_finish_with_the_pdf_library(monkeypatch):
    monkeypatch.setattr(scans, "straighten", lambda p: p)
    pdf = (config.ROOT / "sample_extra" / "GL-2001_scan.pdf").read_bytes()
    done = threading.Event()
    with viewer.pdf_lock:
        threading.Thread(target=lambda: (scans.pages("s.pdf", pdf), done.set()), daemon=True).start()
        assert not done.wait(.5)  # pdfium crashes the whole server when two threads use it at once
    assert done.wait(10)


# ---- contracts.py ----------------------------------------------------------------------------------------
@pytest.mark.parametrize("quote", ["", " ", "No"])
def test_a_term_needs_a_real_quote(quote):
    assert not contracts.grounded(contracts.Term(type="other_charges_barred", quote=quote), "No other charge is payable.")


def test_a_contract_the_ai_cannot_read_does_not_stop_the_check(monkeypatch):
    doc = db.one("SELECT * FROM files WHERE kind='contract'")
    before = db.rows("SELECT * FROM contract_terms WHERE document=?", (doc["name"],))
    ai(monkeypatch)  # every question to the AI fails
    assert contracts.extract(doc) == (0, 0)
    assert db.rows("SELECT * FROM contract_terms WHERE document=?", (doc["name"],)) == before  # the old reading is kept
    assert contracts.extract_rules(doc) is None  # so the document is read again next time


# ---- checks.py -------------------------------------------------------------------------------------------
HANDLING = "AC-BLT   Bolt   100   10.00   1,000.00\nAC-FEE   Handling   1   100.00   100.00"


def test_a_fee_cap_that_starts_later_does_not_apply_to_earlier_invoices():
    cap = {"type": "fee", "code": "AC-FEE", "name": "Handling", "amount": 50, "effective_from": "2026-07-01"}
    assert acme(bill(lines=HANDLING, total="1,100.00"), terms=[PRICE, cap], paid="1,Acme Parts,A-1,2026-06-05,1100,payment\n") == {}


def test_an_early_payment_discount_needs_the_whole_invoice_paid_in_time():
    early = {"type": "early_payment_discount", "percent": 2, "days": 10}
    paid = "1,Acme Parts,A-1,2026-06-05,600,payment\n2,Acme Parts,A-1,2026-07-20,600,payment\n"
    assert acme(bill(), terms=[early], paid=paid) == {}
    assert acme(bill(), terms=[early], paid="1,Acme Parts,A-1,2026-06-05,1200,payment\n") == {"discount:A-1:0": 24}


def test_a_volume_discount_for_another_item_is_not_claimed():
    step = {"type": "volume_discount", "percent": 5, "min_quantity": 50}
    paid = "1,Acme Parts,A-1,2026-07-01,1200,payment\n"
    assert acme(bill(), terms=[step | {"code": "AC-OTH"}], paid=paid) == {}
    assert acme(bill(), terms=[step | {"code": "AC-BLT"}], paid=paid) == {"discount:A-1:1": 60}


@pytest.mark.parametrize("says", ["Prices don't include VAT.", "Prices don’t include VAT."])
def test_a_contract_that_says_prices_do_not_include_vat(says):
    assert sums(contract=f"Contract with Acme Parts. {says}") == {}


def test_the_volume_discount_check_is_quick_on_thousands_of_lines():
    files.clear()
    with db.connect() as con:
        con.executemany("INSERT INTO invoices VALUES(?,?,?,?,?,?,?,?,?,?)", [(f"I-{i}", "S", "2026-01-01", "", "", 0, None, 50, "", "") for i in range(4000)])
        con.executemany("INSERT INTO invoice_lines VALUES(?,?,?,?,?,?,?)", [(f"I-{i}", k, "C", "d", 1, 10, 10) for i in range(4000) for k in range(5)])
        con.execute("INSERT INTO contract_terms(supplier,type,code,percent,min_quantity) VALUES('S','volume_discount','',5,1)")
    start = time.time()
    assert len(checks.scan(["discount"], ["S"])) == 20000 and time.time() - start < 2


def test_an_impossible_invoice_date_is_refused():
    files.clear()
    assert "with certainty" in files.load([bill(day="2026-13-01")])[0]


def test_returns_and_free_invoices_are_not_cases():
    ret = "AC-BLT   Bolt   100   12.00   1,200.00\nAC-BLT   Bolt returned   -10   12.00   -120.00"
    assert acme(bill(lines=ret, total="1,080.00"), terms=[PRICE], paid="1,Acme Parts,A-1,2026-07-01,1080,payment\n") == {"price:A-1:1": 200}
    free = "AC-BLT   Bolt   10   0.00   0.00"
    assert acme(bill("A-1", lines=free, total="0.00"), bill("A-2", lines=free, total="0.00", day="2026-06-10")) == {}


@pytest.mark.parametrize("printed", ["1st Aug 2024", "1st August 2024", "Aug 1st, 2024", "August 1st 2024", "1stAug2024", "Aug 01 2024", "01/Aug/2024", "Thursday, 1st August, 2024"])
def test_a_date_written_with_st_nd_rd_th_or_without_commas_is_found(printed):
    assert has_date("2024-08-01", f"Invoice date: {printed}")
    assert not has_date("2024-08-02", f"Invoice date: {printed}")


def test_an_invoice_the_ai_read_says_which_fact_is_not_on_the_page(monkeypatch):
    text = "TAX INVOICE\nScaffnet Pte. Ltd.\nInvoice No: 2024-25/309\nInvoice Date: 1st Aug 2024\nChad 100.00 0.38 38.00\nTotal 38.00"
    inv = {"supplier": "Scaffnet Pte. Ltd.", "invoice_no": "2024-25/309", "invoice_date": "2024-08-01", "total": 38.0,
           "lines": [{"code": "", "description": "Chad", "quantity": 100, "unit_price": 0.38, "amount": 38.0}]}
    monkeypatch.setattr(config, "MODEL", "test")
    monkeypatch.setattr(llm, "cached", lambda *a, ask: ask())
    monkeypatch.setattr(llm, "structured", lambda *a: files.Invoice(**inv))
    assert files.read_invoice(text).invoice_no == "2024-25/309"  # the ordinal date is found now
    monkeypatch.setattr(llm, "structured", lambda *a: files.Invoice(**inv | {"total": 38.5, "lines": [inv["lines"][0] | {"amount": 38.5, "quantity": 101.31578947}]}))
    assert "not printed on it: 38.5" in files.read_invoice(text.replace("Chad", "Chad "))._doubts[0]


def test_a_rate_the_ai_shortened_is_taken_in_full_from_the_page(monkeypatch):
    text = ("TAX INVOICE\nScaffnet Pte. Ltd.\nInvoice No: 2024-25/309\nInvoice Date: 1st Aug 2024\n"
            "Saudi Arabia 48.78 0.10025 4.89\nTurkey 116,495.35 0.174 20,270.20\nTotal 20,275.09")
    inv = {"supplier": "Scaffnet Pte. Ltd.", "invoice_no": "2024-25/309", "invoice_date": "2024-08-01", "total": 20275.09, "lines": [
        {"code": "", "description": "Saudi Arabia", "quantity": 48.78, "unit_price": 0.1002, "amount": 4.89},  # the AI dropped the last digit
        {"code": "", "description": "Turkey", "quantity": 116495.35, "unit_price": 0.174, "amount": 20270.2}]}
    monkeypatch.setattr(config, "MODEL", "test")
    monkeypatch.setattr(llm, "cached", lambda *a, ask: ask())
    monkeypatch.setattr(llm, "structured", lambda *a: files.Invoice(**inv))
    assert files.read_invoice(text).lines[0].unit_price == 0.10025
    monkeypatch.setattr(llm, "structured", lambda *a: files.Invoice(**inv | {"lines": [inv["lines"][0] | {"unit_price": 0.1004}, inv["lines"][1]]}))
    assert "not printed on it: 0.1004" in files.read_invoice(text)._doubts[0]  # no printed number shortens to it


def test_prices_in_a_word_table_are_read():
    doc = WordDocument()
    doc.add_paragraph("Supply Agreement")
    table = doc.add_table(rows=2, cols=2)
    for cell, text in zip([c for r in table.rows for c in r.cells], ["Item", "Unit price", "Steel bracket", "45.00"]):
        cell.text = text
    doc.add_paragraph("Signed by both parties")
    out = io.BytesIO()
    doc.save(out)
    text = files.read_text("contract.docx", out.getvalue())
    assert "Steel bracket   45.00" in text and text.index("Agreement") < text.index("Steel") < text.index("Signed")


def test_equal_cells_in_a_word_table_are_all_kept_and_a_merged_one_is_read_once():
    doc = WordDocument()
    table = doc.add_table(rows=2, cols=4)
    for cell, text in zip(table.rows[0].cells, ["Riyadh", "10.00", "10.00", "15.00"]):
        cell.text = text
    table.rows[1].cells[0].merge(table.rows[1].cells[3]).text = "Prices per pallet"
    out = io.BytesIO()
    doc.save(out)
    assert files.read_text("rates.docx", out.getvalue()).splitlines() == ["Riyadh   10.00   10.00   15.00", "Prices per pallet"]


def test_money_in_an_ai_email_is_seen_however_it_is_written():
    from app.letters import AMOUNT
    text = "USD 9500, $1200, 700 SAR, 850 ريال, 1,234, 88.50 and EUR 40.5, within 30 days, invoice GL-1004 of 2026-03-09, 15% VAT"
    assert AMOUNT.findall(text) == ["9500", "1200", "700", "850", "1,234", "88.50", "40.5"]


# ---- invoices from anywhere ------------------------------------------------------------------------------
SHOP = """INVOICE
CONTOSO LTD.
INVOICE: INV-100
DATE: 11/15/2019
QUANTITY  DESCRIPTION        UNIT PRICE  TOTAL
{line}
SHIPPING                                 $10.00
TOTAL                                    {total}
PREVIOUS BALANCE                         $500.00
TOTAL DUE                                $610.00
"""


def shop(monkeypatch, line, amounts, total, *more):
    """Loads one invoice whose AI copies are given. Returns the problems and the prompts the AI got."""
    files.clear()
    copies, prompts = [amounts, *more], []

    def structured(schema, prompt, text):
        prompts.append(prompt)
        rows = copies.pop(0)
        return files.Invoice(supplier="CONTOSO LTD.", invoice_no="INV-100", invoice_date="2019-11-15", total=total,
                             lines=[{"description": d, "quantity": q, "unit_price": p, "amount": a} for d, q, p, a in rows])
    monkeypatch.setattr(config, "MODEL", "test")
    monkeypatch.setattr(files, "understand", lambda text: None)
    monkeypatch.setattr(llm, "cached", lambda *a, ask: ask())
    monkeypatch.setattr(llm, "structured", structured)
    return files.load([("sample.txt", SHOP.format(line=line, total=f"${total:,.2f}").encode())]), prompts


SHIPPING = ("Shipping", 1, 10, 10)


def test_an_invoice_with_a_wrong_line_is_kept_and_a_person_judges_it(monkeypatch):
    problems, _ = shop(monkeypatch, "1  Widget  1  $100.00", [("Widget", 1, 1, 100), SHIPPING], 110)
    assert problems == []
    lead, = checks.scan(["math"], ["CONTOSO LTD."])
    assert lead["verdict"] == "needs_review" and "the line says 100.00" in lead["signal"]


def test_a_rounded_price_and_a_line_discount_are_no_mistakes(monkeypatch):
    for line, row, total in [("4  Stove  $683.06  $2,732.26", ("Stove", 4, 683.06, 2732.26), 2742.26), ("10  Pen  $5.00  $45.00", ("Pen", 10, 5, 45), 55)]:
        problems, _ = shop(monkeypatch, line, [row, SHIPPING], total)
        assert problems == [] and checks.scan(["math"], ["CONTOSO LTD."]) == []


def test_a_copy_that_does_not_add_up_gets_one_more_look(monkeypatch):
    row = ("Widget", 1, 100, 100)
    problems, prompts = shop(monkeypatch, "1  Widget  $100.00  $100.00", [row], 110, [row, SHIPPING])
    assert problems == [] and len(prompts) == 2 and "100.00" in prompts[1]
    problems, prompts = shop(monkeypatch, "1  Widget  $100.00  $100.00", [row], 110, [row])
    assert len(prompts) == 2 and "its lines make 100.00" in problems[0] and "its lines make 100.00" in checks.doubts("INV-100")[0]
