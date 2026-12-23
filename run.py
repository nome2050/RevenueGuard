"""Start RevenueGuard:  python run.py   then open http://127.0.0.1:8000"""
import argparse
import sys
from pathlib import Path

import uvicorn

BACKEND = str(Path(__file__).resolve().parent / "backend")
sys.path.insert(0, BACKEND)

if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8000)
    ap.add_argument("--reload", action="store_true", help="restart when backend code changes")
    a = ap.parse_args()
    uvicorn.run("app.main:app", host="127.0.0.1", port=a.port, reload=a.reload, app_dir=BACKEND,
                reload_dirs=[BACKEND] if a.reload else None)
