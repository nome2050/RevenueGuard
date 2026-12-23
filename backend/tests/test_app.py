import io
import json
import os
import sys
import tempfile
import time
import zipfile
from pathlib import Path

import pytest

os.environ["RG_DATA_DIR"] = tempfile.mkdtemp()
os.environ["RG_MODEL"] = os.environ["RG_VISION_MODEL"] = ""  # the tests never call a real model
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi.testclient import TestClient  # noqa: E402
from langchain_core.language_models import BaseChatModel  # noqa: E402
from langchain_core.messages import AIMessage, ToolMessage  # noqa: E402
from langchain_core.outputs import ChatGeneration, ChatResult  # noqa: E402

from app import checks, config, contracts, db, files, graph, llm, main, offline, scans  # noqa: E402

client = TestClient(main.app)
config.SAMPLE_DIR = config.ROOT / "sample_data"
EXTRA = config.ROOT / "sample_extra"
KEY = json.loads((config.ROOT / "evals" / "answer_key.json").read_text(encoding="utf-8"))


@pytest.fixture(autouse=True)
def data():
    assert files.load_sample() == []


def ask(question="Are we losing money anywhere in our supplier payments?"):
    r = client.post("/api/investigate", json={"question": question})
    events = [json.loads(line) for line in r.text.splitlines()]
    assert events[-1]["kind"] == "done", events[-1]
    return events, client.get("/api/report").json()


def approve(*ids):
    return client.post("/api/decisions", json={"ids": ids, "decision": "approved"})


# ---- the whole flow ----------------------------------------------------------------------------------
def test_full_flow_from_question_to_letter():
    _, rep = ask()
    assert rep["total"] == KEY["total"] == 92000
    assert client.get("/api/letters").json() == []  # nothing before a person approves
    approve(*[f["id"] for f in rep["findings"] if f["verdict"] == "confirmed"])
    letters = client.get("/api/letters").json()
    assert round(sum(x["total"] for x in letters), 2) == 92000
    assert {x["supplier"]: x["lang"] for x in letters}["Najd Industrial Supplies"] == "ar"
    assert client.get("/api/audit").json()[0]["actor"] == "reviewer"


def test_demo_has_five_invoices(monkeypatch):
    monkeypatch.setattr(config, "SAMPLE_DIR", config.ROOT / "sample_demo")
    files.load_sample()
    _, rep = ask()
    assert client.get("/api/status").json()["invoices"] == 5 == len(rep["findings"]) and rep["total"] == 16050


def test_a_narrow_question_keeps_the_other_results_and_approvals():
    _, before = ask()
    approve(*[f["id"] for f in before["findings"] if f["verdict"] == "confirmed"])
    events, after = ask("Did we pay Falcon IT twice for anything?")
    assert "duplicate payments for Falcon IT Services" in events[0]["text"]
    assert after["total"] == before["total"] and len(client.get("/api/letters").json()) == 5


def test_a_part_refund_keeps_the_claim_but_a_higher_amount_needs_a_new_yes():
    _, rep = ask()
    f = next(f for f in rep["findings"] if f["id"] == "duplicate:GL-1004:0")
    approve(f["id"])
    pay = "payment_id,supplier,invoice_no,payment_date,amount,type\n{},Gulf Logistics Co.,GL-1004,2026-12-01,{},{}\n"
    now = lambda: next(x for x in ask()[1]["findings"] if x["id"] == f["id"])
    files.load([("r.csv", pay.format("R1", 100, "refund").encode())])
    assert (now()["amount"], now()["decision"]) == (f["amount"] - 100, "approved")
    files.load([("p.csv", pay.format("P9", 500, "payment").encode())])
    assert now()["decision"] is None


def test_cleared_findings_cannot_be_approved():
    _, rep = ask()
    assert approve(next(f["id"] for f in rep["findings"] if f["verdict"] == "dismissed")).status_code == 400


