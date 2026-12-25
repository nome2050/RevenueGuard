"""Fixes from the audit of the check graph, the audit agents, the AI calls and the letters."""
import json

from langchain_core.exceptions import ModelRateLimitError
from langchain_google_genai.chat_models import (GoogleAuthenticationError, GoogleConnectionError, GoogleInvalidRequestError,
                                                GoogleRateLimitError)

from .test_app import (PAID, PLAIN, PRICE, ScriptedModel, acme, approve, ask, audit_run, bill, check, client, critic_run, data,  # noqa: F401
                       falcon_rule, files, signed_out, sums, use_ai)
from app import audit, db, graph, llm  # noqa: E402


# ---- Gemini's errors carry their HTTP status only in their type ------------------------------------------
def test_gemini_errors_are_understood():
    assert "usage limit" in llm.unavailable(GoogleRateLimitError("429 RESOURCE_EXHAUSTED"))
    assert "API key" in llm.unavailable(GoogleAuthenticationError("401"))
    assert "not answering" in llm.unavailable(GoogleConnectionError("down"))
    tries = []
    def ask(n):
        tries.append(n)
        if n == 0:
            raise GoogleInvalidRequestError("400 the function call could not be parsed")
        return "ok"
    assert llm.ask_again(ask) == "ok" and tries == [0, 1]  # an unreadable answer is asked again


def test_a_gemini_quota_error_keeps_the_last_results(monkeypatch):
    ask()
    use_ai(monkeypatch, ScriptedModel(failures=[ModelRateLimitError("quota")] * 50))
    assert check("Did we pay any invoice twice?")["state"] == "failed"
    assert client.get("/api/report").json()["total"] == 92000  # not overwritten with cases for a person


# ---- the critic can only send a finding to a person ---------------------------------------------------
def test_a_doubted_sum_goes_to_a_person_not_back_to_an_investigator(monkeypatch):
    sums(line="1,300.00", tax="VAT 15%   295.00", total="1,695.00", contract="Contract with Acme Parts. Thank you for your business.")
    critic_run(monkeypatch, [{"math:A-1:1": "Maybe the supplier had a reason."}])
    asked = []
    def investigator(case, say):  # would clear plain arithmetic with any quote it finds
        asked.extend(x["id"] for x in case["leads"])
        return [graph.Verdict(lead_id=x["id"], verdict="dismissed", reason="Fine", evidence_quote="Thank you for your business.") for x in case["leads"]]
    monkeypatch.setattr(graph, "ask_agent", investigator)
    _, rep = ask()
    f = next(f for f in rep["findings"] if f["id"] == "math:A-1:1")
    assert f["verdict"] == "needs_review" and "supplier had a reason" in f["reason"] and asked == []


# ---- the per-invoice cap counts what a person approved -------------------------------------------------
def test_an_approved_case_a_person_must_judge_still_counts_in_the_cap():
    assert acme(bill(), terms=[PRICE], paid="1,Acme Parts,A-1,2026-07-01,1200,payment\n") == {"price:A-1:1": 200}
    old = {"id": "duplicate:A-1:0", "check": "duplicate", "supplier": "Acme Parts", "invoice_no": "A-1", "invoice_date": "2026-06-01",
           "line_no": None, "verdict": "needs_review", "amount": 1100, "credit": 0, "reason": "", "signal": "", "clause": None, "steps": []}
    with db.connect() as con:
        con.execute("INSERT INTO findings VALUES(?,?)", (old["id"], json.dumps(old)))
        con.execute("INSERT INTO decisions VALUES(?,?,?)", (old["id"], "approved", 1100))
    _, rep = ask("Were we charged above the contract price?")
    assert next(f for f in rep["findings"] if f["id"] == "price:A-1:1")["amount"] == 100  # 1,200 paid, 1,100 already approved


# ---- the audit agents' proof ---------------------------------------------------------------------------
def fa2000():
    tools, _, rule, _, _ = falcon_rule(numbers={"price": 90})
    files.load([("fa2.txt", PLAIN.format(s="Falcon IT Services", no="FA-2000", d="2026-06-01", po="PO-9", lines="FA-SUP   Support engineer   10   95.00   950.00", t="950.00").encode())])
    return rule


