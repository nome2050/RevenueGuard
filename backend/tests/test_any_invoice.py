"""Invoices from anywhere: other number and date styles, currencies, file types, and what happens when something stays in doubt."""
import io

import pytest
from PIL import Image

from .test_app import AIMessage, BaseChatModel, ChatGeneration, ChatResult, COPY, EXTRA, FOREIGN, PRICE, SCANNED, acme, ai, ask, bill, client, data  # noqa: F401  (data: the autouse fixture)
from app import checks, config, db, files, graph, letters, llm, printed, scans


@pytest.mark.parametrize("text, value", [("1,234.50", 1234.5), ("1.234,50", 1234.5), ("1 234,50", 1234.5), ("1'234.50", 1234.5), ("1,23,456.00", 123456), ("١٬٢٣٤٫٥٠", 1234.5),
                                         ("1.234.567", 1234567), ("0,5", .5), ("1.234", 1234), ("1.234", 1.234), ("EUR450.00", 450)])
def test_a_number_is_found_however_it_is_written(text, value):
    assert value in printed.numbers(f"Total {text} due")


def test_a_number_that_is_not_there_is_not_found():
    assert not {1234.51, 12345, 234.5} & printed.numbers("Total 1.234,50")


@pytest.mark.parametrize("text", ["14 mars 2025", "14. März 2025", "14 de marzo de 2025", "14 مارس 2025", "14.03.25", "14 / 03 / 2025", "2025.03.14", "Mar-14-2025", "03/14/25", "2025年3月14日", "20250314"])
def test_a_date_is_found_however_it_is_written(text):
    assert printed.has_date("2025-03-14", f"Date: {text} ")
    assert not printed.has_date("2025-03-15", f"Date: {text} ") and not printed.has_date("2025-04-14", f"Date: {text} ")


@pytest.mark.parametrize("text, said, code", [("Total 100.00 USD", "", "USD"), ("Total A$100", "", "AUD"), ("Total $100", "CAD", "CAD"), ("Total $100", "", "USD"), ("USD 100 = SAR 375, SAR 375", "", "SAR"),
                                              ("Total 100 kr", "SEK", "SEK"), ("Total EUR 100", "USD", "EUR"), ("ALL IP d.o.o. our shop €5", "", "EUR"), ("Total 100", "", "")])
def test_the_currency_comes_from_the_page(text, said, code):
    assert printed.currency_of(text, said) == code


def doubtful(monkeypatch, **change):
    files.clear()
    ai(monkeypatch, files.Invoice(**COPY | change))
    return files.load([("bill.txt", FOREIGN.encode())])


def test_an_invoice_in_doubt_is_kept_but_nothing_on_it_is_certain_until_a_person_checks_it(monkeypatch):
    problem, = doubtful(monkeypatch, supplier="Logo Only", total=5175, tax=1675, lines=[COPY["lines"][0] | {"amount": 3500}])
    assert "kept for you to check" in problem and "Logo Only" in problem
    assert client.get("/api/files").json()[0]["doubtful"] == 1 and "could not be read with certainty" in str(checks.gaps())
    monkeypatch.setattr(config, "MODEL", "")
    with db.connect() as con:  # an error that code alone would call certain
        con.execute("UPDATE invoices SET total=9999")
    found = lambda: {f["check"]: f["verdict"] for f in ask()[1]["findings"]}
    assert found()["math"] == "needs_review"
    assert client.post("/api/invoices/1001/checked").status_code == 200 and checks.doubts("1001") == []
    assert client.post("/api/invoices/1001/checked").status_code == 400
    assert found()["math"] == "confirmed"


def test_an_invoice_without_number_date_or_name_is_kept(monkeypatch):
    doubtful(monkeypatch, supplier="", invoice_no="", invoice_date="")
    assert db.one("SELECT invoice_no, supplier, invoice_date FROM invoices") == {"invoice_no": "bill", "supplier": "Unknown supplier", "invoice_date": ""}
    assert client.get("/api/invoices/bill").status_code == 200


SPLIT = """Maple Tools Inc.      INVOICE
Invoice Number: 1001          Date: 14/03/2026
Office chair      10      CAD 450.00    CAD 4,500.00
GST 5%                                  CAD 225.00
PST 7%                                  CAD 315.00
Total                                   CAD 5,040.00"""