# ---- the money: one small supplier ---------------------------------------------------------------------
BILL = """INVOICE
Supplier: Acme Parts
Invoice no: {no}
Invoice date: {day}
PO number: PO-1
Code   Description   Quantity   Unit price   Amount
{lines}
Total due (USD)   {total}"""
PAID = "payment_id,supplier,invoice_no,payment_date,amount,type\n"


def bill(no="A-1", lines="AC-BLT   Bolt   100   12.00   1,200.00", total="1,200.00", day="2026-06-01"):
    return f"{no}.txt", BILL.format(no=no, day=day, lines=lines, total=total).encode()


def acme(*uploads, terms=(), paid=""):
    """Start empty with these files and contract terms. Returns {finding: amount}."""
    files.clear()
    assert files.load([*uploads, ("paid.csv", (PAID + paid).encode())]) == []
    with db.connect() as con:
        for t in terms:
            t = {"document": "c", "supplier": "Acme Parts", "quote": "the clause", "code": "", "name": ""} | t
            con.execute(f"INSERT INTO contract_terms({','.join(t)}) VALUES({','.join('?' * len(t))})", tuple(t.values()))
    return {f["id"]: f["amount"] for f in ask()[1]["findings"]}


PRICE = {"type": "price", "code": "AC-BLT", "name": "Bolt", "amount": 10}


def test_never_claims_more_than_was_paid():
    found = acme(bill("A-1"), bill("A-2", day="2026-06-10"), terms=[PRICE],
                 paid="1,Acme Parts,A-1,2026-07-01,1200,payment\n2,Acme Parts,A-2,2026-07-02,1200,payment\n")
    assert found == {"duplicate:A-2:0": 1200, "price:A-1:1": 200, "price:A-2:1": 0}  # A-2 is a copy, claimed in full already


def test_a_refund_is_taken_off_once():
    found = acme(bill(lines="AC-BLT   Bolt   100   12.00   1,200.00\nAC-FEE   Handling   1   300.00   300.00", total="1,500.00"),
                 terms=[PRICE, {"type": "other_charges_barred"}], paid="1,Acme Parts,A-1,2026-07-01,1500,payment\n2,Acme Parts,A-1,2026-08-01,50,refund\n")
    assert found == {"price:A-1:1": 150, "fee:A-1:2": 300}


def test_a_lowered_price_counts():
    found = acme(bill(lines="AC-BLT   Bolt   100   10.00   1,000.00", total="1,000.00"), paid="1,Acme Parts,A-1,2026-07-01,1000,payment\n",
                 terms=[PRICE, PRICE | {"amount": 8, "effective_from": "2026-01-01"}])
    assert found == {"price:A-1:1": 200}


@pytest.mark.parametrize("quantity, amount", [(1500, 450), (6000, 3000)])
def test_the_right_step_of_a_volume_discount(quantity, amount):
    total = f"{quantity * 10:,}.00"
    steps = [{"type": "volume_discount", "percent": p, "min_quantity": q} for p, q in ((5, 5000), (3, 1000))]
    assert acme(bill(lines=f"AC-BLT   Bolt   {quantity}   10.00   {total}", total=total), terms=steps,
                paid=f"1,Acme Parts,A-1,2026-07-01,{quantity * 10},payment\n") == {"discount:A-1:1": amount}


def sums(line="1,200.00", tax="VAT 15%   180.00", total="1,380.00", contract=""):
    return acme(bill(lines=f"AC-BLT   Bolt   100   12.00   {line}\n{tax}", total=total), *([("c.txt", contract.encode())] if contract else []))


def test_sums_and_tax_of_an_invoice():
    assert sums() == sums(tax="VAT 15%   180.03", total="1,380.03") == sums(tax="", total="1,200.00") == {}
    found = sums(line="1,300.00", tax="VAT 15%   295.00", total="1,695.00")
    assert found == {"math:A-1:0": 100, "math:A-1:1": 115, "tax:A-1:0": 100}
    assert sum(found.values()) == 1695 - 1200 * 1.15  # exactly what was billed too much
    assert sums(contract="Contract with Acme Parts. VAT is charged at 5%.") == {"tax:A-1:0": 120}
    assert sums(tax="VAT   999.00", total="2,199.00") == {} and "tax rate" in str(checks.gaps())
    assert sums(total="1,300.00") == {} and "in your favour" in str(checks.gaps())


