# RevenueGuard

**An AI agent that finds money a company has overpaid its suppliers, proves each case, and helps claim it back.**

Companies agree good prices, then pay invoices that ignore them. Nobody has time to compare every invoice with its contract. RevenueGuard does: it reads the contracts, checks every invoice and payment, looks into whatever seems wrong, and shows the proof. A person makes every decision.

Built with LangGraph, LangChain, FastAPI, SQLite and React.

## What you see

The app walks you through four steps, shown in a bar at the top: **Files → Check → Decide → Claim**. It opens where you left off.

| Screen | What it is for |
|---|---|
| **Invoices** | A file manager for every file: invoices (the ones that need a person easy to find), contracts, payment lists, orders and emails. Drop files anywhere to add them. Any file opens with the errors marked on it |
| **Invoice report** | One invoice laid out like a validation report: who and what, the billing figures, every check with its result, every line |
| **Review errors** | A dashboard of the results (how much, where, how sure), then every case in one queue |
| **Decide** | One case at a time, side by side: the document with the mistake marked, and the proof, the contract clause (Translate shows it in English or Arabic) and the calculation, then Claim or Don't claim |
| **Claims** | The email to each supplier, editable (Write with AI rewrites it as a person would; code checks every invoice and amount), and every claim's status: draft, awaiting reply, response received, disputed, agreed, paid back, closed. Claims with no reply after 30 days are marked overdue |
| **Check payments** | Starts a check and shows each step the agents take, live |
| **AIOps** | The system as a map, with every AI agent by name, its area and its job: how it runs on any data, or your last check replayed. AI tokens used, by agent, and the figures of the last runs |
| **History** | Every action and decision, logged |
| **Settings** | A console: appearance (light, dark or match the computer, three accent colours), email delivery (SMTP, sending mode and limit), supplier contacts, AI and data (models, AI budget, sample data, remove everything), sign-in (password) |

Ctrl K searches screens, cases and files.

The AI runs only on a click: Upload, Check, Translate, Write with AI and Check replies (or on the schedule you switch on in Settings). An answer already given is cached, so the same file or quote never costs twice.

## What it checks

| Check | Example |
|---|---|
| Duplicate payments | An invoice paid twice, or billed again under another number |
| Prices above contract | Charged 49.50 when the contract says 45.00 |
| Charges not allowed | A fee that is not in the contract, or is above its cap |
| Discounts missed | A volume or early payment discount that was not applied |
| Invoice does not add up | Quantity × price differs from the line, or lines + tax differ from the total |
| Wrong tax | Tax above the rate in the contract, or else the rate printed on the invoice |
| Contract rules (AI) | Any other term a contract sets: rates, caps, credits, penalties, minimums, tiers |

Two kinds of check:

| Flow | What it checks | Uses the AI |
|---|---|---|
| **Invoice and contract** | Everything above. Agents investigate what seems wrong | Yes |
| **Invoice only** | Each invoice against itself: every line, the total, and the tax rate printed on it | No, it is plain arithmetic |

## How it works

```mermaid
flowchart LR
  Q[Question] --> P[Plan]
  P --> C[Read contracts]
  P -- invoice only --> S
  C --> S[Scan with SQL]
  S --> I[Investigate: one agent per supplier]
  S --> A[Audit: one agent per supplier with contract rules]
  I --> V[Verify in code]
  A --> V
  V -- weak answers, once --> I
  V --> K[Supervisor and critic]
  K -- doubts, once --> I
  K --> R[Report]
  R --> H[Person decides]
  H --> L[Claim email]
```

| Step | Who does it | What happens |
|---|---|---|
| Plan | Planning agent (AI) | Turns the question into checks and suppliers |
| Read contracts | Contract agent (AI), checked by code | Prices, fees and discounts, plus any other rule. A term is kept only if its exact words and numbers are in the document |
| Scan | Code | Flags everything that looks wrong. It flags too much on purpose |
| Investigate | Investigators (AI with tools) | One investigator per supplier chooses its own next step (read an invoice, the payments, a purchase order, search the contracts and emails) until it can judge every case |
| Audit | Auditors (AI with code tools) | One auditor per supplier tests every contract rule with a safe calculator. A finding counts only if code can prove it from numbers on the invoice and in the rule |
| Verify | Code | Recalculates every amount, looks up every quote, and sends weak answers back once |
| Supervisor and critic | AI | The supervisor picks the findings that need a second opinion; the critic looks for concrete reasons to doubt them. It can only send a finding to a person, never confirm one or change an amount |
| Decide | Person | Nothing is claimed without approval, and every decision is logged |

**The main idea: the AI investigates, code does the maths, a person decides.** The AI never sets an amount. It cannot clear a case without an exact quote, and a doubtful case goes to a person. Its tools can only read.

**Reading documents with the AI.** Contracts in English or Arabic, invoices, emails, purchase orders, payments and credit notes, as PDF, Word, Excel, CSV, text, scans or photos. The common invoice layout is read by code. Other layouts, scans and backwards Arabic PDFs are read by the AI. Code checks that the sums work and that every number, name and date is really printed on the page, in any common number or date style. What cannot be proven is kept but marked **Check the reading**: errors on it stay "Not sure" until a person compares it with the document.

## Setup

You need Python 3.11 or newer. The screens are already built, so you do not need Node.

```bash
git clone https://github.com/nome2050/RevenueGuard.git
cd RevenueGuard
python -m venv .venv
.venv\Scripts\activate            # Windows
source .venv/bin/activate         # macOS or Linux
pip install -r requirements.txt
python run.py
```

Open http://127.0.0.1:8000, choose **Use sample data**, then **Start check**.

