"""SQLite storage: one small file, no server to install."""
import json
import sqlite3
from contextlib import contextmanager

from . import config

SCHEMA = """
CREATE TABLE IF NOT EXISTS files(name TEXT PRIMARY KEY, kind TEXT, supplier TEXT, ref TEXT, lang TEXT, text TEXT, scan INTEGER, rows TEXT);
CREATE VIRTUAL TABLE IF NOT EXISTS passages USING fts5(document, text);
CREATE TABLE IF NOT EXISTS contract_terms(id INTEGER PRIMARY KEY, document TEXT, supplier TEXT, type TEXT, code TEXT, name TEXT,
  amount REAL, percent REAL, days INTEGER, min_quantity REAL, effective_from TEXT, quote TEXT);
CREATE TABLE IF NOT EXISTS contract_rules(id INTEGER PRIMARY KEY, document TEXT, supplier TEXT, kind TEXT, description TEXT, applies_to TEXT,
  numbers TEXT, quote TEXT, effective_from TEXT);
CREATE TABLE IF NOT EXISTS readings(document TEXT PRIMARY KEY, reader TEXT);
CREATE TABLE IF NOT EXISTS invoices(invoice_no TEXT PRIMARY KEY, supplier TEXT, invoice_date TEXT, po_number TEXT, note TEXT,
  tax REAL, tax_rate REAL, total REAL, currency TEXT, document TEXT);
CREATE TABLE IF NOT EXISTS invoice_details(invoice_no TEXT PRIMARY KEY, body TEXT);
CREATE TABLE IF NOT EXISTS invoice_lines(invoice_no TEXT, line_no INTEGER, code TEXT, description TEXT, quantity REAL, unit_price REAL, amount REAL);
CREATE TABLE IF NOT EXISTS purchase_orders(po_number TEXT PRIMARY KEY, supplier TEXT, order_date TEXT, description TEXT, approved_by TEXT);
CREATE TABLE IF NOT EXISTS payments(id TEXT PRIMARY KEY, payment_id TEXT, supplier TEXT, invoice_no TEXT, payment_date TEXT, amount REAL, type TEXT, memo TEXT);
CREATE TABLE IF NOT EXISTS findings(id TEXT PRIMARY KEY, body TEXT);
CREATE TABLE IF NOT EXISTS decisions(finding_id TEXT PRIMARY KEY, decision TEXT, amount REAL);
CREATE TABLE IF NOT EXISTS runs(id INTEGER PRIMARY KEY, at TEXT DEFAULT CURRENT_TIMESTAMP, body TEXT, trace TEXT);
CREATE TABLE IF NOT EXISTS claims(finding_id TEXT PRIMARY KEY, supplier TEXT, invoice_no TEXT, amount REAL, status TEXT, note TEXT, received REAL,
  sent_at TEXT, updated_at TEXT, message_id TEXT);
CREATE TABLE IF NOT EXISTS claim_replies(message_id TEXT PRIMARY KEY, finding_ids TEXT, received_at TEXT, sender TEXT, subject TEXT, excerpt TEXT,
  suggested_status TEXT, summary TEXT, amount REAL, draft TEXT, replied_at TEXT);
-- Kept by "Remove everything": how to send email, and where to
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS contacts(supplier TEXT PRIMARY KEY, email TEXT);
CREATE TABLE IF NOT EXISTS ai_usage(id INTEGER PRIMARY KEY, at TEXT DEFAULT CURRENT_TIMESTAMP, part TEXT, input_tokens INTEGER, output_tokens INTEGER);
CREATE TABLE IF NOT EXISTS audit_log(id INTEGER PRIMARY KEY, at TEXT DEFAULT CURRENT_TIMESTAMP, actor TEXT, action TEXT, detail TEXT);
"""
BUSINESS_TABLES = ("contract_terms", "invoices", "invoice_lines", "purchase_orders", "payments")


def path():
    return config.DATA_DIR / "app.db"


@contextmanager
def connect():
    config.DATA_DIR.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(path(), timeout=20)
    con.row_factory = sqlite3.Row
    try:
        with con:  # saves everything at the end, or nothing if something fails
            yield con
    finally:
        con.close()


def init():
    with connect() as con:
        con.executescript(SCHEMA)


def reset():
    with connect() as con:
        for table in ("files", "passages", "readings", *BUSINESS_TABLES, "invoice_details", "contract_rules", "findings", "decisions", "claims", "claim_replies", "runs", "audit_log"):
            con.execute(f"DROP TABLE IF EXISTS {table}")
    init()


def rows(sql: str, params=()) -> list[dict]:
    with connect() as con:
        return [dict(r) for r in con.execute(sql, params)]


def one(sql: str, params=()) -> dict | None:
    return next(iter(rows(sql, params)), None)


def log(actor: str, action: str, detail) -> None:
    with connect() as con:
        con.execute("INSERT INTO audit_log(actor, action, detail) VALUES(?,?,?)", (actor, action, json.dumps(detail, ensure_ascii=False)))


def read_only_query(sql: str, limit: int = 40) -> list[dict]:
    """Run SQL written by the AI. SQLite itself refuses anything except reading the business tables."""
    def guard(action, table, *_):
        ok = action in (sqlite3.SQLITE_SELECT, sqlite3.SQLITE_FUNCTION) or (action == sqlite3.SQLITE_READ and (not table or table in BUSINESS_TABLES))
        return sqlite3.SQLITE_OK if ok else sqlite3.SQLITE_DENY

    con = sqlite3.connect(f"file:{path().as_posix()}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    con.set_authorizer(guard)
    con.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, 1_000_000)  # one value may not fill the memory
    ticks = iter(range(200))
    con.set_progress_handler(lambda: next(ticks, None) is None, 100_000)  # stops runaway queries
    try:
        return [dict(r) for r in con.execute(sql).fetchmany(limit)]
    finally:
        con.close()
