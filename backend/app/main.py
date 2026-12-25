"""The web API. The screens in frontend/ call these addresses."""
import imaplib
import json
import smtplib
from contextlib import asynccontextmanager
from typing import Literal

import pypdfium2 as pdfium
from fastapi import Depends, FastAPI, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.middleware.trustedhost import TrustedHostMiddleware

from . import auth, automation, checks, claims, config, db, files, jobs, letters, llm, viewer

db.init()
auth.announce()


@asynccontextmanager
async def lifespan(_):
    automation.start()  # the checks that start on their own
    yield

app = FastAPI(title="RevenueGuard", lifespan=lifespan)
app.include_router(auth.router)
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost", "testserver", config.HOST])
busy = jobs.busy


@app.middleware("http")
async def same_site(request: Request, call_next):
    """Another website open in the browser must not be able to press our buttons, with or without a login."""
    if request.headers.get("sec-fetch-site") in ("cross-site", "same-site") and request.method != "GET":
        return JSONResponse({"detail": "Requests from other websites are refused."}, 403)
    if not auth.allowed(request):
        return JSONResponse({"detail": "Sign in first."}, 401)
    response = await call_next(request)
    if request.url.path in ("/", "/index.html"):  # the page names the current build; the build's own files may be kept
        response.headers["Cache-Control"] = "no-cache"
    return response


def one_at_a_time():
    """Loading files and checking payments never run at the same time."""
    if not busy.acquire(blocking=False):
        raise HTTPException(409, "Files are being read or a check is running. Wait until it ends, or stop the check.")
    try:
        yield
    finally:
        busy.release()


# ---- files -------------------------------------------------------------------------------------------
@app.get("/api/status")
def status():
    count = lambda table, where="1=1": db.one(f"SELECT COUNT(*) n FROM {table} WHERE {where}")["n"]
    spend = {r["currency"]: r["total"] for r in db.rows("SELECT currency, SUM(total) AS total FROM invoices GROUP BY currency ORDER BY 2 DESC")}
    return {"mode": "model" if llm.enabled() else "offline", "model": config.MODEL, "vision": config.VISION_MODEL, "spend": spend,
            "contracts": count("files", "kind IN ('contract','amendment')"), "invoices": count("invoices"), "payments": count("payments"),
            "running": jobs.active(), "last_run_at": db.one("SELECT MAX(at) at FROM runs")["at"]}


@app.post("/api/sample", dependencies=[Depends(one_at_a_time)])
def sample():
    return {"problems": files.load_sample(), **status()}


@app.post("/api/upload", dependencies=[Depends(one_at_a_time)])
def upload(uploads: list[UploadFile] = File(alias="files")):
    data = [(f.filename or "file", f.file.read(files.MAX_BYTES + 1)) for f in uploads]
    if sum(len(d) for _, d in data) > files.MAX_BYTES:
        raise HTTPException(413, "Upload 60 MB or less at a time.")
    before = status()["invoices"]
    try:
        problems = files.load(data)
    except ValueError as e:
        raise HTTPException(400, str(e))
    automation.uploaded(status()["invoices"] - before, problems)
    return {"problems": problems, **status()}


@app.post("/api/clear", dependencies=[Depends(one_at_a_time)])
def clear():
    files.clear()
    return status()


@app.get("/api/files")
def list_files():
    return db.rows("""SELECT f.name, f.kind, f.supplier, f.ref, f.scan, i.invoice_date, i.total, i.currency,
                      json_extract(d.body,'$.doubts') IS NOT NULL AS doubtful
                      FROM files f LEFT JOIN invoices i ON i.document=f.name LEFT JOIN invoice_details d USING(invoice_no) ORDER BY f.kind, f.supplier, i.invoice_date, f.name""")


def known_file(name: str) -> dict:
    """Only files in the database are served, so a request can never reach another path."""
    file = db.one("SELECT * FROM files WHERE name=?", (name,))
    if not file:
        raise HTTPException(404, "No such file")
    return file


@app.get("/api/files/{name}/view")
def view_file(name: str):
    return viewer.view(known_file(name), findings())


@app.get("/api/files/{name}/pages/{n}.png")
def file_page(name: str, n: int):
    try:
        # A stored file never changes under its name (a different file gets a new name), so the browser may keep the picture
        return Response(viewer.page_png(known_file(name), n), media_type="image/png", headers={"Cache-Control": "private, max-age=3600"})
    except (IndexError, FileNotFoundError, pdfium.PdfiumError):
        raise HTTPException(404, "No such page")


