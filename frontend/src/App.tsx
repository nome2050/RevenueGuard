import { useEffect, useRef, useState } from "react";
import { api, canDecide, cash, findingPath, go, modelName, waiting, type Decide, type FileRow, type Flow, type Letter, type Report, type Status, type TraceEvent } from "./api";
import { Activity } from "./Activity";
import { AiOps } from "./AiOps";
import { Dashboard } from "./Dashboard";
import { Documents } from "./Documents";
import { FindingPage, Findings } from "./Findings";
import { Letters } from "./Letters";
import { atWork, Stages, Trace } from "./Trace";
import { ChooseFlow, Core, FLOWS, Icon, Search, Toast, type Note } from "./ui";

const RECONCILE = "Reconcile each invoice with itself";
const DEFAULT_QUESTION = "Are we losing money anywhere in our supplier payments?";
// The first group is the job. The second is there to look things up.
const GROUPS = [
  [["dashboard", "Invoices"], ["findings", "Review errors"], ["letters", "Letters"], ["investigate", "Check payments"], ["documents", "Files"]],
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
  const [flow, setFlow] = useState<Flow>("contract");
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState<"" | "files" | "agent">("");
  const [scans, setScans] = useState(false);
  const [error, setError] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const thenCheck = useRef(false);
  const choose = (check: boolean) => { thenCheck.current = check; picker.current?.click(); };
  const [note, setNote] = useState<Note | null>(null);
  const [searching, setSearching] = useState(false);
  const [dragging, setDragging] = useState(false);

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
      setScans(false);
      setStatus(await work());
      await refresh();
    });
  /** Pictures are read by the vision model. PDFs may be too, but only the server knows that. */
  const upload = (list: FileList) => {
    setScans(!!status?.vision && [...list].some((f) => /\.(png|jpe?g)$/i.test(f.name)));
    return api.upload(list);
  };
  const investigate = (q = question, f = flow) =>
    guard("agent", async () => {
      setTrace([]);
      let failed = "";
      await api.investigate(f === "invoice" ? RECONCILE : q, f, (e) => {
        if (e.kind === "failed") failed = e.text ?? "The investigation stopped.";
        setTrace((t) => [...t, e]);
      });
      if (failed) throw new Error(failed);
      await refresh();
    });
  /** The whole flow from one button: add the files, then let the agent check everything. */
  const uploadAndCheck = async (list: FileList) => {
    let ready = false;
    await guard("files", async () => {
      const s = await upload(list);
      setStatus(s);
      await refresh();
      // A check may use AI quota, so it waits for the person if a file could not be used or the contract is missing.
      ready = s.invoices > 0 && !s.problems?.length && (flow === "invoice" || s.contracts > 0);
      go(s.invoices ? "investigate" : "documents");
    });
    if (ready) {
      setQuestion(DEFAULT_QUESTION);
      await investigate(DEFAULT_QUESTION, flow);
    }
  };
  const save = async (ids: string[], decision: "approved" | "rejected" | "open") => {
    setReport(await api.decide(ids, decision));
    setLetters(await api.letters());
  };
  const decide: Decide = async (ids, decision) => {
    const before = (report?.findings ?? []).filter((f) => ids.includes(f.id));
    const fail = (e: Error) => setError(e.message);
    try {
      await save(ids, decision);
      const what = before.length === 1 ? `${before[0].invoice_no}, ${cash(before[0].amount)}` : `${before.length} cases`;
      setNote({
        text: decision === "approved" ? `Claiming back ${what}. The letter is drafted.` : decision === "rejected" ? `Not claiming ${what}.` : `Decision removed for ${what}.`,
        undo: decision === "open" ? undefined : async () => {
          try { for (const f of before) await save([f.id], f.decision ?? "open"); } catch (e) { fail(e as Error); }
        },
      });
    } catch (e) {
      fail(e as Error);
    }
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setSearching(true); }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);
  const here = PAGES.some(([id]) => id === page) ? page : "dashboard";
  const supplier = files.find((f) => f.kind === "invoice")?.supplier;
  const examples = [DEFAULT_QUESTION, "Did we pay any invoice twice?", ...(supplier ? [`Did ${supplier} charge the wrong prices?`] : [])];
  // True only while a model is used, so the AI icon never moves for fixed code or the offline rules.
  const checking = busy === "agent" && flow === "contract" && status?.mode === "model", ai = checking || (busy === "files" && scans);
  const empty = !!status && !status.invoices;
  const findings = report?.findings ?? [];
  const badge: Record<string, number> = { findings: waiting(findings).length, letters: letters.length };
  const title = PAGES.find(([id]) => id === here)![1];
  const commands = [
    ...PAGES.map(([id, name]) => ({ name, hint: "Screen", path: id })),
    ...findings.map((f) => ({ name: `${f.invoice_no}, ${f.supplier}`, hint: canDecide(f) ? `${cash(f.amount)} to decide or claim` : "Looked wrong, but is correct", path: findingPath(f) })),
    ...files.map((f) => ({ name: f.name, hint: f.supplier || "File", path: "documents/" + encodeURIComponent(f.name) })),
  ];
  const drop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const list = e.dataTransfer.files;
    if (list.length && !busy) loadFiles(() => upload(list));
  };

  return (
    <div className="shell" onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDragging(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false); }} onDrop={drop}>
      {dragging && <div className="dropzone"><p><Icon name="upload" />Drop your files to add them</p></div>}
      {note && <Toast note={note} onClose={() => setNote(null)} />}
      {choosing && <ChooseFlow onChoose={(f) => { setFlow(f); choose(true); }} onClose={() => setChoosing(false)} />}
      {searching && <Search commands={commands} onClose={() => setSearching(false)} />}
      <nav className="side" aria-label="Main">
        <p className="brand"><svg viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="7" /><path d="M8 17l5 5 11-13" /></svg>RevenueGuard</p>
        {GROUPS.map((group, i) => (
          <ul key={i}>
            {group.map(([id, name]) => (
              <li key={id}><a href={"#/" + id} aria-current={here === id ? "page" : undefined}>
                <Icon name={id} />{name}{!!badge[id] && <span className="count">{badge[id]}</span>}{(checking ? ["investigate", "aiops"].includes(id) : ai && id === "documents") && <Core small working />}
              </a></li>
            ))}
          </ul>
        ))}
        {status && (
          <p className={"engine" + (status.model ? " live" : "")} title={status.vision ? `Scans are read by ${modelName(status.vision)}` : "Scans cannot be read"}><Core working={ai} />{status.model ? <>AI model<b>{modelName(status.model)}</b></> : <>Offline rules<b>No AI model</b></>}</p>
        )}
      </nav>

      <div className="page-area">
      <header className={"bar-top" + (busy ? " busy" : "")}>
        <p>{title}</p>
        <button className="find" onClick={() => setSearching(true)}><Icon name="findings" />Search invoices and files<kbd>Ctrl K</kbd></button>
        <button className="upload" disabled={!!busy} onClick={() => setChoosing(true)}>{ai ? <Core small working /> : <Icon name="upload" />}{busy === "files" ? "Reading files" : busy === "agent" ? "Checking" : "Upload and check"}</button>
        <input ref={picker} type="file" multiple hidden aria-label="Files to add" accept=".pdf,.docx,.txt,.csv,.xlsx,.png,.jpg,.jpeg,.zip"
          onChange={(e) => { const f = e.target.files; if (f?.length) (thenCheck.current ? uploadAndCheck(f) : loadFiles(() => upload(f))).then(() => { e.target.value = ""; }); }} />
      </header>
      <main>
        {(empty || here === "documents") && <div className="files">
          <p>{status && !empty ? `${status.invoices} invoices, ${status.contracts} contracts, ${status.payments} payments` : ""}</p>
          {!empty && <button className="quiet" disabled={!!busy} onClick={() => confirm("Remove all files, results and decisions?") && loadFiles(api.clear)}>Remove everything</button>}
          <button className="quiet" disabled={!!busy} onClick={() => (empty || confirm("Replace your files, results and decisions with the sample data?")) && loadFiles(api.sample)}>Use sample data</button>
          <button className="quiet" disabled={!!busy} onClick={() => choose(false)}>Add files without a check</button>
        </div>}
        {busy === "files" && <p role="status">{ai ? <><Core small working /> The AI is reading your scans.</> : "Reading files."}</p>}
        {busy === "agent" && !["investigate", "aiops"].includes(here) && <p className="notice" role="status">{ai ? <><Core small working /> The AI is checking your invoices.</> : "Your invoices are being checked."} <a href="#/investigate">Watch it work</a></p>}
        {report?.stale && !busy && ["dashboard", "findings", "letters"].includes(here) && <p className="notice"><b>Files were added since the last full check.</b> The amounts and letters may be out of date. <a href="#/investigate">Check again</a></p>}
        {error && <p className="notice bad" role="alert">{error}</p>}
        {!!status?.problems?.length && (
          <details className="notice" open={status.problems.length < 4}><summary>{status.problems.length === 1 ? "1 file needs" : `${status.problems.length} files need`} attention</summary>
            <ul>{status.problems.map((p) => <li key={p}>{p}</li>)}</ul></details>
        )}

        {empty ? (
          <section className="blank">
            <Core working={ai} />
            <h1>Find out where you overpaid your suppliers</h1>
            <p>RevenueGuard reads your contracts and compares them with what you were billed and what you paid. It shows each mistake on the page, and you decide what to claim back.</p>
            <p>To start, add your contracts, invoices, payments and purchase orders: PDF, Word, Excel, CSV, scans, or one zip. A payment list needs the columns Supplier, Invoice no, Payment date and Amount. To look around first, use the sample data.</p>
          </section>
        ) : here === "investigate" ? (
          <section>
            <h1>Check payments</h1>
            <form className="ask" onSubmit={(e) => { e.preventDefault(); investigate(); }}>
              <fieldset className="flows" disabled={!!busy}>
                <legend>What do you want to check?</legend>
                {FLOWS.map(([id, name, text]) => (
                  <label key={id} className="flow"><input type="radio" name="flow" checked={flow === id} onChange={() => setFlow(id)} /><b>{name}</b><small>{text}</small></label>
                ))}
              </fieldset>
              {flow === "contract" && status && !status.contracts && <p className="notice">You have not added a contract, so prices, fees and discounts cannot be checked. Add one, or choose Invoice only.</p>}
              {flow === "invoice" ? <div><button disabled={!!busy}>{busy === "agent" ? "Checking" : "Start check"}</button></div> : <>
              <label htmlFor="q">What do you want to know?</label>
              <div>
                <input id="q" value={question} minLength={3} maxLength={500} required onChange={(e) => setQuestion(e.target.value)} />
                <button disabled={!!busy}>{ai && <Core small working />}{busy === "agent" ? "Checking" : "Start check"}</button>
              </div>
              <div className="tabs"><span>Or choose:</span>{examples.map((q) => <button key={q} type="button" className="quiet" disabled={!!busy} aria-pressed={q === question} onClick={() => setQuestion(q)}>{q}</button>)}</div>
              </>}
              {flow === "contract" && status?.mode === "model" && <p className="lead">Each check uses part of the AI model's daily limit. Your last results are replaced only when a new check finishes.</p>}
            </form>
            {busy !== "agent" && report && <p className="lead">{report.flow === "invoice"
              ? <>Last check, invoice only: {report.found ? `${report.found} ${report.found === 1 ? "problem" : "problems"} found.` : "no wrong sum or tax was found."}{report.leads > (report.found ?? 0) && " Results from earlier checks are kept."}</>
              : <>Last check: {report.confirmed} {report.confirmed === 1 ? "error" : "errors"} found.</>} <a href="#/findings">Review errors</a></p>}
            <Stages events={trace} running={busy === "agent"} ai={checking} />
            <Trace events={trace} running={busy === "agent"} ai={checking} />
          </section>
        ) : !report && ["dashboard", "findings"].includes(here) ? (
          <section className="blank">
            <Core working={ai} />
            <h1>{busy === "agent" ? ai ? "The AI is checking your payments" : "Your payments are being checked" : "Your files are ready to check"}</h1>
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
          <AiOps events={trace} running={busy === "agent"} status={status} files={files} mode={busy === "agent" ? status.model || "offline" : report?.mode} />
        ) : here === "activity" ? <Activity /> : report && status ? (
          <Dashboard report={report} files={files} running={busy === "agent"} agents={checking ? atWork(trace) : new Set()} />
        ) : null}
      </main>
      </div>
    </div>
  );
}