def test_wrong_sums_need_every_row_to_be_read():
    files.clear()
    assert "with certainty" in files.load([bill(lines="AC-BLT   Bolt   100   12.00   1,200.00\nDelivery   50.00", total="1,250.00")])[0]


@pytest.mark.parametrize("row", ["AC-FEE   Handling   1   USD 300.00   USD 300.00", "Delivery 300.00", "Delivery charge   USD 300.00", "Delivery 300.00 USD", "VAT 25%   USD 300.00"])
def test_a_row_we_cannot_read_is_never_the_suppliers_mistake(row):
    files.clear()
    for lines in (f"AC-BLT   Bolt   100   12.00   1,200.00\n{row}", f"{row}\nAC-BLT   Bolt   100   12.00   1,200.00"):
        assert "with certainty" in files.load([bill(lines=lines, total="1,500.00")])[0]


def test_withholding_tax_is_not_vat():
    assert sums(contract="Contract with Acme Parts. Withholding tax of 5% applies to payments abroad.") == {}


TWICE = "1,Acme Parts,A-1,2026-07-01,1200,payment\n2,Acme Parts,A-2,2026-07-02,1200,payment\n"


def test_a_doubtful_duplicate_does_not_hide_a_price_error():
    no_order = [(name, text.replace(b"PO number: PO-1\n", b"")) for name, text in (bill("A-1"), bill("A-2", day="2026-06-10"))]
    assert acme(*no_order, terms=[PRICE], paid=TWICE) == {"duplicate:A-2:0": 1200, "price:A-1:1": 200, "price:A-2:1": 200}
    assert approve("price:A-2:1").status_code == 200
    assert approve("duplicate:A-2:0").status_code == 409  # 1,400 on a payment of 1,200
    assert sum(x["total"] for x in client.get("/api/letters").json()) == 200


def test_an_unpaid_copy_is_worth_its_total():
    found = acme(bill("A-1"), bill("A-2", day="2026-06-10"), terms=[PRICE], paid="1,Acme Parts,A-1,2026-07-01,1200,payment\n")
    assert found["duplicate:A-2:0"] == 1200 and found["price:A-2:1"] == 0


def test_new_files_make_the_results_out_of_date():
    acme(bill(), terms=[PRICE], paid="1,Acme Parts,A-1,2026-07-01,1200,payment\n")
    stale = lambda: client.get("/api/report").json()["stale"]
    assert not stale()
    files.load([("refund.csv", (PAID + "9,Acme Parts,A-1,2026-08-01,200,refund\n").encode())])
    assert stale()
    ask("Was anything paid twice?")
    assert stale()  # a narrow check does not renew the other results
    ask()
    assert not stale()


def test_the_right_one_of_two_rows_is_marked():
    acme(bill(lines="AC-BLT   Bolt   100   10.00   1,000.00\nAC-BLT   Bolt   100   12.00   1,200.00", total="2,200.00"), terms=[PRICE])
    v = client.get("/api/files/A-1.txt/view").json()
    assert ["12.00" in v["lines"][m["row"]] for m in v["marks"]] == [True]


def test_letter_for_an_unpaid_invoice():
    found = sums(line="1,300.00", tax="", total="1,300.00")
    approve(*found)
    letter = client.get("/api/letters").json()[0]["body"]
    assert "corrected invoice" in letter and "contract terms involved" not in letter  # there is no clause to quote


# ---- files ------------------------------------------------------------------------------------------------
def test_bad_uploads_are_reported_not_fatal():
    r = client.post("/api/upload", files=[("files", ("../../evil.txt", b"hello")), ("files", ("broken.pdf", b"not a pdf")), ("files", ("x.exe", b"MZ"))])
    assert r.status_code == 200 and len(r.json()["problems"]) == 3
    assert not (config.DATA_DIR.parent / "evil.txt").exists()
    assert client.post("/api/upload", files=[("files", ("x.zip", b"not a zip"))]).status_code == 400


