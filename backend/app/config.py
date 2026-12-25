"""Settings. Everything you can change lives in .env (see .env.example)."""
import os
from pathlib import Path

from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parents[2]
load_dotenv(ROOT / ".env")

SAMPLE_DIR = ROOT / "sample_demo"  # 5 invoices. sample_data holds 100, for the tests and the evaluation
STATIC_DIR = ROOT / "backend" / "static"
DATA_DIR = Path(os.getenv("RG_DATA_DIR") or ROOT / "backend" / ".data")

MODEL = os.getenv("RG_MODEL", "").strip()  # "provider:model". Empty means offline rules, no AI
VISION_MODEL = os.getenv("RG_VISION_MODEL", "").strip()  # reads scans. Empty means scans are reported as unreadable
MAX_PARALLEL = int(os.getenv("RG_PARALLEL") or 4)  # suppliers investigated at the same time
HOST = os.getenv("RG_HOST", "127.0.0.1")  # set by run.py --host; requests must be addressed to it, or to localhost
