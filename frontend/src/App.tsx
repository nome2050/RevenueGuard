import { useEffect, useRef, useState } from "react";
import { api, findingPath, go, modelName, waiting, type Decide, type FileRow, type Letter, type Report, type Status, type TraceEvent } from "./api";
import { Activity } from "./Activity";
import { AiOps } from "./AiOps";
import { Dashboard } from "./Dashboard";
import { Documents } from "./Documents";
import { FindingPage, Findings } from "./Findings";
import { Letters } from "./Letters";
import { Trace } from "./Trace";

const DEFAULT_QUESTION = "Are we losing money anywhere in our supplier payments?";
// The first group is the job. The second is there to look things up.
const GROUPS = [
  [["dashboard", "Overview"], ["findings", "Review errors"], ["letters", "Letters"], ["investigate", "Check payments"], ["documents", "Files"]],
  [["aiops", "AI operations"], ["activity", "History"]],
];
const PAGES = GROUPS.flat();

function useRoute(): string[] {
  const read = () => location.hash.replace(/^#\/?/, "").split("/").map(decodeURIComponent);
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => { setRoute(read()); window.scrollTo(0, 0); };
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return route;
}

export function App() {
  const [page, item] = useRoute();
  const [status, setStatus] = useState<Status | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [files, setFiles] = useState<FileRow[]>([]);
  const [letters, setLetters] = useState<Letter[]>([]);
  const [trace, setTrace] = useState<TraceEvent[]>([]);
  const [question, setQuestion] = useState(DEFAULT_QUESTION);
  const [busy, setBusy] = useState<"" | "files" | "agent">("");
  const [error, setError] = useState("");
  const picker = useRef<HTMLInputElement>(null);

  const refresh = async () => {
    const [r, l, f] = await Promise.all([api.report(), api.letters(), api.files()]);
    setReport(r);
    setLetters(l);
    setFiles(f);
    setTrace(r?.trace ?? []);
  };
  const guard = async (kind: "files" | "agent", work: () => Promise<void>) => {
    setBusy(kind);
    setError("");
    try {
      await work();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  useEffect(() => {
    guard("files", async () => {
      setStatus(await api.status());
      await refresh();
    });
  }, []);

  const loadFiles = (work: () => Promise<Status>) =>
    guard("files", async () => {
      setStatus(await work());
      await refresh();
    });
  const investigate = () =>
    guard("agent", async () => {
      setTrace([]);
      let failed = "";
      await api.investigate(question, (e) => {
        if (e.kind === "failed") failed = e.text ?? "The investigation stopped.";
        setTrace((t) => [...t, e]);
      });
      if (failed) throw new Error(failed);
      await refresh();
    });
  const decide: Decide = async (ids, decision) => {
    try {
      setReport(await api.decide(ids, decision));
      setLetters(await api.letters());
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const here = PAGES.some(([id]) => id === page) ? page : "dashboard";
  const supplier = files.find((f) => f.kind === "invoice")?.supplier;
  const examples = [DEFAULT_QUESTION, "Did we pay any invoice twice?", ...(supplier ? [`Did ${supplier} charge the wrong prices?`] : [])];
  const empty = !!status && !status.invoices;
  const findings = report?.findings ?? [];
  const badge: Record<string, number> = { findings: waiting(findings).length, letters: letters.length };

  return (
    <div className="shell">
      <nav className="top" aria-label="Main">
        <p className="brand">RevenueGuard</p>
        {GROUPS.map((group, i) => (
          <ul key={i}>
            {group.map(([id, name]) => (
              <li key={id}><a href={"#/" + id} aria-current={here === id ? "page" : undefined}>{name}{!!badge[id] && <span className="count">{badge[id]}</span>}</a></li>
            ))}
          </ul>
        ))}
        {status && (
          <p className="engine" title={status.vision ? `Scans are read by ${modelName(status.vision)}` : "Scans cannot be read"}>{status.model ? `AI model: ${modelName(status.model)}` : "Offline rules, no AI model"}</p>
        )}
      </nav>

      <main>
        {(empty || here === "documents") && <div className="files">
          <p>{status && !empty ? `${status.invoices} invoices, ${status.contracts} contracts, ${status.payments} payments` : ""}</p>
          {!empty && <button className="quiet" disabled={!!busy} onClick={() => confirm("Remove all files, results and decisions?") && loadFiles(api.clear)}>Remove everything</button>}
          <button className="quiet" disabled={!!busy} onClick={() => (empty || confirm("Replace your files, results and decisions with the sample data?")) && loadFiles(api.sample)}>Use sample data</button>
          <button disabled={!!busy} onClick={() => picker.current?.click()}>Add files</button>
          <input ref={picker} type="file" multiple hidden accept=".pdf,.docx,.txt,.csv,.xlsx,.png,.jpg,.jpeg,.zip"
            onChange={(e) => { const f = e.target.files; if (f?.length) loadFiles(() => api.upload(f)).then(() => { e.target.value = ""; }); }} />
        </div>}
        {busy === "files" && <p role="status">Reading files.</p>}
        {busy === "agent" && !["investigate", "aiops"].includes(here) && <p className="notice" role="status">The AI is checking your payments. <a href="#/investigate">Watch it work</a></p>}
        {error && <p className="notice bad" role="alert">{error}</p>}
        {!!status?.problems?.length && (
          <details className="notice" open={status.problems.length < 4}><summary>{status.problems.length === 1 ? "1 file needs" : `${status.problems.length} files need`} attention</summary>
            <ul>{status.problems.map((p) => <li key={p}>{p}</li>)}</ul></details>
        )}

        {empty ? (
          <section className="blank">
            <h1>Find out where you overpaid your suppliers</h1>
            <p>RevenueGuard reads your contracts and compares them with what you were billed and what you paid. It shows each mistake on the page, and you decide what to claim back.</p>
            <p>To start, add your contracts, invoices, payments and purchase orders: PDF, Word, Excel, CSV, scans, or one zip. A payment list needs the columns Supplier, Invoice no, Payment date and Amount. To look around first, use the sample data.</p>
          </section>
        ) : here === "investigate" ? (
          <section>
            <h1>Check payments</h1>
            <p className="lead">The AI compares every invoice with its contract, then looks into each one that seems wrong. The more invoices, the longer it takes.</p>
            <form className="ask" onSubmit={(e) => { e.preventDefault(); investigate(); }}>
              <label htmlFor="q">What do you want to know?</label>
              <div>
                <input id="q" value={question} minLength={3} maxLength={500} required onChange={(e) => setQuestion(e.target.value)} />
                <button disabled={!!busy}>{busy === "agent" ? "Checking" : "Start check"}</button>
              </div>
              <div className="tabs"><span>Or choose:</span>{examples.map((q) => <button key={q} type="button" className="quiet" disabled={!!busy} aria-pressed={q === question} onClick={() => setQuestion(q)}>{q}</button>)}</div>
              {status?.mode === "model" && <p className="lead">Each check uses part of the AI model's daily limit. Your last results are replaced only when a new check finishes.</p>}
            </form>
            {busy !== "agent" && report && <p className="lead">Last check: {report.confirmed} {report.confirmed === 1 ? "error" : "errors"} found. <a href="#/findings">Review them</a></p>}
            <Trace events={trace} running={busy === "agent"} />
          </section>
        ) : !report && ["dashboard", "findings"].includes(here) ? (
          <section className="blank">
            <h1>{busy === "agent" ? "The AI is checking your payments" : "Your files are ready to check"}</h1>
            <p>{busy === "agent" ? "You can follow each step it takes." : "The AI will compare every invoice with its contract."}</p>
            <button onClick={() => { go("investigate"); if (!busy) investigate(); }}>{busy === "agent" ? "Watch it work" : "Start check"}</button>
          </section>
        ) : here === "findings" && report ? (
          item && findings.some((f) => f.id === item)
            ? <FindingPage key={item} finding={findings.find((f) => f.id === item)!} findings={findings} files={files} onDecide={decide} />
            : <Findings findings={findings} onDecide={decide} />
        ) : here === "documents" ? (
          <Documents files={files} findings={findings} open={item} />
        ) : here === "letters" ? (
          letters.length ? <Letters letters={letters} /> : (
            <section className="blank"><h1>No letters yet</h1><p>Choose "Claim it back" on an error and a letter to that supplier is drafted here. The app never sends anything.</p>
              <button onClick={() => { const next = waiting(findings)[0]; go(next ? findingPath(next) : "findings"); }}>Review errors</button></section>
          )
        ) : here === "aiops" && status ? (
          <AiOps events={trace} running={busy === "agent"} status={status} mode={busy === "agent" ? status.model || "offline" : report?.mode} />
        ) : here === "activity" ? <Activity /> : report && status ? (
          <Dashboard report={report} files={files} status={status} letters={letters.length} />
        ) : null}
      </main>
    </div>
  );
}