def test_one_agent_cannot_claim_a_line_and_its_whole_invoice_too():
    rule = fa2000()
    tools, proposals = audit.tools_for("Falcon IT Services", [])
    propose = lambda **k: {t.name: t for t in tools}["propose_finding"].invoke({"invoice_no": "FA-2000", "rule_id": rule["id"], "reason": "x", **k})
    assert "accepted" in propose(line_no=1, expression="10 * (95 - 90)").lower()
    assert "already" in propose(line_no=0, expression="950 - 10 * 90")  # the same 50, a second time
    assert len(proposals) == 1
    tools, proposals = audit.tools_for("Falcon IT Services", [])
    propose(line_no=0, expression="950 - 10 * 90")
    assert "already" in propose(line_no=1, expression="10 * (95 - 90)") and len(proposals) == 1


def test_a_rule_that_starts_after_the_invoice_is_not_proof():
    rule = fa2000()
    with db.connect() as con:
        con.execute("UPDATE contract_rules SET effective_from='2026-09-01'")
    tools, proposals = audit.tools_for("Falcon IT Services", [])
    {t.name: t for t in tools}["propose_finding"].invoke({"invoice_no": "FA-2000", "rule_id": rule["id"], "reason": "x", "line_no": 1, "expression": "10 * (95 - 90)"})
    assert not proposals[0]["proved"] and "2026-09-01" in proposals[0]["why"]


# ---- rule findings across runs ---------------------------------------------------------------------------
def test_an_approved_rule_finding_is_not_claimed_again_under_another_rule(monkeypatch):
    tools, _, rule, line, term = falcon_rule(numbers={"price": 90})
    with db.connect() as con:  # the same price, read again from the amendment's twin wording
        con.execute("INSERT INTO contract_rules(document,supplier,kind,description,applies_to,numbers,quote) SELECT document,supplier,kind,description,applies_to,numbers,"
                    "(SELECT quote FROM contract_terms WHERE document=contract_rules.document AND quote<>contract_rules.quote LIMIT 1) FROM contract_rules WHERE id=?", (rule["id"],))
    twin = db.one("SELECT id FROM contract_rules ORDER BY id DESC")["id"]
    expression = f"{line['quantity']:g} * ({line['unit_price']:g} - 90)"
    audit_run(monkeypatch, None)
    use = iter([rule["id"], twin])
    monkeypatch.setattr(graph, "ask_auditor", lambda case, tools, say: case["supplier"] == "Falcon IT Services" and {t.name: t for t in tools}["propose_finding"].invoke(
        {"invoice_no": "FA-1008", "rule_id": next(use), "line_no": 1, "reason": "x", "expression": expression}))
    first, = [f for f in ask()[1]["findings"] if f["check"] == "rule"]
    approve(first["id"])
    rules = [f for f in ask()[1]["findings"] if f["check"] == "rule"]
    assert [f["id"] for f in rules] == [first["id"]]


def test_an_audit_that_fails_keeps_the_rule_findings_of_the_last_run(monkeypatch):
    tools, _, rule, line, term = falcon_rule(numbers={"price": 90})
    expression = f"{line['quantity']:g} * ({line['unit_price']:g} - 90)"
    audit_run(monkeypatch, {"supplier": "Falcon IT Services", "args": {"invoice_no": "FA-1008", "rule_id": rule["id"], "line_no": 1, "expression": expression, "reason": "x"}})
    before = [f for f in ask()[1]["findings"] if f["check"] == "rule"]
    def broken(case, tools, say):
        raise TimeoutError("the model did not answer")
    monkeypatch.setattr(graph, "ask_auditor", broken)
    events, rep = ask()
    assert any(e["kind"] == "error" for e in events)
    assert [f for f in rep["findings"] if f["check"] == "rule"] == before


def test_a_supplier_with_many_invoices_sends_the_auditor_headers_only(monkeypatch):
    fa2000()
    sent = []
    monkeypatch.setattr(graph, "run_agent", lambda agent, task, say, *a: sent.append(task))
    monkeypatch.setattr(graph, "create_agent", lambda *a, **k: None)
    monkeypatch.setattr(graph, "AUDIT_LINES", 1)
    graph.ask_auditor({"supplier": "Falcon IT Services", "leads": []}, [], lambda *a, **k: None)
    assert sent and all("lines" not in i for i in sent[0]["invoices"]) and "read_invoice" in sent[0]["note"]
