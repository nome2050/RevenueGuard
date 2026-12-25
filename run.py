"""Start RevenueGuard:  python run.py   then open http://127.0.0.1:8000"""
import argparse
import os
import sys
from pathlib import Path

import uvicorn

BACKEND = str(Path(__file__).resolve().parent / "backend")
sys.path.insert(0, BACKEND)

if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8000)
    ap.add_argument("--reload", action="store_true", help="restart when backend code changes")
    ap.add_argument("--host", default="127.0.0.1", help="address to listen on, e.g. the server's IP. Set the password with the setup link printed at start")
    a = ap.parse_args()
    os.environ["RG_HOST"] = a.host  # the app accepts requests addressed to it
    os.environ["RG_PORT"] = str(a.port)  # for the setup link
    uvicorn.run("app.main:app", host=a.host, port=a.port, reload=a.reload, app_dir=BACKEND,
                reload_dirs=[BACKEND] if a.reload else None)
