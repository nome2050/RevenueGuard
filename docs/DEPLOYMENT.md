# Running RevenueGuard on a server

[← Back to the README](../README.md)

## Start it

```bash
python run.py --host 192.0.2.10 --port 8000      # the server's own IP address
```

The app answers only requests addressed to that host, or to localhost.

**Login (optional).** Without a password the app opens directly. To add one, use the one-time setup link the server prints in its log at start:

```
RevenueGuard is open with no password. To add one (optional), use http://192.0.2.10:8000/#/setup?token=...
```

Only that link can set the first password, so nobody else on the network can claim the app first. A password is optional: until one is set the app opens directly, with no sign-in page, for anyone who can reach the server. After that:

- Every `/api` address needs a sign-in, except signing in itself. The screens (static files) stay public.
- The password is stored as a salted scrypt hash. A sign-in lasts 12 hours, in an HttpOnly, SameSite=Strict cookie.
- After 5 wrong passwords in a minute from one address, sign-in waits a minute.
- Change the password, or sign out, in **Settings → Sign-in**. Changing it signs everyone else out. Sessions are kept in memory, so a restart signs everyone out too.
- Forgot the password? Stop the server, delete it with `sqlite3 backend/.data/app.db "DELETE FROM settings WHERE key='admin'"`, and start again for a new setup link.

There is no HTTPS in the app. On a network you do not trust, put it behind a reverse proxy with TLS (the cookie is marked Secure when the request is HTTPS). Behind a proxy, every request comes from the proxy's address, so the sign-in limit counts them together.

**Limits.**

- **AI budget per check** (**Settings → AI & data**, default 400, 0 = no limit): the most model calls one check may make. When it is used up, no new AI work starts: the cases left go to a person with the reason "the AI budget for this check was used up", the check still finishes and saves, and the trace says so.
- **The queue of checks**: one check runs at a time and up to 10 wait behind it. The progress bar, **Stop** and **Remove** are at the top of every page. A check goes on when you leave the page. A stopped check saves nothing, and ends once the AI answer already on its way arrives. Waiting checks are lost if the server restarts.
- **Automatic sending limit** (above): large claims are never emailed without a click.
- Uploads: 60 MB at a time.

### As a systemd user service

`scripts/revenueguard.service` is a template. Edit the path and the address in it, then:

```bash
mkdir -p ~/.config/systemd/user
cp scripts/revenueguard.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now revenueguard
journalctl --user -u revenueguard -f     # the setup link appears here on the first start
loginctl enable-linger $USER             # keep it running after you log out
```

## Email

Claims go out by SMTP. In **Settings → Email delivery** fill in your mail server (for example smtp.office365.com or smtp.gmail.com, port 587, STARTTLS and an app password), the sender, and send a test email. Then choose:

- **When I press Send** (the default): you see each email, change it if you like, and press Send.
- **Automatically when I claim a case**: the drafted email goes out as soon as you press Claim. Set **Send automatically only up to** to keep larger claims as drafts for you to send; 0 means no limit.

Supplier addresses are set in **Settings → Supplier contacts**, with suggestions from each supplier's own files.