def test_same_file_name_in_two_folders():
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as z:
        z.writestr("Acme/contract.txt", "one")
        z.writestr("Zeta/contract.txt", "two")
    assert files.unpack([("all.zip", out.getvalue())]) == {"contract.txt": b"one", "Zeta - contract.txt": b"two"}


def test_another_file_with_the_same_name_is_kept_too():
    files.clear()
    first, second = bill("A-1")[1], bill("A-2")[1]
    assert files.load([("invoice.txt", first)]) == files.load([("invoice.txt", first)]) == []
    assert "invoice (2).txt" in files.load([("invoice.txt", second)])[0]
    assert {f["ref"] for f in client.get("/api/files").json()} == {"A-1", "A-2"}
    assert client.get("/api/files/invoice.txt/original").content == first


def test_payment_lists():
    files.clear()
    jan, feb = (("jan.csv", (PAID + "1,Acme,A-1,2026-01-05,100,payment\n").encode()), ("feb.csv", (PAID + "1,Acme,A-1,2026-02-05,100,payment\n").encode()))
    assert files.load([jan, feb, jan]) == [] and len(db.rows("SELECT * FROM payments")) == 2  # numbers start again each month, the same file adds nothing
    assert "without an invoice number" in files.load([("p.csv", (PAID + "3,Acme,,2026-01-05,9000,payment\n").encode())])[0]
    assert files.load([("other.csv", (PAID + '1,"ACME, Ltd",A-1,2026-01-05,"100.00",Payment\n').encode())]) == [] and len(db.rows("SELECT * FROM payments")) == 2
    for bad in ("4,Acme,A-1,05/01/2026,100,payment", '5,Acme,A-1,2026-01-05,"1.234,50",payment'):  # refused, never guessed
        assert "could not be read" in files.load([("p.csv", (PAID + bad).encode())])[0]
    assert "not a list of payments" in files.load([("p.csv", b"Supplier,Invoice no,Payment date,Amount (SAR)\nAcme,A-1,2026-01-05,4500\n")])[0]


def test_same_invoice_number_again():
    files.clear()
    files.load([bill()])
    assert "replaces A-1.txt" in files.load([("new.txt", bill()[1])])[0] and len(client.get("/api/files").json()) == 1
    assert "already has an invoice A-1" in files.load([("z.txt", bill()[1].replace(b"Acme Parts", b"Zeta"))])[0]
    assert files.load([("c.txt", bill("A-2")[1].replace(b"Acme Parts", b"ACME PARTS, L.L.C."))]) == [] and checks.suppliers() == ["Acme Parts"]


def test_other_currency_is_left_out():
    assert "is in EUR" in files.load([("e.txt", bill()[1].replace(b"USD", b"EUR"))])[0]


def test_errors_are_marked_in_the_files():
    ask()
    view = lambda name: client.get(f"/api/files/{name}/view").json()
    mark, = [m for m in view("GL-1003.pdf")["marks"] if m["verdict"] == "confirmed"]
    assert mark["finding"] == "price:GL-1003:1" and 0.44 < mark["box"][1] < mark["box"][3] < 0.49  # the freight row
    assert any(m["finding"] == "price:GL-1003:1" for m in view("contract_gulf_logistics.pdf")["marks"])
    assert any(m["invoice_no"] == "NJ-1012" for m in view("contract_najd_industrial_ar.docx")["marks"])
    sheet = view("payments.xlsx")
    assert [sheet["rows"][m["row"]][2] for m in sheet["marks"] if m["finding"] == "duplicate:GL-1004:0"] == ["GL-1004", "GL-1004"]
    assert client.get("/api/files/GL-1003.pdf/pages/0.png").content[:4] == b"\x89PNG"
    assert client.get("/api/files/GL-1003.pdf/pages/9.png").status_code == 404
    assert client.get("/api/files/..%2Fapp.db/original").status_code == 404