This works without an API key, in **offline mode**: fixed rules replace the AI, and there are no contract rules or audit agents. It is a backup and a baseline, not the agent.

### Turn on the AI

Copy `.env.example` to `.env`, fill in one provider, and restart. Groq:

```
RG_MODEL=groq:openai/gpt-oss-120b
RG_VISION_MODEL=groq:qwen/qwen3.8-27b
GROQ_API_KEY=your-key
```

or Gemini:

```
RG_MODEL=google_genai:gemini-3.8-flash
RG_VISION_MODEL=google_genai:gemini-3.8-flash
GOOGLE_API_KEY=your-key
```

| Setting | Meaning |
|---|---|
| `RG_MODEL` | The model that plans, reads contracts, investigates, audits and criticises. Must support tool calling. Empty means offline mode |
| `RG_VISION_MODEL` | Reads scanned pages and photos. Empty means scans are reported as unreadable |
| `RG_PARALLEL` | Suppliers investigated at the same time. Use 1 or 2 on a free plan |
| `RG_DATA_DIR` | Where the database and the uploaded files are kept. Default `backend/.data` |

With the AI on, contract text, scans and the records being investigated are sent to that provider.

### Email

Claims go out by SMTP. In **Settings → Email delivery** fill in your mail server (for example smtp.office365.com or smtp.gmail.com, port 587, STARTTLS and an app password), the sender, and send a test email. Then choose:

- **When I press Send** (the default): you see each email, change it if you like, and press Send.
- **Automatically when I claim a case**: the drafted email goes out as soon as you press Claim. Set **Send automatically only up to** to keep larger claims as drafts for you to send; 0 means no limit.

Supplier addresses are set in **Settings → Supplier contacts**, with suggestions from each supplier's own files.

## Running on a server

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

The unit:

```ini
[Unit]
Description=RevenueGuard: finds supplier overpayments
After=network-online.target

[Service]
WorkingDirectory=/home/YOU/RevenueGuard
ExecStart=/home/YOU/RevenueGuard/.venv/bin/python run.py --host 192.0.2.10 --port 8000
Environment=PYTHONUNBUFFERED=1
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
```

## Results

All data is synthetic, and the errors were planted, so accuracy can be measured against an answer key the app never reads.

| Test | Cases right |
|---|---|
| Real AI (gpt-oss-120b), 5 invoices | 5 of 5, in 92 seconds |
| Real AI (gpt-oss-120b), 102 invoices | 33 of 35 |
| Offline rules, 100 invoices | 33 of 33 |

The two AI runs were made on 2026-12-23, before the audit agents, the critic and the backend clean-up, and have not been repeated on the current version. The offline rules were written for this kind of data, so their score shows that the calculations work, not how the app would do on real documents.

## Your own files

- **Payments:** Excel or CSV with the columns Supplier, Invoice no, Payment date and Amount. A payment receipt or credit note as PDF needs the AI.
- **Purchase orders:** Excel or CSV with the columns PO number, Supplier and Description.
- **Dates and amounts** in these lists: 2026-12-31 and 1,234.50. Anything unclear is refused with a reason, never guessed.
- **Invoices:** the common column layout is read by code. Other layouts need the AI.
- **Contracts:** offline mode only understands contracts worded like the samples. Others need the AI.

If a file cannot be used, the app shows why. To try uploads, add the files in `sample_extra/`: a crooked scan (needs the AI), an Excel invoice, their payments, and an invoice with wrong sums.

## Project structure

```
backend/app/
  graph.py        Start here: the whole LangGraph agent, top to bottom
  tools.py        The read-only tools the agents use
  audit.py        The audit agents' calculator and the proof of a finding
  checks.py       The six checks and all the money maths
  contracts.py    Contract terms and rules, kept only with their exact wording
  offline.py      The rules used when there is no AI
  files.py        Reading and saving uploads
  printed.py      Numbers, dates and currencies as the world prints them
  scans.py        Scanned pages
  viewer.py       Files with the errors marked
  letters.py      Letters to suppliers
  claims.py       Claim emails, statuses and their settings
  jobs.py         The queue of checks
  automation.py   Scheduled checks and reply reading
  auth.py         Login, sessions and the setup link
  main.py         Web API
  db.py  llm.py  config.py
backend/tests/    Tests
evals/            Accuracy check and its answer key
frontend/         React screens
sample_demo/      5 invoices, loaded by the app
sample_data/      100 invoices, for the tests and the accuracy check
scripts/          Creates the sample data; the systemd unit template
```

## Development

```bash
python -m pytest backend/tests                 # never calls a real model
python evals/run_eval.py                       # 5 invoices, uses the model in .env
RG_MODEL= python evals/run_eval.py --full      # 100 invoices, offline (macOS, Linux or Git Bash)
node --test frontend/tests/story.test.ts       # the screens' logic
cd frontend && npm ci && npm run build         # after changing the screens
```

## Known limits

- Amounts are kept per currency and never converted. An invoice and a contract in different currencies are left to a person.
- One tax rate per invoice. A tax printed in several parts (CGST and SGST) is read, but its rate is not checked.
- One invoice per file: from a file with several, only the first is read, and the app says so.
- A wrong reading cannot be corrected by hand yet: upload a clearer copy.
- Items are matched by code, or by exactly the same name.
- When two suppliers use the same invoice number, the second is kept under its number and its supplier's name.
- A scan that does not add up is left for a person: a misread digit and a supplier's mistake look the same. Scans may have 20 pages at most.
- Of an Excel payment or order list, only the first sheet is read.
- Volume discounts are checked per order line, not across a month or year.
- One admin password, no separate users. The SMTP password is stored in the app's database file.