@app.get("/api/invoices/{no:path}")  # a number may hold a slash: 2024-25/309
def invoice(no: str):
    """One invoice in full: who and what, every line, payments, and every check with its result."""
    inv = db.one("SELECT * FROM invoices WHERE invoice_no=?", (no,))
    if not inv:
        raise HTTPException(404, "No such invoice")
    row = db.one("SELECT body FROM invoice_details WHERE invoice_no=?", (no,))
    return {"invoice": inv, "details": json.loads(row["body"]) if row else {},
            "lines": db.rows("SELECT * FROM invoice_lines WHERE invoice_no=? ORDER BY line_no", (no,)),
            "payments": db.rows("SELECT payment_id, payment_date, amount, type, memo FROM payments WHERE invoice_no=? AND supplier=? ORDER BY payment_date", (no, inv["supplier"])),
            "contracts": [r["name"] for r in db.rows("SELECT name FROM files WHERE supplier=? AND kind IN ('contract','amendment') ORDER BY name", (inv["supplier"],))],
            "email": claims.address(inv["supplier"]), "checks": checks.invoice_report(no, findings())}


@app.post("/api/invoices/{no:path}/checked")
def invoice_checked(no: str):
    """A person compared a doubtful invoice with its document and found it right: from the next check on it counts as read with certainty."""
    if not (why := checks.doubts(no)):
        raise HTTPException(400, "There is nothing in doubt on this invoice.")
    with db.connect() as con:
        con.execute("UPDATE invoice_details SET body=json_remove(body,'$.doubts') WHERE invoice_no=?", (no,))
    db.log("reviewer", "invoice checked", {"invoice": no, "was_in_doubt": why})
    return invoice(no)


@app.get("/api/files/{name}/original")
def original_file(name: str):
    return FileResponse(files.store() / known_file(name)["name"], filename=name)


# ---- the check ---------------------------------------------------------------------------------------
class Question(BaseModel):
    question: str = Field(min_length=3, max_length=500)
    flow: Literal["contract", "invoice"] = "contract"


@app.get("/api/queue")
def queue():
    return jobs.view()


@app.post("/api/queue")
def add_check(q: Question):
    if not status()["invoices"]:
        raise HTTPException(400, "Load some invoices first.")
    try:
        jobs.add(q.question, q.flow)
    except jobs.Full as e:
        raise HTTPException(409, str(e))
    return jobs.view()


@app.delete("/api/queue/{id}")
def stop_check(id: int):
    """Stop the running check or remove a waiting one. One that just ended is no error: the answer shows it is gone."""
    jobs.stop(id)
    return jobs.view()


# ---- results and decisions -----------------------------------------------------------------------------
def findings() -> list[dict]:
    decided = {d["finding_id"]: d["decision"] for d in db.rows("SELECT * FROM decisions")}
    currency = {r["invoice_no"]: r["currency"] for r in db.rows("SELECT invoice_no, currency FROM invoices")}
    found = [json.loads(r["body"]) for r in db.rows("SELECT body FROM findings")]
    return sorted([f | {"decision": decided.get(f["id"]), "currency": currency.get(f.get("invoice_no"), "")} for f in found], key=lambda f: -f["amount"])


@app.get("/api/report")
def report():
    run = db.one("SELECT at, body, trace FROM runs ORDER BY id DESC LIMIT 1")
    # An invoice-only check keeps the earlier contract results, so say if those came from the offline rules.
    judged = db.one("SELECT json_extract(body,'$.mode') AS mode FROM runs WHERE json_extract(body,'$.mode')<>'code' ORDER BY id DESC LIMIT 1")
    # Files that came after the last full check, so the saved amounts may be out of date.
    stale = db.one("""SELECT 1 FROM audit_log WHERE action='files loaded' AND json_extract(detail,'$.files')>0 AND id > COALESCE(
                      (SELECT MAX(id) FROM audit_log WHERE action='investigation finished' AND json_extract(detail,'$.full')),
                      (SELECT MAX(id) FROM audit_log WHERE action='investigation finished'))""")
    return run and {**json.loads(run["body"]), "stale": bool(stale), "offline": bool(judged) and judged["mode"] == "offline", "at": run["at"], "trace": json.loads(run["trace"] or "[]"), "findings": findings(), "gaps": checks.gaps()}


class Decision(BaseModel):
    ids: list[str]
    decision: Literal["approved", "rejected", "open"]