def test_a_tax_printed_in_two_rows_is_no_doubt_and_no_mistake(monkeypatch):
    files.clear()
    ai(monkeypatch, files.Invoice(**COPY | {"supplier": "Maple Tools Inc.", "tax": 540, "total": 5040}))
    assert files.load([("ca.txt", SPLIT.encode())]) == []
    assert checks.scan(["tax"], ["Maple Tools Inc."], own=True) == []  # 5% is only one of its two taxes
    ai(monkeypatch, files.Invoice(**COPY | {"supplier": "Maple Tools Inc.", "tax": 541, "total": 5041}))
    assert "541" in files.load([("ca2.txt", SPLIT.replace("1001", "1001 ").encode())])[0]


@pytest.mark.parametrize("text, rate", [("MwSt. 19 %  281,87", 19), ("TVA 5,5 %  12,00", 5.5), ("5,5 % TVA", 5.5), ("IVA 21%  21,00", 21), ("VAT 15%", 15), ("GST 5%\nPST 7%", 5)])
def test_a_tax_rate_is_read_in_other_languages(text, rate):
    assert checks.tax_rate(text) == rate


class Curious(BaseChatModel):
    """Keeps looking things up for as long as it has a tool for it, as Gemini did on a real check."""
    _llm_type = "curious"
    offered: list = []

    def bind_tools(self, tools, **kwargs):
        return Curious(offered=[t.name for t in tools])

    def _generate(self, messages, stop=None, run_manager=None, **kwargs):
        name, args = ("list_payments", {"invoice_no": "A-1"}) if "list_payments" in self.offered else (
            "Verdicts", {"verdicts": [{"lead_id": "price:A-1:1", "verdict": "confirmed", "reason": "Above the contract"}]})
        return ChatResult(generations=[ChatGeneration(message=AIMessage("", tool_calls=[{"name": name, "args": args, "id": str(len(messages))}]))])


def test_an_investigator_that_never_stops_looking_still_gives_its_verdict(monkeypatch):
    acme(bill(), terms=[PRICE])
    monkeypatch.setattr(llm, "chat", lambda *a: Curious())
    lead, = checks.scan(["price"], ["Acme Parts"])
    verdict, = graph.ask_agent({"supplier": "Acme Parts", "leads": [lead], "objections": {}}, lambda *a, **k: None)
    assert verdict.verdict == "confirmed"


def test_tax_is_not_owed_on_a_rounding_line(monkeypatch):
    files.clear()
    text = FOREIGN.replace("VAT 15%", "Rounding   -0.44\nVAT 15%").replace("675.00", "675.06").replace("5,175.00", "5,174.62")
    lines = COPY["lines"] + [{"description": "Rounding", "quantity": 1, "unit_price": -.44, "amount": -.44}]
    ai(monkeypatch, files.Invoice(**COPY | {"tax": 675.06, "total": 5174.62, "lines": lines}))
    assert files.load([("r.txt", text.encode())]) == []
    assert checks.scan(["tax"], [COPY["supplier"]], own=True) == []


def test_null_from_the_ai_is_a_blank():
    assert files.Invoice(supplier=None, total=5, lines=[{"description": None, "quantity": None, "unit_price": 5, "amount": 5}]).lines[0].quantity == 1


def test_a_doubtful_invoice_never_replaces_a_good_one(monkeypatch):
    files.clear()
    ai(monkeypatch, files.Invoice(**COPY))
    assert files.load([("good.txt", FOREIGN.encode())]) == []
    ai(monkeypatch, files.Invoice(**COPY | {"total": 5176}))
    files.load([("bad.txt", (FOREIGN + " ").encode())])
    files.load([("bad.txt", (FOREIGN + " ").encode())])  # again: still one of each
    assert {r["document"] for r in db.rows("SELECT document FROM invoices")} == {"good.txt", "bad.txt"}


def test_a_file_with_several_invoices_says_so(monkeypatch):
    assert "split it" in doubtful(monkeypatch, several=True)[0]


