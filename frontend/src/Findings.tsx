import { useState } from "react";
import { cash, findingPath, go, money, STATE, state, TYPES, typeName, waiting, type Decide, type FileRow, type Finding } from "./api";
import { Viewer } from "./Viewer";

export const State = ({ f }: { f: Finding }) => <span className={"state " + state(f)}>{f.unpaid && state(f) === "error" ? "Overbilled" : STATE[state(f)]}</span>;
const canDecide = (f: Finding) => f.verdict !== "dismissed" && f.amount > 0;

export function Findings({ findings, onDecide }: { findings: Finding[]; onDecide: Decide }) {
  const [find, setFind] = useState("");
  const [check, setCheck] = useState("");
  const [supplier, setSupplier] = useState("");
  const [status, setStatus] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const rows = findings.filter((f) => (!check || f.check === check) && (!supplier || f.supplier === supplier) && (!status || state(f) === status)
    && (f.invoice_no + f.supplier + f.signal + f.po_number).toLowerCase().includes(find.toLowerCase()));
  const able = rows.filter((f) => canDecide(f) && !f.decision);
  const chosen = able.filter((f) => picked.has(f.id));
  const total = chosen.reduce((t, f) => t + f.amount, 0);
  const pick = (id: string) => setPicked((p) => { const n = new Set(p); if (!n.delete(id)) n.add(id); return n; });
  const act = (d: "approved" | "rejected") => { onDecide(chosen.map((f) => f.id), d); setPicked(new Set()); };
  return (
    <section>
      <h1>Review errors</h1>
      <p className="lead">Every invoice that looked wrong, and what the AI concluded. Select a row to see the mistake on the invoice and decide.</p>
      {waiting(findings).length > 0 && <div><button onClick={() => go(findingPath(waiting(findings)[0]))}>Review one by one</button></div>}
      <div className="filters">
        <input type="search" aria-label="Find" placeholder="Find an invoice, order or supplier" value={find} onChange={(e) => setFind(e.target.value)} />
        <select aria-label="Kind of mistake" value={check} onChange={(e) => setCheck(e.target.value)}><option value="">All kinds</option>{TYPES.map((t) => <option key={t.check} value={t.check}>{t.name}</option>)}</select>
        <select aria-label="Supplier" value={supplier} onChange={(e) => setSupplier(e.target.value)}><option value="">All suppliers</option>{[...new Set(findings.map((f) => f.supplier))].sort().map((s) => <option key={s}>{s}</option>)}</select>
        <select aria-label="Result" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All results</option>{Object.entries(STATE).map(([id, n]) => <option key={id} value={id}>{n}</option>)}</select>
      </div>
      <div className="bulk">
        <span>{chosen.length ? `${chosen.length} selected, ${cash(total)}` : `${rows.length} results`}</span>
        <button className="quiet" disabled={!chosen.length} onClick={() => act("rejected")}>Don't claim selected</button>
        <button className="quiet" disabled={!chosen.length} onClick={() => act("approved")}>Claim back selected</button>
      </div>
      <div className="scroll"><table className="grid">
        <thead><tr>
          <th><input type="checkbox" aria-label="Select all that are waiting" disabled={!able.length} checked={able.length > 0 && chosen.length === able.length}
            onChange={(e) => setPicked(new Set(e.target.checked ? able.map((f) => f.id) : []))} /></th>
          <th>Invoice</th><th>Supplier</th><th>Kind</th><th>What looked wrong</th><th>Result</th><th className="num">Amount</th></tr></thead>
        <tbody>
          {rows.map((f) => (
            <tr key={f.id} onClick={(e) => { if (!(e.target as HTMLElement).closest("input,a")) go(findingPath(f)); }}>
              <td>{canDecide(f) && !f.decision && <input type="checkbox" aria-label={`Select ${f.invoice_no}`} checked={picked.has(f.id)} onChange={() => pick(f.id)} />}</td>
              <td className="nowrap"><a href={"#/findings/" + encodeURIComponent(f.id)}>{f.invoice_no}</a></td><td>{f.supplier}</td><td>{typeName(f.check)}</td>
              <td>{f.signal}</td><td><State f={f} /></td><td className="num">{f.verdict === "dismissed" ? "" : money(f.amount)}</td>
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={7}>Nothing matches these filters.</td></tr>}
        </tbody>
      </table></div>
    </section>
  );
}

/** The error on the page at the left, the proof and the decision at the right. */
export function FindingPage({ finding: f, findings, files, onDecide }: { finding: Finding; findings: Finding[]; files: FileRow[]; onDecide: Decide }) {
  const invoice = (no?: string | null) => files.find((x) => x.kind === "invoice" && x.ref === no)?.name;
  const tabs = [
    ["Invoice", invoice(f.invoice_no)], [f.related_invoice ?? "", invoice(f.related_invoice)], ["Contract", f.clause?.document],
    ["Evidence", files.find((x) => x.name === f.quote_source && x.name !== f.clause?.document && x.kind !== "invoice")?.name],
    ...files.filter((x) => x.kind === "payments").map((x, i, all) => [all.length > 1 ? `Payments ${i + 1}` : "Payments", x.name]),
  ].filter((t): t is [string, string] => !!t[1]);
  const [tab, setTab] = useState(0);
  const open = waiting(findings);
  // The next one down the list, or back to the top for any that were skipped.
  const next = open.find((x) => findings.indexOf(x) > findings.indexOf(f)) ?? open.find((x) => x.id !== f.id);
  const quote = f.quote && f.quote !== f.clause?.quote ? f.quote : "";
  return (
    <section className="finding">
      <div className="walk"><a href="#/findings">All results</a><span>{open.length ? `${open.length} waiting for your decision` : "Nothing is waiting for you"}</span>
        {next ? <button className={f.decision || !canDecide(f) ? "" : "quiet"} onClick={() => go(findingPath(next))}>{f.decision || !canDecide(f) ? "Next error" : "Skip to next"}</button>
          : f.decision === "approved" && <button onClick={() => go("letters")}>Open letters</button>}</div>
      <header><h1>{f.invoice_no}: {f.verdict === "dismissed" ? "looked wrong, but is correct" : `${cash(f.amount)} ${f.verdict === "confirmed" ? "" : "may be "}${f.unpaid ? "overbilled" : "overpaid"}`}</h1><State f={f} /></header>
      <p className="lead">{[f.supplier, f.invoice_date, f.po_number].filter(Boolean).join(", ")}</p>
      <div className="split wide">
        <div>
          <div className="tabs" role="group" aria-label="Document">{tabs.map(([name, file], i) => <button key={file} className="quiet" aria-pressed={i === tab} onClick={() => setTab(i)}>{name}</button>)}</div>
          {tabs[tab] && <Viewer key={tabs[tab][1]} name={tabs[tab][1]} focus={f.id} />}
        </div>
        <aside className="proof">
          <h2>{f.verdict === "confirmed" ? "What is wrong" : f.verdict === "dismissed" ? "Why it is correct" : "Why the AI is not sure"}</h2>
          <p>{f.signal}.</p>
          <p>{f.reason}</p>
          {f.unpaid && <p><b>No payment is recorded yet.</b> Ask for a corrected invoice before you pay.</p>}
          {canDecide(f) && <div className="decide">{f.decision
            ? <><b>{f.decision === "approved" ? "You are claiming this back. The letter is drafted." : "You are not claiming this."}</b><button className="quiet" onClick={() => onDecide([f.id], "open")}>Undo</button></>
            : <><button onClick={() => onDecide([f.id], "approved")}>Claim it back</button><button className="quiet" onClick={() => onDecide([f.id], "rejected")}>Don't claim</button></>}</div>}
          {quote && <><h2>Proof</h2><figure><blockquote dir="auto">{quote}</blockquote><figcaption>{f.quote_source}</figcaption></figure></>}
          {f.clause && <><h2>What the contract says</h2><figure><blockquote dir="auto">{f.clause.quote}</blockquote><figcaption>{f.clause.document}</figcaption></figure></>}
          {f.verdict !== "dismissed" && <><h2>How the amount was worked out</h2>
            <table className="sum"><tbody>{f.steps.map((s) => <tr key={s.label}><td>{s.label}</td><td className="num">{s.value < 0 ? `(${money(-s.value)})` : money(s.value)}</td></tr>)}</tbody>
              <tfoot><tr><td>To claim back</td><td className="num">{money(f.amount)}</td></tr></tfoot></table></>}
        </aside>
      </div>
    </section>
  );
}