def too_much(con, ids: list[str]) -> None:
    """All claims on one invoice together may not be more than was paid for it, or billed if it is not paid yet."""
    approved = {r["finding_id"] for r in con.execute("SELECT finding_id FROM decisions WHERE decision='approved'")}
    found = [json.loads(r["body"]) for r in con.execute("SELECT body FROM findings")]
    for no in {f["invoice_no"] for f in found if f["id"] in ids}:
        most = con.execute("""SELECT COALESCE((SELECT SUM(CASE type WHEN 'refund' THEN -p.amount ELSE p.amount END) FROM payments p
                              WHERE p.invoice_no=i.invoice_no AND p.supplier=i.supplier), i.total) FROM invoices i WHERE invoice_no=?""", (no,)).fetchone()[0]
        if sum(f["amount"] for f in found if f["invoice_no"] == no and f["id"] in approved) > most + 0.01:
            raise HTTPException(409, f"Together, the claims on {no} would be more than was paid. Undo another claim on {no} first.")


@app.post("/api/decisions")
def decide(d: Decision):
    amounts = {f["id"]: f["amount"] for f in findings() if f["verdict"] != "dismissed"}
    if any(amounts.get(i, 0) <= 0 for i in d.ids):
        raise HTTPException(400, "This finding cannot be decided")
    if done := claims.claimed(d.ids):
        raise HTTPException(409, f"{len(done)} of these cases are already in a claim. Change the claim's status on the Claims screen instead.")
    with db.connect() as con:
        for i in d.ids:
            con.execute("DELETE FROM decisions WHERE finding_id=?", (i,))
            if d.decision != "open":
                con.execute("INSERT INTO decisions VALUES(?,?,?)", (i, d.decision, amounts[i]))
        if d.decision == "approved":
            too_much(con, d.ids)
    db.log("reviewer", d.decision, d.ids)
    out = report()
    if d.decision == "approved" and claims.settings()["send_mode"] == "auto":
        # The decision is saved either way. An email that fails stays a draft, and the screen says why.
        found, held = findings(), []
        for supplier in sorted({f["supplier"] for f in found if f["id"] in d.ids}):
            try:
                claims.send_drafted(found, supplier)
            except claims.Held as e:
                held.append(str(e))
            except Exception as e:
                out = out | {"email_error": f"{supplier}: {str(e)[:200]}"}
        out = out | {"emailed": True} | ({"email_held": held} if held else {})
    return out


class Quote(BaseModel):
    text: str = Field(min_length=1, max_length=3000)


@app.post("/api/translate")
def translate(q: Quote):
    """A quote shown on a case, in the other language (Arabic and English). Only quotes in the results, so it is not a free translator."""
    if not llm.enabled():
        raise HTTPException(400, "Translation needs the AI model.")
    known = {t for f in findings() for t in (f.get("quote"), (f.get("clause") or {}).get("quote")) if t}
    if q.text not in known:
        raise HTTPException(400, "Only quotes in the results can be translated.")
    try:
        text, to = llm.translate(q.text)
    except Exception as e:
        raise HTTPException(502, llm.unavailable(e) or "The translation failed. The original words above are the proof.")
    return {"text": text, "to": to}


@app.get("/api/letters")
def get_letters():
    """The letters still to send: one per supplier, from the approved cases not yet in a claim."""
    return [l | {"to": claims.address(l["supplier"])} for l in letters.letters(claims.drafts(findings()))]


class Write(BaseModel):
    supplier: str


@app.post("/api/letters/write")
def write_letter(w: Write):
    """Only on a click: the email writer rewrites one supplier's letter as a person would, with its facts checked by code."""
    try:
        letter = letters.write(claims.drafts(findings()), w.supplier)
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(502, llm.unavailable(e) or f"The email writer failed: {type(e).__name__}. Your letter is unchanged.")
    return letter | {"to": claims.address(w.supplier)}


# ---- claims, email and settings ---------------------------------------------------------------------
@app.get("/api/claims")
def get_claims():
    return claims.listing(findings())


class Status(BaseModel):
    ids: list[str]
    status: str
    note: str = Field("", max_length=1000)
    received: float | None = None


@app.post("/api/claims/status")
def claim_status(s: Status):
    known = {f["id"]: f for f in findings() if f["decision"] == "approved"} | {
        c["finding_id"]: {"id": c["finding_id"], **c} for c in db.rows("SELECT * FROM claims")}
    if not s.ids or any(i not in known for i in s.ids):
        raise HTTPException(400, "Only cases you chose to claim have a claim status.")
    try:
        claims.set_status([known[i] for i in s.ids], s.status, s.note, s.received)
    except ValueError as e:
        raise HTTPException(400, str(e))
    return claims.listing(findings())


class Email(BaseModel):
    supplier: str
    subject: str = Field(min_length=1, max_length=300)
    body: str = Field(min_length=1, max_length=50_000)


