"""The web API. The screens in frontend/ call these addresses."""
import json
from threading import Lock
from typing import Literal

import pypdfium2 as pdfium
from fastapi import Depends, FastAPI, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.middleware.trustedhost import TrustedHostMiddleware

from . import checks, config, db, files, graph, letters, llm, viewer

db.init()
app = FastAPI(title="RevenueGuard")
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost", "testserver"])
busy = Lock()


@app.middleware("http")
async def same_site(request: Request, call_next):
    """There is no login, so another website open in the browser must not be able to press our buttons."""
    if request.headers.get("sec-fetch-site") == "cross-site" and request.method != "GET":
        return JSONResponse({"detail": "Requests from other websites are refused."}, 403)
    return await call_next(request)


def one_at_a_time():
    """Loading files and checking payments never run at the same time."""
    if not busy.acquire(blocking=False):
        raise HTTPException(409, "Wait until the files are read or the current check is finished.")
    try:
        yield
    finally:
        busy.release()


# ---- files -------------------------------------------------------------------------------------------
@app.get("/api/status")
def status():
    count = lambda table, where="1=1": db.one(f"SELECT COUNT(*) n FROM {table} WHERE {where}")["n"]
    money = db.one("SELECT COALESCE(SUM(total), 0) AS spend, COALESCE(MAX(currency), '') AS currency FROM invoices")
    return {"mode": "model" if llm.enabled() else "offline", "model": config.MODEL, "vision": config.VISION_MODEL, **money,
            "contracts": count("files", "kind IN ('contract','amendment')"), "invoices": count("invoices"), "payments": count("payments")}


@app.post("/api/sample", dependencies=[Depends(one_at_a_time)])
def sample():
    return {"problems": files.load_sample(), **status()}


@app.post("/api/upload", dependencies=[Depends(one_at_a_time)])
def upload(uploads: list[UploadFile] = File(alias="files")):
    data = [(f.filename or "file", f.file.read(files.MAX_BYTES + 1)) for f in uploads]
    if sum(len(d) for _, d in data) > files.MAX_BYTES:
        raise HTTPException(413, "Upload 60 MB or less at a time.")
    try:
        return {"problems": files.load(data), **status()}
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.post("/api/clear", dependencies=[Depends(one_at_a_time)])
def clear():
    files.clear()
    return status()


@app.get("/api/files")
def list_files():
    return db.rows("""SELECT f.name, f.kind, f.supplier, f.ref, f.scan, i.invoice_date, i.total
                      FROM files f LEFT JOIN invoices i ON i.document=f.name ORDER BY f.kind, f.supplier, i.invoice_date, f.name""")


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
        return Response(viewer.page_png(known_file(name), n), media_type="image/png")
    except (IndexError, FileNotFoundError, pdfium.PdfiumError):
        raise HTTPException(404, "No such page")


@app.get("/api/files/{name}/original")
def original_file(name: str):
    return FileResponse(files.store() / known_file(name)["name"], filename=name)


# ---- the check ---------------------------------------------------------------------------------------
class Question(BaseModel):
    question: str = Field(min_length=3, max_length=500)
    flow: Literal["contract", "invoice"] = "contract"


@app.post("/api/investigate", dependencies=[Depends(one_at_a_time)])
def investigate(q: Question):
    if not status()["invoices"]:
        raise HTTPException(400, "Load some invoices first.")

    def events():
        try:
            for e in graph.run(q.question, q.flow):
                yield json.dumps(e, ensure_ascii=False) + "\n"
        except Exception as e:
            text = f"{llm.unavailable(e) or f'{type(e).__name__}: {str(e)[:300]}.'} Nothing was changed: your last results are still here."
            yield json.dumps({"kind": "failed", "text": text}) + "\n"
    return StreamingResponse(events(), media_type="application/x-ndjson")


# ---- results and decisions -----------------------------------------------------------------------------
def findings() -> list[dict]:
    decided = {d["finding_id"]: d["decision"] for d in db.rows("SELECT * FROM decisions")}
    found = [json.loads(r["body"]) for r in db.rows("SELECT body FROM findings")]
    return sorted([f | {"decision": decided.get(f["id"])} for f in found], key=lambda f: -f["amount"])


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
    with db.connect() as con:
        for i in d.ids:
            con.execute("DELETE FROM decisions WHERE finding_id=?", (i,))
            if d.decision != "open":
                con.execute("INSERT INTO decisions VALUES(?,?,?)", (i, d.decision, amounts[i]))
        if d.decision == "approved":
            too_much(con, d.ids)
    db.log("reviewer", d.decision, d.ids)
    return report()


@app.get("/api/letters")
def get_letters():
    return letters.letters([f for f in findings() if f["decision"] == "approved"])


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


@app.get("/api/audit")
def audit():
    return db.rows("SELECT at, actor, action, detail FROM audit_log ORDER BY id DESC LIMIT 100")


if config.STATIC_DIR.exists():
    app.mount("/", StaticFiles(directory=config.STATIC_DIR, html=True))
