import { useEffect, useState } from "react";
import { canDecide, cash, findingPath, go, money, STATE, state, TYPES, typeName, waiting, type Decide, type FileRow, type Finding } from "./api";
import { Viewer } from "./Viewer";

export const State = ({ f }: { f: Finding }) => <span key={state(f)} className={"state " + state(f)}>{f.unpaid && state(f) === "error" ? "Overbilled" : STATE[state(f)]}</span>;
type Sort = "invoice_no" | "supplier" | "amount";

export function Findings({ findings, onDecide }: { findings: Finding[]; onDecide: Decide }) {
  const [find, setFind] = useState("");
  const [check, setCheck] = useState("");
  const [supplier, setSupplier] = useState("");
  const [status, setStatus] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [sort, setSort] = useState<[Sort, 1 | -1]>(["amount", -1]);
  const matching = findings.filter((f) => (!check || f.check === check) && (!supplier || f.supplier === supplier)
    && (f.invoice_no + f.supplier + f.signal + f.po_number).toLowerCase().includes(find.toLowerCase()));
  const [key, way] = sort;
  const rows = matching.filter((f) => !status || state(f) === status)
    .sort((a, b) => way * (key === "amount" ? a.amount - b.amount : a[key].localeCompare(b[key])));
  const head = (id: Sort, name: string) => (
    <th className={id === "amount" ? "num" : ""} aria-sort={key === id ? (way > 0 ? "ascending" : "descending") : undefined}>
      <button className="sort" onClick={() => setSort([id, key === id ? (-way as 1 | -1) : id === "amount" ? -1 : 1])}>{name}{key === id && <span aria-hidden="true">{way > 0 ? " ↑" : " ↓"}</span>}</button>
    </th>
  );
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
      </div>
      <div className="segment" role="group" aria-label="Result">
        {[["", "All"], ...Object.entries(STATE)].map(([id, n]) => {
          const many = matching.filter((f) => !id || state(f) === id).length;
          return (many > 0 || id === status) && <button key={id} aria-pressed={status === id} onClick={() => { setStatus(id); setPicked(new Set()); }}>{n} <span>{many}</span></button>;
        })}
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
          {head("invoice_no", "Invoice")}{head("supplier", "Supplier")}<th>Kind</th><th>What looked wrong</th><th>Result</th>{head("amount", "Amount")}</tr></thead>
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
  const all = findings.filter(canDecide);
  const done = all.filter((x) => x.decision).length;
  // Keys for working through the list: C claim, X don't claim, J next, K previous.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || (e.target as HTMLElement).closest("input,select,textarea,dialog")) return;
      const k = e.key.toLowerCase(), i = findings.indexOf(f);
      if (k === "j" && findings[i + 1]) go(findingPath(findings[i + 1]));
      if (k === "k" && findings[i - 1]) go(findingPath(findings[i - 1]));
      if ((k === "c" || k === "x") && canDecide(f) && !f.decision) onDecide([f.id], k === "c" ? "approved" : "rejected");
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [f, findings]);
  return (
    <section className="finding">
      <div className="walk"><a href="#/dashboard">All invoices</a><span>{open.length ? `${open.length} waiting for your decision` : "Nothing is waiting for you"}</span>
        {next ? <button className={f.decision || !canDecide(f) ? "" : "quiet"} onClick={() => go(findingPath(next))}>{f.decision || !canDecide(f) ? "Next error" : "Skip to next"}</button>
          : f.decision === "approved" && <button onClick={() => go("letters")}>Open letters</button>}</div>
      <header><h1>{f.invoice_no}: {f.verdict === "dismissed" ? "looked wrong, but is correct" : `${cash(f.amount)} ${f.verdict === "confirmed" ? "" : "may be "}${f.unpaid ? "overbilled" : "overpaid"}`}</h1><State f={f} /></header>
      <p className="lead">{[f.supplier, f.invoice_date, f.po_number].filter(Boolean).join(", ")}</p>
      <div className="progressline">
        <progress aria-label="Decisions made" value={done} max={all.length || 1} />
        <span>{done} of {all.length} decided</span>
        <span className="keys"><kbd>C</kbd> claim <kbd>X</kbd> don't claim <kbd>J</kbd> next <kbd>K</kbd> previous</span>
      </div>
      <div className="workspace">
        <nav className="queue" aria-label="Results">
          <ul>{findings.map((x) => (
            <li key={x.id}><a href={"#/" + findingPath(x)} aria-current={x.id === f.id ? "true" : undefined}>
              <b>{x.supplier}</b><span className="num">{x.verdict === "dismissed" ? "" : cash(x.amount)}</span><small>{x.invoice_no}</small><State f={x} />
            </a></li>
          ))}</ul>
        </nav>
        <div className="doc">
          <div className="tabs" role="group" aria-label="Document">{tabs.map(([name, file], i) => <button key={file} className="quiet" aria-pressed={i === tab} onClick={() => setTab(i)}>{name}</button>)}</div>
          {tabs[tab] && <Viewer key={tabs[tab][1]} name={tabs[tab][1]} focus={f.id} />}
        </div>
        <aside className="proof">
          <h2>{f.verdict === "confirmed" ? "What is wrong" : f.verdict === "dismissed" ? "Why it is correct" : "Why the AI is not sure"}</h2>
          <p className="signal">{f.signal}.</p>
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
