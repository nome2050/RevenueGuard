"""The queue of checks. One runs at a time, in a background thread, so it goes on when the page is closed.
Each waiting check can be removed and the running one stopped. A stopped check saves nothing."""
import itertools
import logging
import threading
import time

from . import db, graph, llm

log = logging.getLogger(__name__)
busy = threading.Lock()  # held while files are loaded or a check runs, so they never overlap
MOST_WAITING = 10
# shortcut: kept in memory, so checks still waiting are lost if the server restarts. Use a table if that starts to matter
waiting: list[dict] = []
current: dict | None = None
last: dict | None = None  # the check that ended most recently
_ids = itertools.count(1)
_lock = threading.Lock()  # guards the names above
_worker: threading.Thread | None = None


class Full(Exception):
    pass


def add(question: str, flow: str, by: str = "") -> None:
    """Put a check in the queue. by names the automatic job that asked for it, empty for a person."""
    global _worker
    with _lock:
        same = [j for j in [*waiting, current] if j and (j["question"], j["flow"]) == (question, flow)]
        if any(j["state"] != "stopping" for j in same):
            return  # the same check is already waiting or running (a double click): a second one would only cost AI calls
        if len(waiting) >= MOST_WAITING:
            raise Full(f"{MOST_WAITING} checks are already waiting. Remove one first.")
        waiting.append({"id": next(_ids), "question": question, "flow": flow, "by": by, "state": "waiting"})
        if _worker is None:
            _worker = threading.Thread(target=work, name="checks", daemon=True)
            _worker.start()


def stop(id: int) -> bool:
    """Remove a waiting check, or ask the running one to stop. False if it is no longer there."""
    with _lock:
        if current and current["id"] == id:
            current["state"] = "stopping"
            llm.STOP.set()
            return True
        found = next((j for j in waiting if j["id"] == id), None)
        if found:
            waiting.remove(found)
        return bool(found)


def active() -> bool:
    return bool(current or waiting)


def view() -> dict:
    """The queue for the screen: the running check with its events so far, the waiting ones, and how the last one ended."""
    with _lock:
        now = current and {k: v for k, v in current.items() if k != "started"} | {
            "events": list(current["events"]), "seconds": round(time.monotonic() - current["started"])}
        return {"current": now, "waiting": list(waiting), "last": last and {k: last[k] for k in ("id", "state", "error")}}


def work() -> None:
    """Runs the checks in order, until none is left."""
    global current, last, _worker
    while True:
        with _lock:
            if not waiting:
                _worker = None
                return
        with busy:  # waits until files being loaded are saved
            with _lock:
                if not waiting:  # it was removed meanwhile
                    continue
                llm.STOP.clear()
                current = waiting.pop(0) | {"state": "running", "events": [], "error": "", "started": time.monotonic()}
            try:
                state, error = run(current)
            except Exception as e:  # even the history could not be written: the queue must go on
                log.exception("the check failed")
                state, error = "failed", f"{type(e).__name__}: {str(e)[:300]}"
        with _lock:  # after busy is free, so whoever sees the check end can load files at once
            last, current = current | {"state": state, "error": error}, None


def run(job: dict) -> tuple[str, str]:
    """Do one check. Returns how it ended, and the reason if it failed."""
    actor, name = ("scheduler", job["by"]) if job["by"] else ("reviewer", "check")
    try:
        for e in graph.run(job["question"], job["flow"]):
            if job["state"] != "stopping" or e["kind"] == "done":  # what the agents still say while they stop means nothing
                job["events"].append(e)
        return "done", ""
    except llm.Stopped:
        db.log(actor, f"{name} stopped", {"question": job["question"]})
        return "stopped", ""
    except Exception as e:
        log.exception("%s failed", name)
        reason = llm.unavailable(e) or f"{type(e).__name__}: {str(e)[:300]}."
        db.log(actor, f"{name} failed", {"error": reason})
        return "failed", f"{reason} Nothing was changed: your last results are still here."
