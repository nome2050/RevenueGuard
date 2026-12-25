"""Checks that start on their own: after a clean upload, once a day, and looking for supplier replies.
The server runs tick() every 30 seconds in a background thread; the tests call tick() with fixed times."""
import json
import logging
import os
import re
import threading
import time
from datetime import datetime, timedelta

from . import claims, db, jobs

log = logging.getLogger(__name__)
DEFAULTS = {"check_after_upload": False, "replies_every_minutes": 0, "daily_check_at": ""}
QUESTION = "Are we losing money anywhere in our supplier payments?"  # the same as the screen's default
CLOCK = re.compile(r"([01]\d|2[0-3]):[0-5]\d")
started = False


def settings() -> dict:
    row = db.one("SELECT value FROM settings WHERE key='automation'")
    return DEFAULTS | (json.loads(row["value"]) if row else {})


def save_settings(new: dict) -> dict:
    s = settings() | {k: v for k, v in new.items() if k in DEFAULTS}
    if not isinstance(s["check_after_upload"], bool):
        raise ValueError("check_after_upload must be true or false.")
    m = s["replies_every_minutes"]
    if type(m) is not int or not 0 <= m <= 1440:
        raise ValueError("Look for replies every 0 (off) to 1440 minutes.")
    if s["daily_check_at"] != "" and not (isinstance(s["daily_check_at"], str) and CLOCK.fullmatch(s["daily_check_at"])):
        raise ValueError("The daily check time must look like 07:30, or be empty.")
    with db.connect() as con:
        con.execute("INSERT OR REPLACE INTO settings VALUES('automation', ?)", (json.dumps(s),))
    db.log("reviewer", "automation settings saved", s)
    return s


def uploaded(added: int, problems: list[str]) -> None:
    """Queue a full check. It starts when the upload lets go of the lock."""
    if added > 0 and not problems and settings()["check_after_upload"]:
        queue_check("check after upload")


def last_done() -> dict:
    """When each job last ran. Kept in the database, so a restart does not run the daily check twice."""
    row = db.one("SELECT value FROM settings WHERE key='automation_last'")
    return json.loads(row["value"]) if row else {}


def queue_check(name: str) -> None:
    try:
        jobs.add(QUESTION, "contract", by=name)
    except jobs.Full as e:
        db.log("scheduler", f"{name} skipped", {"error": str(e)})


def replies() -> None:
    from .main import findings
    claims.check_replies(findings())


def tick(now: datetime) -> list[str]:
    """Start every job that is due now. The check goes into the queue; replies are read only while nobody is loading or checking.
    Returns the jobs that started."""
    s, last, ran = settings(), last_done(), []

    def done(job: str, when: str) -> None:
        # Marked done before it runs, so a failing job is not retried (and paid for) every 30 seconds.
        last[job] = when
        with db.connect() as con:
            con.execute("INSERT OR REPLACE INTO settings VALUES('automation_last', ?)", (json.dumps(last),))

    today = now.date().isoformat()
    if s["daily_check_at"] and now.strftime("%H:%M") >= s["daily_check_at"] and last.get("daily") != today and db.one("SELECT 1 FROM invoices LIMIT 1"):
        done("daily", today)
        queue_check("daily check")
        ran.append("daily check")
    minutes = s["replies_every_minutes"]
    if minutes and (not last.get("replies") or now - datetime.fromisoformat(last["replies"]) >= timedelta(minutes=minutes)) and jobs.busy.acquire(blocking=False):
        try:
            done("replies", now.isoformat())
            replies()
            db.log("scheduler", "replies", {"at": now.isoformat(timespec="minutes")})
        except Exception as e:
            log.exception("replies failed")
            db.log("scheduler", "replies failed", {"error": f"{type(e).__name__}: {str(e)[:300]}"})
        finally:
            jobs.busy.release()
        ran.append("replies")
    return ran


def loop() -> None:
    while True:
        time.sleep(30)
        try:
            tick(datetime.now())
        except Exception:
            log.exception("the scheduler tick failed")  # the thread keeps going


def start() -> None:
    """Once per process. RG_SCHEDULER=0 (set by the tests) keeps it off."""
    global started
    if started or os.getenv("RG_SCHEDULER", "1") == "0":
        return
    started = True
    threading.Thread(target=loop, name="scheduler", daemon=True).start()
