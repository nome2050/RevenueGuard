"""Audit of the API, login, email and scheduler: each test is a case that once went wrong."""
import ssl
import threading
import time
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

# Names only, not *, so pytest does not collect and run test_app's tests a second time here.
from .test_app import FakeIMAP, FakeSMTP, auth, claims, client, config, data, imap, reply, signed_out, smtp  # noqa: F401
from app import db, llm  # noqa: E402


def test_without_a_password_a_network_server_opens_the_app_directly(monkeypatch):
    monkeypatch.setattr(config, "HOST", "172.31.137.46")
    assert client.get("/api/status").status_code == 200  # the owner chose no sign-in page
    assert client.get("/api/auth/whoami").json() == {"password_set": False, "signed_in": True}
    assert client.post("/api/auth/setup", json={"token": auth.SETUP_TOKEN, "password": "correct horse"}).status_code == 200
    client.cookies.clear()
    assert client.get("/api/status").status_code == 401  # once a password is set, it is needed


def test_parallel_wrong_passwords_cannot_get_past_the_limit(monkeypatch):
    auth.set_password("correct horse")
    monkeypatch.setattr(auth, "_right", lambda p: time.sleep(.2) or False)  # a slow hash, as scrypt is
    request, codes = SimpleNamespace(client=SimpleNamespace(host="10.0.0.9")), []

    def guess():
        try:
            auth.check(request, "wrong")
        except HTTPException as e:
            codes.append(e.status_code)

    threads = [threading.Thread(target=guess) for _ in range(20)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert codes.count(401) == auth.TRIES and codes.count(429) == 20 - auth.TRIES


def test_a_right_password_does_not_count_as_a_failure():
    auth.set_password("correct horse")
    assert all(client.post("/api/auth/login", json={"password": "correct horse"}).status_code == 200 for _ in range(auth.TRIES + 2))


def test_a_setup_token_with_other_letters_is_refused_not_a_crash():
    assert client.post("/api/auth/setup", json={"token": "é" * 10, "password": "correct horse"}).status_code == 403


def test_another_site_on_the_same_server_cannot_press_our_buttons():
    # Another app on another port of the same host is "same-site" to the browser, and gets the cookie too.
    assert client.post("/api/clear", headers={"Sec-Fetch-Site": "same-site"}).status_code == 403
    assert client.get("/api/status", headers={"Sec-Fetch-Site": "same-site"}).status_code == 200


def test_mail_servers_must_show_a_valid_certificate(smtp, monkeypatch):
    seen = []
    monkeypatch.setattr(FakeSMTP, "starttls", lambda self, **kw: seen.append(kw.get("context")))
    claims.test()
    claims.save_settings({"security": "ssl"})
    monkeypatch.setattr(claims.smtplib, "SMTP_SSL", lambda *a, **kw: seen.append(kw.get("context")) or FakeSMTP(*a[:2]))
    claims.test()
    assert len(seen) == 2 and all(c and c.verify_mode == ssl.CERT_REQUIRED and c.check_hostname for c in seen)


def test_the_inbox_must_show_a_valid_certificate(imap, monkeypatch):
    seen = []
    monkeypatch.setattr(claims.imaplib, "IMAP4_SSL", lambda *a, **kw: seen.append(kw.get("ssl_context")) or FakeIMAP(*a[:2]))
    claims.test_inbox()
    claims.save_imap({"security": "starttls"})
    monkeypatch.setattr(FakeIMAP, "starttls", lambda self, **kw: seen.append(kw.get("ssl_context")))
    claims.test_inbox()
    assert len(seen) == 2 and all(c and c.verify_mode == ssl.CERT_REQUIRED and c.check_hostname for c in seen)


def test_replies_checked_twice_at_once_are_read_once(imap, smtp, monkeypatch):
    """The scheduler and the button at the same moment."""
    imap.append(reply("We are looking into it.", thread=smtp[0]["Message-ID"]))
    slow = FakeIMAP.fetch
    monkeypatch.setattr(FakeIMAP, "fetch", lambda self, n, p: (time.sleep(.3), slow(self, n, p))[1])
    errors = []

    def check():
        try:
            claims.check_replies([])
        except ValueError:
            pass  # the second one is told a check is already running
        except Exception as e:
            errors.append(e)

    threads = [threading.Thread(target=check) for _ in range(2)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert errors == [] and len(claims.replies()) == 1


@pytest.mark.parametrize("path,body", [
    ("/api/settings", {"sender": 5}),  # was a 500, and a number saved as the sender
    ("/api/settings", {"host": ["mail.example"]}),
    ("/api/settings", {"auto_limit": "nan"}),  # NaN passed every limit check, so auto mode sent any amount
    ("/api/settings/imap", {"folder": "INBOX\r\nA1 DELETE Archive"}),  # a second IMAP command
    ("/api/settings/imap", {"username": "ap\r\nA1 LOGOUT"}),
])
def test_mail_settings_are_checked(path, body):
    assert client.put(path, json=body).status_code == 400


def test_a_test_email_goes_to_one_address_only(smtp):
    assert client.post("/api/settings/test", json={"to": "a@x.example, b@y.example"}).status_code == 400
    assert client.post("/api/settings/test", json={"to": "a@x.example"}).status_code == 200 and smtp[-1]["To"] == "a@x.example"


def test_a_reply_whose_subject_hides_a_line_break_can_be_answered(imap, smtp):
    raw = (b"From: billing@gulf.example\r\nTo: ap@alwaha.example\r\nSubject: =?utf-8?q?Hi=0D=0ABcc:_evil@x.example?=\r\n"
           b"Message-ID: <crlf@gulf.example>\r\nIn-Reply-To: " + smtp[0]["Message-ID"].encode() + b"\r\n\r\nWhich payment?\r\n")
    imap.append(raw)
    client.post("/api/claims/check-replies")
    r = client.post("/api/claims/replies/<crlf@gulf.example>/send", json={"body": "This one."})
    assert r.status_code == 200, r.text
    assert "\n" not in smtp[-1]["Subject"] and smtp[-1]["Bcc"] is None


def test_a_reply_the_ai_cannot_read_does_not_block_the_next_one(imap, smtp, monkeypatch):
    imap.extend([reply("???", thread=smtp[0]["Message-ID"], mid="<one@x>"), reply("We agree.", thread=smtp[0]["Message-ID"], mid="<two@x>")])
    monkeypatch.setattr(config, "MODEL", "a-model")

    def structured(schema, system, text):
        if "???" in text:
            raise llm.NoAnswer("no answer")
        return claims.ReplyReading(status="agreed", summary="They agree.", draft="Thank you.")
    monkeypatch.setattr(llm, "structured", structured)
    assert claims.check_replies([])["new"] == 2
    assert {r["message_id"]: r["suggested_status"] for r in claims.replies()} == {"<one@x>": "response", "<two@x>": "agreed"}


def test_work_beside_a_check_is_not_stopped_or_counted_with_it():
    with llm.budget(1):
        llm.spend()
        beside = []
        t = threading.Thread(target=lambda: beside.append(llm.spend()))  # a translation in another request
        t.start()
        t.join()
        assert beside == [None] and llm.BUDGET["used"] == 1
        with pytest.raises(llm.OverBudget):
            llm.spend()


def test_a_query_cannot_fill_the_memory():
    with pytest.raises(Exception):
        db.read_only_query("SELECT length(randomblob(900000000))")
