# RevenueGuard

**An AI agent that finds money a company has overpaid its suppliers, proves each case, and drafts the letter to claim it back.**

Companies agree good prices, then pay invoices that ignore them. Nobody has time to compare every invoice with its contract. RevenueGuard does: it reads the contracts, checks every invoice and payment, looks into whatever seems wrong, and shows the proof. A person makes every decision, and the app never sends anything.

Built with LangGraph, LangChain, FastAPI, SQLite and React.

## What it does

- **Reads your files:** contracts in English or Arabic, invoices, emails, purchase orders and payments, as PDF, Word, Excel, CSV, text or scans.
- **Finds six kinds of error** (see the table below).
- **Investigates before it accuses:** one AI agent per supplier looks for signed amendments, refunds and written approvals that explain the difference.
- **Shows the proof:** the mistake is marked on the invoice, next to the contract clause and the calculation.
- **Drafts the letter** in the language of the contract, after you approve.

| Check | Example |
|---|---|
| Duplicate payments | An invoice paid twice, or billed again under another number |
| Prices above contract | Charged 49.50 when the contract says 45.00 |
| Charges not allowed | A fee that is not in the contract, or is above its cap |
| Discounts missed | A volume or early payment discount that was not applied |
| Invoice does not add up | Quantity × price differs from the line, or lines + tax differ from the total |
| Wrong tax | Tax above the rate in the contract, or else the rate printed on the invoice |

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

Open http://127.0.0.1:8000, choose **Use sample data**, then **Start check**.

This works without an API key, in **offline mode**: fixed rules replace the AI. It is a backup and a baseline, not the agent.

### Turn on the AI

Copy `.env.example` to `.env`, fill in these lines, and restart:

```
RG_MODEL=groq:openai/gpt-oss-120b
RG_VISION_MODEL=groq:qwen/qwen3.8-27b
GROQ_API_KEY=your-key
```

| Setting | Meaning |
|---|---|
| `RG_MODEL` | The model that plans, reads contracts and investigates. Empty means offline mode |
| `RG_VISION_MODEL` | Reads scanned pages. Empty means scans are reported as unreadable |
| `RG_PARALLEL` | Suppliers investigated at the same time. Use 1 on a free plan |

With the AI on, contract text, scans and the records being investigated are sent to that provider.

## Two ways to check

| Flow | What it checks | Uses the AI |
|---|---|---|
| **Invoice and contract** | All six checks. Agents investigate what seems wrong | Yes |
| **Invoice only** | Each invoice against itself: every line, the total, and the tax rate printed on it | No, it is plain arithmetic |

You choose when you upload, or on the Check payments screen. An invoice-only check keeps the results of earlier contract checks.

## How it works

```mermaid
flowchart LR
  Q[Question] --> P[Plan]
  P --> C[Read contracts]
  P -- invoice only --> S
  C --> S[Scan with SQL]
  S --> I[Investigate: one agent per supplier]
  I --> V[Verify in code]
  V -- weak answers, once --> I
  V --> R[Report]
  R --> H[Person approves]
  H --> L[Letter]
```

| Step | Who does it | What happens |
|---|---|---|
| Plan | AI | Turns the question into checks and suppliers |
| Read contracts | AI, checked by code | A term is kept only if its exact words and numbers are in the document |
| Scan | Code | Flags everything that looks wrong. It flags too much on purpose |
| Investigate | AI with tools | Chooses its own next step until it can judge every case |
| Verify | Code | Recalculates every amount, looks up every quote, and sends weak answers back once |
| Decide | Person | Nothing is claimed without approval, and every decision is logged |

**The main idea: the AI investigates, code does the maths, a person decides.** The AI never sets an amount. It cannot clear a case without an exact quote, and a doubtful case goes to a person. Its tools can only read.

## Results

All data is synthetic, and the errors were planted, so accuracy can be measured against an answer key the app never reads.

| Test | Cases right |
|---|---|
| Real AI (gpt-oss-120b), 5 invoices | 5 of 5, in 92 seconds |
| Real AI (gpt-oss-120b), 102 invoices | 33 of 35 |
| Offline rules, 100 invoices | 33 of 33 |

The two AI runs were made on 2026-12-23, before the backend was simplified, and have not been repeated on the current version. The offline rules were written for this kind of data, so their score shows that the calculations work, not how the app would do on real documents.

## Your own files

- **Payments:** Excel or CSV with the columns Supplier, Invoice no, Payment date and Amount.
- **Purchase orders:** Excel or CSV with the columns PO number, Supplier and Description.
- **Dates and amounts** in these lists: 2026-12-31 and 1,234.50. Anything unclear is refused with a reason, never guessed.
- **Invoices:** the common column layout is read by code. Other layouts need the AI, and are accepted only if the sums work and every number is really printed on the invoice.
- **Contracts:** offline mode only understands contracts worded like the samples. Others need the AI.

**Upload and check** at the top adds your files and starts the agent. If a file cannot be used, it shows why and waits for you. To add files without a check, use the Files screen.

To try uploads, add the files in `sample_extra/`: a crooked scan (needs the AI), an Excel invoice, their payments, and an invoice with wrong sums.

## Project structure

```
backend/app/
  graph.py        Start here: the whole LangGraph agent, top to bottom
  tools.py        The five read-only tools the agent can use
  checks.py       The six checks and all the money maths
  contracts.py    Contract terms, kept only with their exact wording
  offline.py      The rules used when there is no AI
  files.py        Reading and saving uploads
  scans.py        Scanned pages
  viewer.py       Files with the errors marked
  letters.py      Letters to suppliers
  main.py         Web API
  db.py  llm.py  config.py
backend/tests/    Tests
evals/            Accuracy check and its answer key
frontend/         React screens
sample_demo/      5 invoices, loaded by the app
sample_data/      100 invoices, for the tests and the accuracy check
scripts/          Creates the sample data
```

## Development

```bash
python -m pytest backend/tests                 # never calls a real model
python evals/run_eval.py                       # 5 invoices, uses the model in .env
RG_MODEL= python evals/run_eval.py --full      # 100 invoices, offline (macOS, Linux or Git Bash)
cd frontend && npm install && npm run build    # after changing the screens
```

## Known limits

- One currency at a time, and one tax rate per invoice. Credit notes are not read.
- Items are matched by code, or by exactly the same name.
- Two suppliers cannot both have an invoice with the same number. The second is left out and reported.
- A scan that does not add up is left for a person: a misread digit and a supplier's mistake look the same. Scans may have 5 pages at most.
- Only the first sheet of an Excel file is read.
- Volume discounts are checked per order line, not across a month or year.
- There is no login. The app is a local demo that listens on your own machine only.
