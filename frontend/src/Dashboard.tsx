import { cash, findingPath, go, typeName, waiting, type FileRow, type Finding, type Report, type Status } from "./api";
import { State } from "./Findings";

const RANK = { confirmed: 0, needs_review: 1, dismissed: 2 };
const count = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

/** One page for a decision maker: the amount at stake, what was found, and the next thing to do. */
export function Dashboard({ report, files, status, letters }: {
  report: Report; files: FileRow[]; status: Status; letters: number;
}) {
  const { findings } = report;
  const sum = (list: Finding[]) => list.reduce((t, f) => t + f.amount, 0);
  const errors = findings.filter((f) => f.verdict === "confirmed");
  const unsure = findings.filter((f) => f.verdict === "needs_review");
  const open = waiting(findings);
  const invoices = (list: Finding[]) => count(new Set(list.map((f) => f.invoice_no)).size, "invoice");
  const unpaid = sum(errors.filter((f) => f.unpaid));
  const decided = findings.filter((f) => f.decision).length;
  const claimed = sum(findings.filter((f) => f.decision === "approved"));
  const flagged = new Set(findings.map((f) => f.invoice_no));
  const quiet = files.filter((f) => f.kind === "invoice" && !flagged.has(f.ref)).length;
  const rows = [...findings].sort((a, b) => RANK[a.verdict] - RANK[b.verdict] || b.amount - a.amount).slice(0, 8);
  const share = (n: number) => `${(n / Math.max(1, status.spend)) * 100}%`;

  return (
    <section className="dash">
      <header className="band">
        <div>
          <h1>{report.total > 0 ? <>You overpaid suppliers by <strong>{cash(report.total)}</strong></> : "No overpayments found"}</h1>
          <p>RevenueGuard compared {count(status.invoices, "invoice")}, worth {cash(Math.round(status.spend))}, with your contracts. {unpaid > 0 && <>{cash(unpaid)} of this is on invoices with no payment yet, so you can still stop it. </>}You decide what to claim back.</p>
          {open.length > 0 && <button onClick={() => go(findingPath(open[0]))}>{decided ? "Continue reviewing" : "Start reviewing"}</button>}
        </div>
        <div className="stake">
          <p>Share of the {cash(Math.round(status.spend))} you were invoiced</p>
          <div className="strip" aria-hidden="true"><i className="error" style={{ width: share(report.total) }} /><i className="judge" style={{ width: share(sum(unsure)) }} /></div>
          <dl>
            <div><dt><i className="error" />Overpaid</dt><dd>{cash(report.total)}</dd><dd>{invoices(errors)}, {((report.total / Math.max(1, status.spend)) * 100).toFixed(1)}% of the money</dd></div>
            <div><dt><i className="judge" />Needs your judgment</dt><dd>{cash(sum(unsure))}</dd><dd>{invoices(unsure)}, a person must decide</dd></div>
            <div><dt>Claimed so far</dt><dd>{cash(claimed)}</dd><dd>{letters ? <a href="#/letters">{count(letters, "letter")} drafted</a> : "No letters yet"}</dd></div>
          </dl>
        </div>
      </header>
      {report.mode === "offline" && <p className="notice">These results come from the built-in offline rules, not the AI model. <a href="#/investigate">Run a check with the AI</a></p>}

      {report.gaps.length > 0 && <div className="notice"><b>Also worth knowing</b><ul>{report.gaps.map((g) => <li key={g}>{g}</li>)}</ul></div>}

      <div className="panel">
        <h2>What was found</h2>
        <div className="scroll"><table className="grid">
          <thead><tr><th>Supplier</th><th>Finding</th><th>Result</th><th className="num">Amount</th></tr></thead>
          <tbody>{rows.map((f) => (
            <tr key={f.id} className="row" onClick={() => go(findingPath(f))}>
              <td><b>{f.supplier}</b><small><a href={"#/" + findingPath(f)} onClick={(e) => e.stopPropagation()}>{f.invoice_no}</a></small></td>
              <td>{f.signal}<small>{f.verdict === "dismissed" ? f.reason : typeName(f.check)}</small></td>
              <td><State f={f} /></td><td className="num">{f.verdict === "dismissed" ? "–" : cash(f.amount)}</td>
            </tr>))}
          </tbody>
        </table></div>
        <p className="lead">{quiet > 0 && `${count(quiet, "more invoice")} had no problem. `}{findings.length > rows.length && <a href="#/findings">See all {findings.length} results</a>}</p>
      </div>

      <div className="panel">
        <h2>How it works</h2>
        <ol className="steps">
          <li><h3>1. Add files</h3><p>Contracts, invoices and payments, as PDF, Excel or scans.</p><a href="#/documents">See files</a></li>
          <li><h3>2. AI checks them</h3><p>It compares every invoice with its contract and looks into what seems wrong.</p><a href="#/investigate">Check again</a></li>
          <li><h3>3. You decide</h3><p>You see each mistake marked on the page, with the proof beside it.</p><a href="#/findings">Review errors</a></li>
          <li><h3>4. Claim it back</h3><p>A letter to the supplier is drafted. The app never sends it.</p><a href="#/letters">Letters</a></li>
        </ol>
      </div>
    </section>
  );
}
