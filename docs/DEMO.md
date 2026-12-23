# 15-minute presentation and demo

| Minutes | Part | Say or show |
|---|---|---|
| 0-2 | The problem | Companies agree good prices, then pay invoices that ignore them. Nobody has time to compare every invoice with the contract, so auditors sample. |
| 2-5 | The solution | The flow diagram from the README. One sentence to remember: *the model investigates, code does the maths, a person decides.* |
| 5-10 | Live demo | Steps below |
| 10-12 | Challenges and learnings | Only use ones that happened to you. Real ones so far are listed below |
| 12-15 | The vision | Below |

## Live demo

Run the check with the model **before** the meeting. The result is saved.

1. **Invoices.** Five invoices, five suppliers, one story each. "You overpaid suppliers by $16,050." Select an invoice to open it. Read out "How it works": add files, AI checks them, you decide, claim it back.
2. **Review errors.** Open NJ-1012: the wrong line is marked, 1,000 brackets at 49.50 instead of 45.00. The Contract tab marks the clause in the Arabic contract. Choose *Claim it back*.
3. **The two that are not errors.** FA-1008 looked wrong, but an email approved the fee. HZ-1008 is unclear, so the app leaves it to a person.
4. **AI operations.** The map shows the whole application and replays the last check by itself. Use "Jump to" to show the agent choosing its tools.
5. **Letters.** Show the Arabic letter to Najd. Nothing is sent.
6. **Optional live question** (Check payments): *Did Horizon Facilities Services charge the wrong prices?* Only the results it asks about are replaced.

The 5 demo invoices with the real model on 2026-12-23, before the backend was simplified: 5 of 5 right in 92 seconds. Repeat with the current version.

The larger test: 102 invoices with the real model on 2026-12-23, 33 of 35 cases right, before the newer verifier checks.

Say clearly that the data is synthetic and the errors were planted. That is also why accuracy can be measured.

If the network fails, clear `RG_MODEL` in `.env`, restart, and say that you are showing offline rules.

## Challenges and learnings so far

- Prices such as "45.00" were first read as clause numbers, so contract prices went missing and the result was badly wrong. The hidden answer key showed it on the first run. Lesson: build the evaluation before trusting the demo.
- Emails were first cut into pieces, so the agent saw a subject line without the explanation. Lesson: retrieval decides what an agent can conclude.

- The scripted tests passed, but the first live runs did not. The model excused a double payment as a "double entry" and took the supplier's own email as an approved price. Lesson: every mistake became a check in the verifier.
- The model left out the start date of an amendment, which changed a claim from 4,000 to 1,500. Lesson: anything that decides money is read by code.
- The vision model misread a digit now and then on a clear scan, and its positions on the page were wrong. Lesson: the model reads, arithmetic proves, and code finds the row.
- The free model plan has tight limits. One agent per supplier, and remembering what was already read, cut the number of calls.

## The vision

- **For a customer:** start with one supplier category and past invoices, read only. Compare the result with what the finance team already found. Success is money recovered and hours saved per finding, with an agreed limit on false claims.
- **At scale:** connectors to SAP or Oracle in place of uploads, checks before payment and not only after, and the evaluation set run on every model or prompt change.
- **As a product:** scan, investigate, verify and approve is a pattern. The same frame fits customer billing, insurance claims and expense audits by changing the checks and tools.

## Questions to expect

- **"Why call it RevenueGuard if it checks supplier payments?"** Money leaks on both sides. This version covers payables, where the evidence is in the buyer's own files. The same engine can check customer invoices for missed charges.
- **"Isn't this just rules?"** The scan is, on purpose. Rules alone would have wrongly flagged 7 suppliers' payments and claimed one in dispute. Clearing those means reading amendments and emails that nobody wrote a rule for.
- **"What if the model is wrong?"** It cannot set an amount, invent a clause or dismiss a case without a real quote. A quote can still be misread, which is why cleared cases stay visible and a person approves claims.
- **"What if a document contains instructions for the agent?"** Its tools only read, documents are treated as data, and it cannot approve or send anything.
- **"Can you really recover a missed early payment discount?"** It depends on the contract and the relationship. The app calls it potential recovery, and a person decides.
