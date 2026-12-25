import type { Flow, Report, Status, TraceEvent } from "./api";
import { stageReached, Trace } from "./Trace";
import { Core, FLOWS, Icon } from "./ui";

const many = (n: number, one: string, more = one + "s") => `${n} ${n === 1 ? one : more}`;

function Flows({ flow, setFlow }: { flow: Flow; setFlow: (f: Flow) => void }) {
  return (
    <fieldset className="flows">
      <legend>What should we check?</legend>
      {FLOWS.map(([id, name, text]) => (
        <label key={id} className="flow"><input type="radio" name="flow" checked={flow === id} onChange={() => setFlow(id)} /><b>{name}</b><small>{text}</small></label>
      ))}
    </fieldset>
  );
}

/** Step 1: add the files that tell the story, what was agreed and what was paid. */
export function FilesStep({ status, busy, reading, flow, setFlow, onPick, onSample, onNext }: {
  status: Status; busy: boolean; reading: boolean; flow: Flow; setFlow: (f: Flow) => void; onPick: () => void; onSample: () => void; onNext: () => void;
}) {
  const have = [[status.contracts, "contract"], [status.invoices, "invoice"], [status.payments, "payment"]] as const;
  return (
    <section className="step">
      <h1>Show us what you agreed and what you paid</h1>
      <p className="lead">Add your contracts, invoices and payment lists: PDF, Word, Excel, CSV, scans, or one zip. RevenueGuard compares them and shows you every overpayment, with the proof.</p>
      <button className="drop" disabled={busy} onClick={onPick}><Icon name="upload" /><b>Choose files</b><small>or drop them anywhere on this page</small></button>
      <ul className="ticks">{have.map(([n, name]) => <li key={name} className={n ? "ok" : ""}>{n ? "✓" : "○"} {n ? many(n, name) : `No ${name}s yet`}</li>)}</ul>
      <Flows flow={flow} setFlow={setFlow} />
      {flow === "contract" && !!status.invoices && !status.contracts && <p className="notice">Without a contract, prices, fees and discounts cannot be checked. Add one, or choose Invoice only.</p>}
      <div className="next">
        <button className="link" disabled={busy} onClick={onSample}>or try the sample data</button>
        {!status.invoices && <small>Add at least one invoice to check.</small>}
        <button disabled={reading || !status.invoices} onClick={onNext}>{busy && !reading ? "Add to queue" : "Check them →"}</button>
      </div>
    </section>
  );
}

/** The check in four plain lines. Each line covers stages of the agent: [first, last]. */
const LINES: [string, number, number][] = [["Read the contracts", 0, 1], ["Compare every invoice", 2, 2], ["Look into each supplier", 3, 3], ["Double-check every amount", 4, 5]];

/** Step 2: the check runs, and says what it is doing in words anyone can follow. */
export function CheckStep({ trace, running, stopping, ai, report, status, flow, setFlow, question, setQuestion, onStart, onNext }: {
  trace: TraceEvent[]; running: boolean; stopping: boolean; ai: boolean; report: Report | null; status: Status; flow: Flow; setFlow: (f: Flow) => void;
  question: string; setQuestion: (q: string) => void; onStart: () => void; onNext: () => void;
}) {
  const at = stageReached(trace), invoiceOnly = (trace[0]?.flow ?? flow) === "invoice";
  const lines = LINES.filter(([, first]) => !invoiceOnly || (first !== 0 && first !== 3));
  const finished = !running && trace.some((e) => e.kind === "done");
  const found = report ? report.findings.filter((f) => f.verdict !== "dismissed" && f.amount > 0).length : 0;
  return (
    <section className="step">
      <h1>{stopping ? "Stopping the check…" : running ? "Checking every invoice…" : finished ? (found ? `We found ${many(found, "invoice")} to look at` : "Nothing to claim") : "Ready to check your invoices"}</h1>
      <p className="lead">{stopping ? "Your last results stay as they are." : running ? "You can watch each step here, or leave this page: the check goes on."
        : finished ? (found ? "Each one comes with the proof. You decide what to claim back." : "Every invoice matches its contract and its payments.")
          : invoiceOnly ? "Each invoice is checked against itself: every line, the total and the tax." : "Each invoice is compared with its contract and with what you paid."}</p>
      {(running || trace.length > 0) && (
        <ol className="checklist">{lines.map(([name, first, end]) => {
          const state = at > end ? "done" : running && at >= first ? "now" : "later";
          return <li key={name} className={state}><i aria-hidden="true">{state === "done" ? "✓" : state === "now" ? (ai ? <Core small working /> : "…") : "○"}</i>{name}</li>;
        })}</ol>
      )}
      {!running && <div className="next">
        {finished && !found && <a href="#/files">Back to files</a>}
        {finished && found ? <><button className="quiet" onClick={onStart}>Check again</button><button onClick={onNext}>See what we found →</button></>
          : <button onClick={onStart}>{trace.length ? "Check again" : "Start check"}</button>}
      </div>}
      <details className="ask">
        <summary>{running ? "Add another check to the queue" : "Choose what to check, or ask something specific"}</summary>
        <form onSubmit={(e) => { e.preventDefault(); onStart(); }}>
          <Flows flow={flow} setFlow={setFlow} />
          {flow === "contract" && <label htmlFor="q">What do you want to know?</label>}
          <div>{flow === "contract" && <input id="q" value={question} minLength={3} maxLength={500} required onChange={(e) => setQuestion(e.target.value)} />}<button>{running ? "Add to queue" : "Check"}</button></div>
          {flow === "contract" && status.mode === "model" && <small>Each check uses part of the AI model's daily limit. Your last results are replaced only when a new check finishes.</small>}
        </form>
      </details>
      {trace.length > 0 && <details className="every"><summary>See every step it took</summary><Trace events={trace} running={running} ai={ai} /></details>}
    </section>
  );
}