SCANNED = """INVOICE
Supplier: Gulf Logistics Co.
Bill to: Al Waha Trading Group
Invoice no: GL-2001
Invoice date: 2026-11-03
PO number: PO-9001
Code   Description   Quantity   Unit price   Amount
GL-PAL   Palletised freight Riyadh-Jeddah   200   138.00   27,600.00
Total due (USD)   27,600.00"""


def upload_extra(monkeypatch, *readings):
    """The files in sample_extra, with a stand-in for the AI that reads the scan."""
    answers = iter(readings)
    monkeypatch.setattr(config, "VISION_MODEL", "test")
    monkeypatch.setattr(llm, "read_image", lambda png: next(answers))
    return files.load([(p.name, p.read_bytes()) for p in EXTRA.iterdir()])


def test_scan_and_excel_invoices(monkeypatch):
    wrong = SCANNED.replace("27,600.00\n", "27,800.00\n")
    assert upload_extra(monkeypatch, wrong, SCANNED) == []  # a misread scan gets another look
    _, rep = ask()
    assert rep["total"] == 92000 + 3600 + 900 + 595
    scan = client.get("/api/files/GL-2001_scan.pdf/view").json()
    mark, = scan["marks"]
    assert scan["pages"] == 1 and 0.44 < mark["box"][1] < mark["box"][3] < 0.49  # found on a tilted scan
    excel = client.get("/api/files/RS-2001.xlsx/view").json()
    assert excel["rows"][excel["marks"][0]["row"]][0] == "RS-FLM"


def test_scan_that_cannot_be_proven_is_left_out(monkeypatch):
    assert "could not be read reliably" in upload_extra(monkeypatch, *[SCANNED.replace("138.00", "133.00")] * 3)[0]
    images = scans.pages("a.pdf", (EXTRA / "GL-2001_scan.pdf").read_bytes())
    text = "Supplier: Gulf Logistics Co.\n2.1 Freight (code GL-PAL): USD {} per pallet."
    answers = iter(["120.00", "129.00", "120.00", "120.00", "129.00", "126.00"])
    monkeypatch.setattr(llm, "read_image", lambda png: text.format(next(answers)))
    assert "120.00" in files.read_scan(images)[0]  # a contract needs two readings that agree
    with pytest.raises(ValueError):
        files.read_scan(images)


FOREIGN = """Delta Office Supplies L.L.C.                         TAX INVOICE
Invoice Number: 1001          Date: 14/03/2026
Office chair      10      USD 450.00    USD 4,500.00
VAT 15%                                 USD 675.00
Amount due                              USD 5,175.00"""
COPY = {"supplier": "Delta Office Supplies L.L.C.", "invoice_no": "1001", "invoice_date": "2026-03-14", "tax": 675, "total": 5175,
        "lines": [{"description": "Office chair", "quantity": 10, "unit_price": 450, "amount": 4500}]}


@pytest.mark.parametrize("change, ok", [({}, True), ({"total": 5176}, False), ({"supplier": "Somebody Else"}, False), ({"invoice_date": "2026-03-15"}, False),
                                        ({"lines": [{"description": "x", "quantity": 9, "unit_price": 500, "amount": 4500}]}, False)])
def test_another_layout_is_copied_by_the_ai_and_checked(monkeypatch, change, ok):
    monkeypatch.setattr(config, "MODEL", "test")
    monkeypatch.setattr(llm, "cached", lambda *a, ask: ask())
    monkeypatch.setattr(llm, "structured", lambda *a: files.Invoice(**COPY | change))
    problems = files.load([("bill.txt", FOREIGN.encode())])
    assert problems == [] if ok else "with certainty" in problems[0]


# ---- safety --------------------------------------------------------------------------------------------------
@pytest.mark.parametrize("sql", ["DELETE FROM invoices", "SELECT * FROM findings", "UPDATE payments SET amount=0", "ATTACH DATABASE 'x.db' AS x"])
def test_ai_sql_can_only_read_business_tables(sql):
    with pytest.raises(Exception):
        db.read_only_query(sql)
    assert db.read_only_query("SELECT COUNT(*) AS n FROM invoices") == [{"n": 100}]


