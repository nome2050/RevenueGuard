"""Score the agent against an answer key it never sees.

    python evals/run_eval.py                     the 5 demo invoices, cheap enough for a real model
    python evals/run_eval.py --full --seeds 5    100 invoices, and five freshly generated datasets
"""
import argparse
import json
import os
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "backend"), str(ROOT / "scripts")]
os.environ["RG_DATA_DIR"] = tempfile.mkdtemp()  # never touches the app's own data

from app import config, db, files, graph  # noqa: E402
from make_sample_data import build  # noqa: E402


def score(folder: Path, key: dict) -> dict:
    config.SAMPLE_DIR = folder
    problems = files.load_sample()
    start = time.time()
    events = list(graph.run("Are we losing money anywhere in our supplier payments?"))
    got = {(f["check"], f["invoice_no"]): f for f in (json.loads(r["body"]) for r in db.rows("SELECT body FROM findings"))}
    want = {(c["check"], c["invoice_no"]): c for c in key["cases"]}
    wrong = [f"{k}: expected {want.get(k, {}).get('verdict')} {want.get(k, {}).get('amount')}, got {got.get(k, {}).get('verdict')} {got.get(k, {}).get('amount')}"
             for k in sorted(want.keys() | got.keys())
             if k not in want or k not in got or want[k]["verdict"] != got[k]["verdict"]
             or (want[k]["verdict"] == "confirmed" and abs(want[k]["amount"] - got[k]["amount"]) > 0.01)]
    yes = lambda d: {k for k, v in d.items() if v["verdict"] == "confirmed"}
    hit = len(yes(got) & yes(want))
    return {"seed": key["seed"], "precision": hit / max(1, len(yes(got))), "recall": hit / max(1, len(yes(want))),
            "cases_right": f"{len(want) - len(wrong)}/{len(want)}", "found": round(sum(got[k]["amount"] for k in yes(got)), 2),
            "planted": key["total"], "tool_calls": sum(e["kind"] == "tool" for e in events),
            "seconds": round(time.time() - start, 1), "wrong": wrong + problems}


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--full", action="store_true")
    ap.add_argument("--seeds", type=int, default=0)
    a = ap.parse_args()
    print("Mode:", config.MODEL or "offline")
    folder, key = ROOT / ("sample_data" if a.full else "sample_demo"), json.loads((ROOT / "evals" / "answer_key.json").read_text(encoding="utf-8"))
    key["cases"] = [c for c in key["cases"] if (folder / "invoices" / f"{c['invoice_no']}.pdf").exists()]
    key["total"] = sum(c["amount"] for c in key["cases"] if c["verdict"] == "confirmed")
    runs = [score(folder, key)]
    for seed in range(1, a.seeds + 1):
        tmp = Path(tempfile.mkdtemp())
        runs.append(score(tmp / "data", build(tmp / "data", tmp / "key.json", seed)))
    for r in runs:
        print(f"seed {r['seed']}: precision {r['precision']:.0%}, recall {r['recall']:.0%}, cases {r['cases_right']}, "
              f"found {r['found']:,.2f} of {r['planted']:,.2f}, {r['tool_calls']} tool calls, {r['seconds']}s")
        for w in r["wrong"]:
            print("   ", w)
    sys.exit(any(r["wrong"] for r in runs))
