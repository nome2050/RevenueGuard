# RevenueGuard

**An AI agent that finds money a company has overpaid its suppliers, proves each case, and helps claim it back.**

![Python](https://img.shields.io/badge/Python-3.11+-3776AB?logo=python&logoColor=white)
![LangGraph](https://img.shields.io/badge/LangGraph-agents-1C3C3C)
![FastAPI](https://img.shields.io/badge/FastAPI-backend-009688?logo=fastapi&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)

![A case in RevenueGuard: the wrong invoice line is marked, next to the calculation and the contract clause](docs/images/decide.png)

Companies agree good prices, then pay invoices that ignore them. Nobody has time to compare every invoice with its contract. RevenueGuard does, and shows its proof.

> **The AI investigates, code does the maths, a person decides.**

## Walkthrough

The screenshots use the sample data that comes with the app, in offline mode.

### 1. Add your files

Drop in invoices, contracts, payment lists and emails: PDF, Word, Excel, CSV, scans or photos. The AI reads any layout, and code checks what it read against the page.

![The Invoices screen with the upload area and five invoices](docs/images/invoices.png)

### 2. Run a check

Press **Check payments**. Agents read the contracts, investigate each supplier, and sort every case into *Overpaid*, *Not sure* or *Correct*.

![The Review errors screen: $16,950 at stake across four suppliers](docs/images/review.png)

### 3. Decide

Open a case to see the marked invoice line, the calculation and the contract clause side by side (the picture at the top). Choose **Claim** or **Don't claim**.

### 4. Claim it back

RevenueGuard drafts the email in the contract's language, here Arabic. You edit it, send it, and follow the claim until the money is back.

![The Claims screen with a drafted Arabic email](docs/images/claim.png)

## Quick start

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

Open http://127.0.0.1:8000, choose **Use sample data**, then **Start check**. No API key is needed: without one, fixed rules replace the AI.

**To turn on the AI,** copy `.env.example` to `.env`, set a model and its key, and restart:

```
RG_MODEL=google_genai:gemini-3.8-flash
RG_VISION_MODEL=google_genai:gemini-3.8-flash
GOOGLE_API_KEY=your-key
```

Groq works too (see `.env.example`). With the AI on, document text and scans are sent to that provider.

## What it checks

| Check | Example |
|---|---|
| Duplicate payments | An invoice paid twice |
| Prices above contract | Charged 49.50 when the contract says 45.00 |
| Charges not allowed | A fee that is not in the contract, or is above its cap |
| Discounts missed | A volume discount that was not applied |
| Sums and tax | Lines that do not add up, or tax above the agreed rate |
| Other contract rules (AI) | Caps, credits, penalties, minimums, tiers |

## How it works

```mermaid
flowchart LR
  P[Plan] --> C[Read contracts] --> S[Scan with SQL]
  S --> I[Investigate:<br/>one agent per supplier]
  S --> A[Audit:<br/>other contract rules]
  I --> V[Verify in code]
  A --> V
  V -- weak answers, once --> I
  V --> K[Supervisor and critic]
  K -- doubts, once --> I
  K --> H[Person decides] --> L[Claim email]
```

- **Investigators** choose their own next step: read an invoice, look up payments, search contracts and emails. Their tools can only read.
- **Code recalculates every amount** and looks up every quote. The AI never sets an amount, and cannot clear a case without an exact quote.
- **The critic** can only send a finding to a person. It can never confirm one.
- **Doubt goes to a person.** An invoice that cannot be read with certainty is marked *Check the reading*.

The **AIOps** screen shows this live, and replays your last check:

![The AIOps screen: a map of the agents](docs/images/aiops.png)

## Results

All data is synthetic with planted errors, so accuracy is measured against an answer key the app never reads.

| Test | Right |
|---|---|
| Offline rules, 100 invoices | 33 of 33 cases |
| Real AI (gpt-oss-120b), 102 invoices, earlier version | 33 of 35 cases |
| Real AI (Gemini), reading 18 invoices in many languages and layouts | 18 of 18, 3 of them marked for a person to check |

The offline rules were written for this kind of data, so their score shows that the calculations work, not how the app would do on real documents.

## Project structure

```
backend/app/      The app. Start with graph.py: the whole agent, top to bottom
backend/tests/    Tests
evals/            Accuracy check and its answer key
frontend/         React screens
sample_demo/      5 invoices, loaded by "Use sample data"
sample_data/      100 invoices, for the tests and the accuracy check
sample_extra/     Files to try uploading, including a crooked scan
docs/             Server and email setup, screenshots
```

```bash
python -m pytest backend/tests                 # never calls a real model
python evals/run_eval.py                       # 5 invoices, uses the model in .env
cd frontend && npm ci && npm run build         # after changing the screens
```

To run it on a server, add a password or send email, see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Known limits

- One invoice per file. From a file with several, only the first is read, and the app says so.
- A wrong reading cannot be corrected by hand yet: upload a clearer copy.
- Without a contract, only sums, tax and duplicates can be checked.
- Currencies are never converted. An invoice and contract in different currencies go to a person.
- Payment and order lists need clear columns, dates like 2026-12-31 and amounts like 1,234.50.
- One admin password, no separate users. The email password is stored in the app's database file.