def test_other_websites_cannot_press_our_buttons():
    assert client.post("/api/clear", headers={"Sec-Fetch-Site": "cross-site"}).status_code == 403
    assert client.get("/api/status", headers={"Host": "evil.example"}).status_code == 400
    assert client.get("/api/status").json()["invoices"] == 100


def test_loading_and_checking_never_overlap():
    with main.busy:
        assert {client.post(p).status_code for p in ("/api/sample", "/api/clear")} == {409}
        assert client.post("/api/investigate", json={"question": "Any errors?"}).status_code == 409
    ask()
    assert not main.busy.locked()  # free again after a check


def test_invented_contract_terms_are_rejected():
    text = "2.1 Steel bracket (code NJ-BRK): USD 45.00 per unit."
    good = contracts.Term(type="price", code="NJ-BRK", amount=45, quote=text)
    assert contracts.grounded(good, text)
    assert not contracts.grounded(good.model_copy(update={"amount": 40.0}), text)
    assert not contracts.grounded(good.model_copy(update={"quote": "2.1 Steel bracket: USD 40.00"}), text)
    assert contracts.start_date("With effect from 1 July 2026, the price") == "2026-07-01"


@pytest.mark.parametrize("lead_id, verdict, quote, answer", [
    ("duplicate:FA-1020:0", "dismissed", "Each invoice is payable once.", "not innocent"),      # paid twice, called a double entry
    ("duplicate:HZ-1013:0", "confirmed", "", "different purchase orders"),                       # two sites, two orders
    ("duplicate:HZ-1013:0", "dismissed", "Daily cleaning (Site: Dammam warehouse)", None),       # the order proves it
    ("price:HZ-1008:1", "dismissed", "the window cleaning rate", "not an amendment"),            # the supplier's own claim
    ("price:HZ-1008:1", "confirmed", "", "mentions this invoice"),                               # did not read the email
])
def test_verifier_catches_mistakes_a_real_model_made(lead_id, verdict, quote, answer):
    lead = next(f for f in ask()[1]["findings"] if f["id"] == lead_id)
    problem = graph.objection(lead, {"verdict": verdict, "evidence_quote": quote}, checks.settle(lead)["amount"])
    assert answer in problem if answer else problem is None


# ---- the AI agent, with a stand-in for the model ----------------------------------------------------------------
class ScriptedModel(BaseChatModel):
    """Looks at the payments, then gives verdicts. In the first round it clears everything with an invented quote."""
    _llm_type = "scripted"
    failures: list = []  # errors to raise first

    def bind_tools(self, tools, **kwargs):
        return self

    def _generate(self, messages, stop=None, run_manager=None, **kwargs):
        if self.failures:
            raise self.failures.pop(0)
        task = json.loads(messages[1].content)
        if not any(isinstance(m, ToolMessage) for m in messages):
            name, args = "list_payments", {"invoice_no": task["leads"][0]["invoice"]["invoice_no"]}
        else:
            name, args = "Verdicts", {"verdicts": [self.verdict(task, x) for x in task["leads"]]}
        reply = AIMessage("Checking.", tool_calls=[{"name": name, "args": args, "id": str(len(messages))}], usage_metadata={"input_tokens": 9, "output_tokens": 1, "total_tokens": 10})
        return ChatResult(generations=[ChatGeneration(message=reply)])

    def verdict(self, task, lead):
        truth = next(c for c in KEY["cases"] if c["check"] == "duplicate" and c["invoice_no"] == lead["invoice"]["invoice_no"])
        quote = {"Red Sea Packaging": "Refund of second payment", "Horizon Facilities Services": "Site: Dammam warehouse"}.get(task["supplier"], "")
        right = {"verdict": truth["verdict"], "reason": truth["why"], "evidence_quote": quote}
        return {"lead_id": lead["lead_id"]} | (right if task["reviewer_objections"] else {"verdict": "dismissed", "reason": "Fine", "evidence_quote": "an invented quote"})


def failure(status):
    e = RuntimeError("provider error")
    e.status_code = status
    return e


