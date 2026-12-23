import { useState } from "react";
import { findingPath, waiting, type FileRow, type Finding, type Report } from "./api";
import { State } from "./Findings";
import { Core, Icon } from "./ui";

type Invoice = { file: FileRow; cases: Finding[]; stage: Stage };
type Stage = "open" | "decided" | "clear";
const VIEWS: [Stage | "all", string][] = [["all", "All"], ["open", "Needs your decision"], ["decided", "Decided"], ["clear", "Nothing to decide"]];
const ORDER: Stage[] = ["open", "decided", "clear"];

/** The main page: every invoice as a folder you can open, the ones that need a person first. */
export function Dashboard({ report, files, running, agents }: { report: Report; files: FileRow[]; running: boolean; agents: Set<string> }) {
  const [view, setView] = useState<Stage | "all">("all");
  const invoices = files.filter((f) => f.kind === "invoice").map((file): Invoice => {
    const cases = report.findings.filter((f) => f.invoice_no === file.ref);
    return { file, cases, stage: waiting(cases).length ? "open" : cases.some((f) => f.decision) ? "decided" : "clear" };
  }).sort((a, b) => ORDER.indexOf(a.stage) - ORDER.indexOf(b.stage));
  const many = (id: Stage | "all") => invoices.filter((i) => id === "all" || i.stage === id).length;
  const open = many("open");
  // Deciding the last case of a filter must not leave an empty page.
  const at = many(view) ? view : "all";

  return (
    <section>
      <h1>Invoices</h1>
      <p className="lead">{open ? `${open} of ${invoices.length} invoices ${open === 1 ? "needs" : "need"} your decision.` : "No invoice is waiting for your decision."} Select an invoice to open it.</p>
      {report.offline && <p className="notice">These results come from the built-in offline rules, not the AI model. <a href="#/investigate">Run a check with the AI</a></p>}
      <div className="segment" role="group" aria-label="Show">
        {VIEWS.map(([id, name]) => many(id) > 0 && <button key={id} aria-pressed={at === id} onClick={() => setView(id)}>{name} <span>{many(id)}</span></button>)}
      </div>
      <ul className={"folders" + (running ? " scanning" : "")}>{invoices.filter((i) => at === "all" || i.stage === at).map((i) => <Folder key={i.file.name} {...i} busy={agents.has(i.file.supplier)} />)}</ul>
      {report.gaps.length > 0 && <div className="notice"><b>Also worth knowing</b><ul>{report.gaps.map((g) => <li key={g}>{g}</li>)}</ul></div>}

      <div className="panel">
        <h2>How it works</h2>
        <ol className="steps">
          <li><h3>1. Upload files</h3><p>Contracts, invoices and payments, as PDF, Excel or scans.</p><a href="#/documents">See files</a></li>
          <li><h3>2. AI checks them</h3><p>It compares every invoice with its contract and looks into what seems wrong.</p><a href="#/investigate">Check again</a></li>
          <li><h3>3. You decide</h3><p>You see each mistake marked on the page, with the proof beside it.</p><a href="#/findings">Review errors</a></li>
          <li><h3>4. Claim it back</h3><p>A letter to the supplier is drafted. The app never sends it.</p><a href="#/letters">Letters</a></li>
        </ol>
      </div>
    </section>
  );
}

/** One invoice as a folder: inside are the invoice, its contract, the payments and the proof. */
function Folder({ file, cases, busy }: Invoice & { busy: boolean }) {
  const first = waiting(cases)[0] ?? cases[0];
  return (
    <li><a className="folder" href={"#/" + (first ? findingPath(first) : "documents/" + encodeURIComponent(file.name))}>
      <Icon name="folder" />
      <span><b>{file.ref || file.name}</b><small>{file.supplier}</small></span>
      {busy ? <span className="state ai"><Core small working />AI at work</span> : first ? <State f={first} /> : <small>Nothing flagged</small>}
    </a></li>
  );
}
