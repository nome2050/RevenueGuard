"""Login: one admin password, so the app can run on a server other people can reach.

A password is optional: until one is set the app is open to anyone who can reach the server, with no sign-in page.
The first password can only be set with the one-time link printed in the server's log, so nobody else on the network can claim the app first."""
import hashlib
import hmac
import json
import os
import secrets
import time
from collections import defaultdict, deque
from threading import Lock

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, Field

from . import config, db

COOKIE = "rg_session"
TTL = 12 * 3600
OPEN = {"/api/auth/login", "/api/auth/logout", "/api/auth/setup", "/api/auth/whoami"}  # reachable without a session
TRIES, WINDOW = 5, 60  # failed logins per address per minute
SETUP_TOKEN = secrets.token_urlsafe(24)  # new on every start; only valid while no password is set
# shortcut: sessions and failed logins live in memory, so a restart signs everyone out and one process is assumed; use a table for several workers
SESSIONS: dict[str, float] = {}  # token -> when it ends
FAILED: dict[str, deque] = defaultdict(deque)
LOCK = Lock()


def _hash(password: str, salt: bytes) -> str:
    return hashlib.scrypt(password.encode(), salt=salt, n=2 ** 14, r=8, p=1).hex()


def _saved() -> dict | None:
    row = db.one("SELECT value FROM settings WHERE key='admin'")
    return json.loads(row["value"]) if row else None


def password_set() -> bool:
    return _saved() is not None


def set_password(password: str) -> None:
    salt = secrets.token_bytes(16)
    with db.connect() as con:
        con.execute("INSERT OR REPLACE INTO settings VALUES('admin', ?)", (json.dumps({"salt": salt.hex(), "hash": _hash(password, salt)}),))


def _right(password: str) -> bool:
    s = _saved()
    return bool(s) and hmac.compare_digest(_hash(password, bytes.fromhex(s["salt"])), s["hash"])


def check(request: Request, password: str) -> None:
    """Raises unless the password is right. Too many wrong ones from one address and it waits a minute."""
    # shortcut: behind a reverse proxy every request has the proxy's address; read X-Forwarded-For from a trusted proxy then
    ip, now = request.client.host if request.client else "?", time.time()
    with LOCK:
        tries = FAILED[ip]
        while tries and tries[0] < now - WINDOW:
            tries.popleft()
        if len(tries) >= TRIES:
            raise HTTPException(429, "Too many wrong passwords. Wait a minute and try again.")
        tries.append(now)  # counted before the slow hash, so guesses sent in parallel cannot all get through
    if not _right(password):
        raise HTTPException(401, "Wrong password.")
    with LOCK:
        if now in tries:
            tries.remove(now)


def signed_in(request: Request) -> bool:
    token = request.cookies.get(COOKIE, "")
    with LOCK:
        ends = SESSIONS.get(token)
        if ends and ends < time.time():
            del SESSIONS[token]
            ends = None
    return bool(ends)


def allowed(request: Request) -> bool:
    """Every /api address needs a session once a password is set, except signing in itself. The screens stay public.
    Without a password the app is open: the owner chose no sign-in."""
    path = request.url.path
    return not path.startswith("/api/") or path in OPEN or not password_set() or signed_in(request)


def _start(request: Request, response: Response) -> dict:
    token = secrets.token_urlsafe(32)
    with LOCK:
        SESSIONS[token] = time.time() + TTL
    response.set_cookie(COOKIE, token, max_age=TTL, httponly=True, samesite="strict", secure=request.url.scheme == "https")
    return whoami(request) | {"signed_in": True}


def announce() -> None:
    """At start, with no password yet: the one link that can set it."""
    if not password_set():
        print(f"\nRevenueGuard is open with no password. To add one (optional), use http://{config.HOST}:{os.getenv('RG_PORT', '8000')}/#/setup?token={SETUP_TOKEN}\n", flush=True)


router = APIRouter(prefix="/api/auth")
Password = Field(min_length=8, max_length=200)


class Login(BaseModel):
    password: str = Field(max_length=200)


class Setup(BaseModel):
    token: str = Field(max_length=200)
    password: str = Password


class Change(BaseModel):
    current: str = Field(max_length=200)
    new: str = Password


@router.get("/whoami")
def whoami(request: Request):
    return {"password_set": password_set(), "signed_in": signed_in(request) or not password_set()}


@router.post("/setup")
def setup(s: Setup, request: Request, response: Response):
    if not hmac.compare_digest(s.token.encode(), SETUP_TOKEN.encode()):
        raise HTTPException(403, "This setup link is not valid. Use the link printed in the server's log when it started.")
    with LOCK:  # two people with the link at once: only the first sets it
        if password_set():
            raise HTTPException(409, "A password is already set. Sign in instead.")
        set_password(s.password)
    db.log("admin", "password set", {})
    return _start(request, response)


@router.post("/login")
def login(l: Login, request: Request, response: Response):
    if not password_set():
        raise HTTPException(409, "No password is set yet. Use the setup link from the server's log.")
    check(request, l.password)
    return _start(request, response)


@router.post("/logout")
def logout(request: Request, response: Response):
    with LOCK:
        SESSIONS.pop(request.cookies.get(COOKIE, ""), None)
    response.delete_cookie(COOKIE, httponly=True, samesite="strict")
    return {"password_set": password_set(), "signed_in": not password_set()}


@router.post("/password")
def change(c: Change, request: Request):
    """Needs a session (not in OPEN) and the current password. Every other session ends."""
    check(request, c.current)
    set_password(c.new)
    keep = request.cookies.get(COOKIE, "")
    with LOCK:
        for token in [t for t in SESSIONS if t != keep]:
            del SESSIONS[token]
    db.log("admin", "password changed", {})
    return {"ok": True}