def use_ai(monkeypatch, model):
    def structured(schema, system, text):
        if schema is graph.Plan:
            return graph.Plan(checks=["duplicate"], suppliers=[])
        clauses = [r["text"] for r in db.rows("SELECT p.text FROM passages p JOIN files f ON f.name=p.document WHERE f.text=?", (text,))]
        return contracts.Terms(terms=[*offline.terms(clauses), {"type": "price", "code": "ZZ-ZZZ", "amount": 1, "quote": "9.9 Invented clause"}])
    monkeypatch.setattr(config, "MODEL", "test:scripted")
    monkeypatch.setattr(llm, "structured", structured)
    monkeypatch.setattr(llm, "cached", lambda *a, ask: ask())
    monkeypatch.setattr(llm, "chat", lambda *a: model)


def test_ai_agent_and_verifier(monkeypatch):
    use_ai(monkeypatch, ScriptedModel(failures=[failure(400)]))  # one unreadable answer is simply asked again
    events, rep = ask("Did we pay any invoice twice?")
    assert sum(e["kind"] == "objection" for e in events) == 5  # every invented quote was sent back
    assert any("1 rejected" in e.get("text", "") for e in events)
    assert rep["total"] == 24500 and {f["verdict"] for f in rep["findings"]} == {"confirmed", "dismissed"}
    tool = next(e for e in events if e["kind"] == "tool")
    assert tool["why"] == "Checking." and tool["args"] and "payment" in tool["result"]
    run = client.get("/api/runs").json()[0]
    assert (run["sent_back"], run["failed"], run["model_calls"], run["tokens"]) == (5, 0, 20, 200)


def test_an_unreadable_answer_is_asked_again_differently(monkeypatch):
    seen = []

    class Picky(ScriptedModel):
        def bind_tools(self, tools, **kwargs):
            return self.bind(temperature=kwargs.get("temperature", 0))

        def _generate(self, messages, stop=None, run_manager=None, temperature=0, **kwargs):
            seen.append((temperature, messages[-1].content == llm.AGAIN))
            if not temperature:  # the same request always fails the same way
                raise failure(400)
            return super()._generate([m for m in messages if m.content != llm.AGAIN])
    use_ai(monkeypatch, Picky())
    monkeypatch.setattr(config, "MAX_PARALLEL", 1)
    events, rep = ask("Did we pay any invoice twice?")
    assert rep["total"] == 24500 and not any(e["kind"] == "error" for e in events)
    assert seen[:2] == [(0, False), (.3, True)]


def test_one_unreadable_answer_does_not_stop_the_plan(monkeypatch):
    tries = []

    class Fake:
        error = failure(400)

        def with_structured_output(self, *a, **k):
            return self

        def invoke(self, messages):
            tries.append(messages)
            if len(tries) == 1:
                raise self.error
            return "a plan"
    monkeypatch.setattr(llm, "chat", lambda *a: Fake())
    assert llm.structured(graph.Plan, "s", "u") == "a plan" and len(tries) == 2
    tries.clear()
    Fake.error = failure(429)
    with pytest.raises(RuntimeError):  # without quota it is not asked again
        llm.structured(graph.Plan, "s", "u")
    assert len(tries) == 1


def test_contracts_are_read_again_by_another_reader(monkeypatch):
    ask()
    before = len(db.rows("SELECT * FROM contract_terms"))
    assert any("already read" in e.get("text", "") for e in ask()[0])
    use_ai(monkeypatch, ScriptedModel())
    events, _ = ask("Did we pay any invoice twice?")
    assert any(e.get("text", "").startswith("Read contract") for e in events)
    assert len(db.rows("SELECT * FROM contract_terms")) == before  # replaced, not added


def test_a_failing_ai_leaves_the_case_to_a_person(monkeypatch):
    use_ai(monkeypatch, ScriptedModel(failures=[TimeoutError("no answer")] * 50))
    _, rep = ask("Did we pay any invoice twice?")
    assert rep["total"] == 0 and {f["verdict"] for f in rep["findings"]} == {"needs_review"}