def test_a_supplier_named_only_in_the_logo_is_read_from_the_picture(monkeypatch):
    files.clear()
    monkeypatch.setattr(config, "VISION_MODEL", "test")
    monkeypatch.setattr(files, "read_text", lambda name, data: FOREIGN.replace("Delta Office Supplies L.L.C.", ""))
    monkeypatch.setattr(llm, "read_image", lambda png: "Delta Office Supplies L.L.C.")
    ai(monkeypatch, files.Invoice(**COPY))
    assert files.load([("logo.pdf", (EXTRA / "GL-2001_scan.pdf").read_bytes())]) == []


def test_a_scan_with_a_few_words_of_real_text_is_still_a_scan(monkeypatch):
    monkeypatch.setattr(config, "VISION_MODEL", "test")
    monkeypatch.setattr(files, "read_text", lambda name, data: "Scanned with CamScanner")
    monkeypatch.setattr(llm, "read_image", lambda png: SCANNED)
    assert files.load([("cam.pdf", (EXTRA / "GL-2001_scan.pdf").read_bytes())]) == []


def test_a_pdf_whose_stored_text_is_garbage_is_read_from_the_page(monkeypatch):
    monkeypatch.setattr(config, "VISION_MODEL", "test")
    monkeypatch.setattr(files, "read_text", lambda name, data: "\\x01\\x02 qzx vvk 88 " * 30)
    monkeypatch.setattr(llm, "read_image", lambda png: SCANNED)
    ai(monkeypatch)
    assert files.load([("font.pdf", (EXTRA / "GL-2001_scan.pdf").read_bytes())]) == []


def test_every_page_of_a_tiff_and_clear_pictures_are_read():
    out = io.BytesIO()
    Image.new("L", (300, 300), 255).save(out, "TIFF", save_all=True, append_images=[Image.new("L", (300, 300), 255)])
    assert len(scans.pages("fax.tif", out.getvalue())) == 2
    out = io.BytesIO()
    Image.new("RGBA", (300, 300), (0, 0, 0, 0)).save(out, "PNG")
    assert scans.pages("clear.png", out.getvalue())[0].getextrema() == (255, 255)


def test_web_pages_and_csv_invoices_are_read(monkeypatch):
    rows = "<style>x{}</style><table><tr><td>Office chair</td><td>10</td><td>USD 450.00</td></tr></table><p>A&amp;B</p>"
    assert files.read_text("a.html", rows.encode()).split() == "Office chair 10 USD 450.00 A&B".split()
    assert files.read_sheet("a.csv", "Größe;1,5\n".encode("cp1252")) == [["Größe", "1,5"]]
    files.clear()
    ai(monkeypatch, files.Invoice(**COPY))
    assert files.load([("bill.csv", FOREIGN.replace(",", "").encode())]) == []


def test_a_number_with_a_slash_opens(monkeypatch):
    files.clear()
    files.load([(("x.txt"), bill(no="2024-25/309")[1])])
    assert client.get("/api/invoices/2024-25%2F309").json()["invoice"]["invoice_no"] == "2024-25/309"


def test_a_contract_in_another_currency_proves_nothing():
    contract = ("c.txt", b"Contract with Acme Parts. Prices are in EUR, for example EUR 10.00.")
    acme(bill(), contract)
    with db.connect() as con:  # after the contract was read, so that this term stays
        con.execute("INSERT INTO contract_terms(document,supplier,type,code,name,amount,quote) VALUES('c.txt','Acme Parts','price','AC-BLT','Bolt',10,'Prices are in EUR, for example EUR 10.00.')")
    ask()
    f, = [f for f in client.get("/api/report").json()["findings"] if f["check"] == "price"]
    assert f["verdict"] == "needs_review" and f["currency"] == "USD" and "contract in EUR" in f["reason"]


def test_a_letter_totals_each_currency_on_its_own():
    files.clear()
    files.load([bill("A-1"), ("A-2.txt", bill("A-2")[1].replace(b"USD", b"EUR"))])
    case = {"supplier": "Acme Parts", "invoice_date": "2026-06-01", "clause": None, "check": "price"}
    letter, = letters.letters([case | {"invoice_no": "A-1", "amount": 100}, case | {"invoice_no": "A-2", "amount": 50}])
    assert letter["totals"] == {"USD": 100, "EUR": 50} and "USD 100.00 and EUR 50.00" in letter["subject"] and "150" not in letter["body"]


def test_try_30_days_is_no_money():
    assert letters.AMOUNT.findall("please try 30 days, then TRY 40 or usd 50") == ["40", "50"]
