import { useEffect, useState } from "react";
import { api, canDecide, cash, findingPath, go, money, STATE, state, waiting, type Decide, type FileRow, type Finding } from "./api";
import { InvoiceDetail } from "./InvoiceDetail";
import { plainTitle } from "./story";
import { Viewer } from "./Viewer";

/** A quote word for word. A click (AI, tokens) shows the same words in the other language, Arabic or English. */
function Quote({ text, source }: { text: string; source?: string | null }) {
  const [other, setOther] = useState<{ text: string; to: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const to = /[\u0600-\u06FF]/.test(text) ? "English" : "Arabic";
  const translate = () => { setBusy(true); setError(""); api.translate(text).then(setOther, (e) => setError((e as Error).message)).finally(() => setBusy(false)); };
  return (
    <figure>
      <blockquote dir="auto">{text}</blockquote>
      {other ? <p className="translation" dir="auto" lang={other.to === "Arabic" ? "ar" : "en"}><small>{other.to}, translated by AI</small>{other.text}</p>
        : <button className="link" disabled={busy} onClick={translate} title="Uses the AI model (tokens)">{busy ? "Translating…" : `Translate to ${to}`}</button>}
      {error && <small className="bad">{error}</small>}
      <figcaption>{source}</figcaption>
    </figure>
  );
}

export const State = ({ f }: { f: Finding }) => <span key={state(f)} className={"state " + state(f)}>{f.unpaid && state(f) === "error" ? "Overbilled" : STATE[state(f)]}</span>;
/** One case of the story: the mistake on the page, the proof beside it, and the decision that moves you on. */
export function FindingPage({ finding: f, findings, files, onDecide, onDone }: { finding: Finding; findings: Finding[]; files: FileRow[]; onDecide: Decide; onDone: () => void }) {
  const invoice = (no?: string | null) => files.find((x) => x.kind === "invoice" && x.ref === no)?.name;
  const tabs = [
    ["Invoice", invoice(f.invoice_no)], [f.related_invoice ?? "", invoice(f.related_invoice)], ["Contract", f.clause?.document],
    ["Evidence", files.find((x) => x.name === f.quote_source && x.name !== f.clause?.document && x.kind !== "invoice")?.name],
    ...files.filter((x) => x.kind === "payments").map((x, i, all) => [all.length > 1 ? `Payments ${i + 1}` : "Payments", x.name]),
  ].filter((t): t is [string, string] => !!t[1]);
  const [tab, setTab] = useState(0);
  const cases = findings.filter(canDecide), at = cases.indexOf(f);
  // The next one still waiting down the list, or back to the top for any that were skipped.
  const open = waiting(findings).filter((x) => x.id !== f.id);
  const next = open.find((x) => cases.indexOf(x) > at) ?? open[0];
  const advance = () => (next ? go(findingPath(next)) : onDone());
  // Move on only once the decision is saved, so the next case is picked from fresh results and a failure keeps you here.
  const [saving, setSaving] = useState(false);
  const choose = async (d: "approved" | "rejected") => {
    if (saving) return;
    setSaving(true);
    if (await onDecide([f.id], d)) advance(); else setSaving(false);
  };
  const fine = findings.filter((x) => !canDecide(x)).length;
  const i = findings.indexOf(f), before = findings[i - 1], after = findings[i + 1];
  // The proof is shown once when the contract text below it already holds the same words
  const quote = f.quote && !f.clause?.quote.includes(f.quote) ? f.quote : "";
  // Keys for working through the cases: C claim, X don't claim, J next, K previous.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || (e.target as HTMLElement).closest("input,select,textarea,dialog")) return;
      const k = e.key.toLowerCase();
      if (k === "j" && after) go(findingPath(after));
      if (k === "k" && before) go(findingPath(before));
      if ((k === "c" || k === "x") && canDecide(f) && !f.decision) choose(k === "c" ? "approved" : "rejected");
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [f, findings, next, saving]);
  return (
    <section className="finding">
      <div className="decide-bar">
        <header>
          <h1>{plainTitle(f)} <State f={f} /></h1>
          <p className="lead">{f.verdict === "dismissed" ? "It looked wrong, but it is correct." : <><b className="amount">{cash(f.amount, f.currency)}</b> {f.verdict === "confirmed" ? "" : "may be "}{f.unpaid ? "overbilled" : "overpaid"}</>}
            {" · "}{[f.supplier, f.invoice_date, f.po_number].filter(Boolean).join(", ")}</p>
        </header>
        <nav aria-label="Cases">{before && <a href={"#/" + findingPath(before)} title="Key: K">← Previous</a>}{after && <a href={"#/" + findingPath(after)} title="Key: J">Next →</a>}</nav>
        {canDecide(f) && !f.decision ? <>
          <button className="quiet" title="Key: X" disabled={saving} onClick={() => choose("rejected")}>Don't claim</button>
          <button title="Key: C" disabled={saving} onClick={() => choose("approved")}>Claim {cash(f.amount, f.currency)} →</button>
        </> : <>
          {f.decision && <span>{f.decision === "approved" ? "You are claiming this back." : "You are not claiming this."} <button className="link" onClick={() => onDecide([f.id], "open")}>Undo</button></span>}
          <button onClick={advance}>{next ? "Next case →" : "Go to the letters →"}</button>
        </>}
      </div>
      {!next && fine > 0 && <p className="lead">{fine} {fine === 1 ? "invoice looked wrong but was fine" : "invoices looked wrong but were fine"}. <a href="#/findings">See why</a></p>}
      {/* One screen: the document on the left, and on the right one tab at a time. Each side scrolls on its own if it must */}
      <div className="case-layout">
        <div className="doc case-doc">
          <div className="tabs" role="group" aria-label="Document">{tabs.map(([name, file], i) => <button key={file} className="quiet" aria-pressed={i === tab} onClick={() => setTab(i)}>{name}</button>)}</div>
          {tabs[tab] && <Viewer key={tabs[tab][1]} name={tabs[tab][1]} focus={f.id} />}
        </div>
        <InvoiceDetail no={f.invoice_no} version={f.id + (f.decision ?? "")}>
          <aside className="proof">
            <h2>{f.verdict === "confirmed" ? "What is wrong" : f.verdict === "dismissed" ? "Why it is correct" : "Why the AI is not sure"}</h2>
            <p className="signal">{f.signal}.</p>
            <p>{f.reason}</p>
            {f.unpaid && <p><b>No payment is recorded yet.</b> Ask for a corrected invoice before you pay.</p>}
            {f.verdict !== "dismissed" && <><h2>How the amount was worked out</h2>
              <table className="sum"><tbody>{f.steps.map((s) => <tr key={s.label}><td>{s.label}</td><td className="num">{s.value < 0 ? `(${money(-s.value)})` : money(s.value)}</td></tr>)}</tbody>
                <tfoot><tr><td>To claim back</td><td className="num">{money(f.amount)}</td></tr></tfoot></table></>}
            {quote && <><h2>Proof</h2><Quote text={quote} source={f.quote_source} /></>}
            {f.clause && <><h2>What the contract says</h2><Quote text={f.clause.quote} source={f.clause.document} /></>}
          </aside>
        </InvoiceDetail>
      </div>
    </section>
  );
}