def test_no_quota_keeps_the_last_results(monkeypatch):
    ask()
    use_ai(monkeypatch, ScriptedModel(failures=[failure(429)] * 50))
    r = client.post("/api/investigate", json={"question": "Did we pay any invoice twice?"})
    last = json.loads(r.text.splitlines()[-1])
    assert last["kind"] == "failed" and "usage limit" in last["text"]
    assert client.get("/api/report").json()["total"] == 92000 and len(client.get("/api/runs").json()) == 1


def test_a_general_question_runs_every_check(monkeypatch):
    use_ai(monkeypatch, None)
    monkeypatch.setattr(graph, "show", lambda *a, **k: None)
    assert graph.plan({"question": "Are we losing money anywhere?", "flow": "contract"})["checks"] == list(checks.CHECKS)  # although the AI chose only one
    assert graph.plan({"question": "Was anything paid twice?", "flow": "contract"})["checks"] == ["duplicate"]


def reconcile():
    r = client.post("/api/investigate", json={"question": "Reconcile each invoice", "flow": "invoice"})
    return [json.loads(x) for x in r.text.splitlines()], client.get("/api/report").json()


def test_invoice_only_needs_no_contract_and_no_ai(monkeypatch):
    files.clear()
    bill = "INVOICE\nSupplier: Solo Ltd\nInvoice no: S-1\nInvoice date: 2026-06-01\nCode   Description   Quantity   Unit price   Amount\nA   Bolt   10   10.00   {line}\nVAT 10%   {tax}\nTotal due (USD)   {total}"
    assert files.load([("s1.txt", bill.format(line="120.00", tax="12.00", total="132.00").encode()),
                       ("s2.txt", bill.replace("S-1", "S-2").format(line="100.00", tax="15.00", total="115.00").encode()),
                       ("s3.txt", bill.replace("S-1", "S-3").format(line="100.00", tax="10.00", total="110.00").encode())]) == []
    monkeypatch.setattr(config, "MODEL", "a-model")
    monkeypatch.setattr(llm, "chat", lambda *a: pytest.fail("the AI was used"))
    monkeypatch.setattr(llm, "structured", lambda *a: pytest.fail("the AI was used"))
    events, rep = reconcile()
    assert events[-1]["kind"] == "done"
    assert {(f["invoice_no"], f["check"], f["amount"]) for f in rep["findings"]} == {("S-1", "math", 22.0), ("S-2", "tax", 5.0)}
    assert (rep["mode"], rep["found"], rep["offline"]) == ("code", 2, False)


def test_invoice_only_keeps_the_contract_results():
    _, before = ask()
    events, after = reconcile()
    assert not any("Read contract" in e.get("text", "") or e.get("case") for e in events)
    assert after["findings"] == before["findings"] and after["offline"]


def test_two_checks_never_claim_more_than_was_paid():
    files.clear()
    bill = "INVOICE\nSupplier: Acme Parts\nInvoice no: {}\nInvoice date: {}\nPO number: PO-1\nCode   Description   Quantity   Unit price   Amount\nB   Bolt   100   12.00   1,200.00\nTotal due (USD)   1,200.00"
    files.load([("a.txt", bill.format("A-1", "2026-06-01").encode()), ("b.txt", bill.format("A-2", "2026-06-10").encode()),
                ("p.csv", b"payment_id,supplier,invoice_no,payment_date,amount,type\n1,Acme Parts,A-1,2026-07-01,1200,payment\n2,Acme Parts,A-2,2026-07-02,1200,payment")])
    with db.connect() as con:
        con.execute("INSERT INTO contract_terms(document,supplier,type,code,name,amount,quote) VALUES('c','Acme Parts','price','B','Bolt',10,'the clause')")
    ask("Are any prices wrong?")
    _, rep = ask("Was anything paid twice?")
    assert sum(f["amount"] for f in rep["findings"] if f["invoice_no"] == "A-2") == 1200


def test_large_payment_list_is_quick():
    start = time.time()
    files.load([("big.csv", (PAID + "".join(f"{i},Supplier {i % 50},INV-{i},2026-01-05,10,payment\n" for i in range(20000))).encode())])
    assert time.time() - start < 5