@app.post("/api/claims/send")
def send_claim(m: Email):
    """Sends a real email to the supplier. Only from a person's click, or from auto mode that the person switched on."""
    try:
        claims.send(m.supplier, m.subject, m.body, findings())
    except ValueError as e:
        raise HTTPException(400, str(e))
    except (OSError, smtplib.SMTPException) as e:
        raise HTTPException(502, f"The mail server did not take the email: {e}")
    return claims.listing(findings())


@app.get("/api/settings")
def get_settings():
    return claims.settings()


@app.put("/api/settings")
def put_settings(new: dict):
    try:
        return claims.save_settings(new)
    except (ValueError, TypeError) as e:
        raise HTTPException(400, str(e))


class Test(BaseModel):
    to: str = ""


@app.get("/api/automation")
def get_automation():
    return automation.settings()


@app.put("/api/automation")
def put_automation(new: dict):
    try:
        return automation.save_settings(new)
    except (ValueError, TypeError) as e:
        raise HTTPException(400, str(e))


@app.post("/api/settings/test")
def test_email(t: Test):
    try:
        claims.test(t.to)
    except ValueError as e:
        raise HTTPException(400, str(e))
    except (OSError, smtplib.SMTPException) as e:
        raise HTTPException(502, f"The mail server refused: {e}")
    return {"ok": True}


# ---- supplier replies from the inbox -------------------------------------------------------------------
@app.get("/api/settings/imap")
def get_imap():
    return claims.imap_settings()


@app.put("/api/settings/imap")
def put_imap(new: dict):
    try:
        return claims.save_imap(new)
    except (ValueError, TypeError) as e:
        raise HTTPException(400, str(e))


@app.post("/api/settings/imap/test")
def test_imap():
    try:
        return {"ok": True, "messages": claims.test_inbox()}
    except ValueError as e:
        raise HTTPException(400, str(e))
    except (OSError, imaplib.IMAP4.error) as e:
        raise HTTPException(502, f"The inbox refused: {e}")


@app.post("/api/claims/check-replies")
def check_replies():
    """Reads new replies and moves their claims forward. Never sends anything."""
    try:
        return claims.check_replies(findings())
    except ValueError as e:
        raise HTTPException(400, str(e))
    except (OSError, imaplib.IMAP4.error) as e:
        raise HTTPException(502, f"The inbox refused: {e}")
    except Exception as e:  # the replies read before the AI failed are kept
        raise HTTPException(502, llm.unavailable(e) or f"{type(e).__name__}: {str(e)[:300]}")


@app.get("/api/claims/replies")
def get_replies():
    return claims.replies()


class Answer(BaseModel):
    body: str = Field(min_length=1, max_length=50_000)


@app.post("/api/claims/replies/{message_id:path}/send")
def send_reply(message_id: str, a: Answer):
    """Sends a real email: only from a person's click."""
    try:
        claims.send_reply(message_id, a.body)
    except ValueError as e:
        raise HTTPException(400, str(e))
    except (OSError, smtplib.SMTPException) as e:
        raise HTTPException(502, f"The mail server did not take the email: {e}")
    return claims.replies()


@app.get("/api/contacts")
def get_contacts():
    return claims.contacts()


@app.put("/api/contacts")
def put_contacts(emails: dict[str, str]):
    try:
        claims.save_contacts(emails)
    except ValueError as e:
        raise HTTPException(400, str(e))
    return claims.contacts()


@app.get("/api/runs")
def runs():
    """Figures of the last runs, counted from what each run recorded."""
    out = []
    for r in db.rows("SELECT id, at, body, trace FROM runs ORDER BY id DESC LIMIT 20"):
        trace = json.loads(r["trace"] or "[]")
        kinds, calls = [e["kind"] for e in trace], [e for e in trace if e["kind"] == "model"]
        out.append({**json.loads(r["body"]), "id": r["id"], "at": r["at"], "seconds": trace[-1]["t"] if trace else None, "tools": kinds.count("tool"),
                    "model_calls": len(calls), "models": sorted({e["model"] for e in calls}), "tokens": sum(e["tokens"] for e in calls),
                    "sent_back": kinds.count("objection"), "failed": kinds.count("error")})
    return out


@app.get("/api/usage")
def usage():
    """AI tokens used, by part of the app: the planner, the readers, the agents, the translator, the email writer…"""
    return llm.usage()


@app.get("/api/audit")
def audit():
    return db.rows("SELECT at, actor, action, detail FROM audit_log ORDER BY id DESC LIMIT 100")


if config.STATIC_DIR.exists():
    app.mount("/", StaticFiles(directory=config.STATIC_DIR, html=True))
