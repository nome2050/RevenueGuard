import { useEffect, useRef, useState } from "react";
import { api, canDecide, cash, CLAIM, findingPath, go, modelName, waiting, type Claim, type Decide, type Settings as SmtpSettings, type FileRow, type Flow, type Letter, type Queue, type Report, type Status, type TraceEvent } from "./api";
import { Activity } from "./Activity";
import { AiOps } from "./AiOps";
import { Dashboard } from "./Dashboard";
import { Documents } from "./Documents";
import { FindingPage } from "./Findings";
import { QueuePanel } from "./Queue";
import { Review } from "./Review";
import { Claims } from "./Claims";
import { Settings } from "./Settings";
import { SignOut } from "./Login";
import { FilesStep, CheckStep } from "./Steps";
import { atWork } from "./Trace";
import { StepBar } from "./StepBar";
import { landing, STEPS, stepOf, type Step } from "./story";
import { Core, Icon, Search, Toast, useTheme, type Note } from "./ui";

const RECONCILE = "Reconcile each invoice with itself";
const DEFAULT_QUESTION = "Are we losing money anywhere in our supplier payments?";
// The step bar tells the story. The sidebar shows every page at once: the first group is the job, the second is there to look things up.
const SIDE = [
  [["dashboard", "Invoices"], ["findings", "Review errors"], ["claim", "Claims"], ["check", "Check payments"]],
  [["aiops", "AIOps"], ["activity", "History"], ["settings", "Settings"]],
];
const ICON: Record<string, string> = { claim: "letters", check: "investigate" };
const PAGES = [...STEPS, ...SIDE.flat(), ["documents", "File viewer"]]; // the viewer has no menu entry, invoices link to it
// Old addresses, now served by a step.
const MOVED: Record<string, string> = { investigate: "check", letters: "claim" };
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
  const [claims, setClaims] = useState<Claim[]>([]);
  const [smtp, setSmtp] = useState<SmtpSettings | null>(null);
  const [queue, setQueue] = useState<Queue | null>(null);
  const [question, setQuestion] = useState(DEFAULT_QUESTION);
  const [flow, setFlow] = useState<Flow>("contract");
  const [ready, setReady] = useState(false);
  const [theme, setTheme] = useTheme();
  const [reading, setReading] = useState(false);
  const [scans, setScans] = useState(false);
  const [error, setError] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [searching, setSearching] = useState(false);
  const [dragging, setDragging] = useState(false);

  const refresh = async () => {
    const [r, l, f, c, s] = await Promise.all([api.report(), api.letters(), api.files(), api.claims(), api.settings()]);
    setClaims(c);
    setSmtp(s);
    setReport(r);
    setLetters(l);
    setFiles(f);
  };
  const guard = async (work: () => Promise<void>) => {
    setReading(true);
    setError("");
    try {
      await work();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setReading(false);
    }
  };
  useEffect(() => {
    guard(async () => {
      setStatus(await api.status());
      await refresh();
      setReady(true);
    });
  }, []);

  // The server runs the checks. Ask every second while there is one, else every 10 s: a schedule or another tab may start one.
  const active = !!queue?.current || !!queue?.waiting.length;
  useEffect(() => {
    const ask = () => api.queue().then(setQueue, () => {});
    ask();
    const timer = setInterval(ask, active ? 1000 : 10_000);
    return () => clearInterval(timer);
  }, [active]);
  // A check ended: show its results, or why there are none.
  const ended = useRef<number | null>(null);
  useEffect(() => {
    if (!queue) return;
    const before = ended.current, last = queue.last;
    ended.current = last?.id ?? 0;
    if (!last || before === null || before === last.id) return;
    if (last.state === "failed") setError(last.error);
    if (last.state === "stopped") setNote({ text: "The check was stopped. Your last results are unchanged." });
    Promise.all([api.status().then(setStatus), refresh()]).catch((e: Error) => setError(e.message));
  }, [queue]);
  const job = queue?.current, trace: TraceEvent[] = job?.events ?? (active ? [] : report?.trace ?? []);
  const busy = reading ? "files" : active ? "agent" : "";

  const loadFiles = (work: () => Promise<Status>) =>
    guard(async () => {
      setScans(false);
      setStatus(await work());
      await refresh();
    });
  /** Pictures are read by the vision model. PDFs may be too, but only the server knows that. */
  const upload = (list: FileList) => {
    setScans(!!status?.vision && [...list].some((f) => /\.(png|jpe?g|jfif|webp|bmp|gif|tiff?)$/i.test(f.name)));
    return api.upload(list);
  };
  /** Starts a check, or puts it in the queue behind the running one. */
  const investigate = () => {
    setError("");
    return api.enqueue(flow === "invoice" ? RECONCILE : question, flow).then((q) => {
      const known = [queue?.current, ...(queue?.waiting ?? [])].map((j) => j?.id);
      if (active && [q.current, ...q.waiting].every((j) => !j || known.includes(j.id))) setNote({ text: "That check is already running or waiting." });
      setQueue(q);
    }, (e: Error) => setError(e.message));
  };
  const stop = (id: number) => api.stop(id).then(setQueue, (e: Error) => setError(e.message));
  const save = async (ids: string[], decision: "approved" | "rejected" | "open") => {
    const r = await api.decide(ids, decision);
    setReport(r);
    setLetters(await api.letters());
    setClaims(await api.claims());
    return r;
  };
  const decide: Decide = async (ids, decision) => {
    const before = (report?.findings ?? []).filter((f) => ids.includes(f.id));
    // With automatic sending a claim emails the supplier at once, and an email cannot be taken back
    if (decision === "approved" && smtp?.send_mode === "auto"
      && !confirm(`Automatic sending is on: claiming ${before.length === 1 ? "this case" : `${before.length} cases`} emails the supplier now. Once sent it cannot be taken back. Claim and send?`)) return false;
    const fail = (e: Error) => setError(e.message);
    setError("");
    try {
      const r = await save(ids, decision);
      if (r.email_error) setError(`The decision is saved, but the email was not sent: ${r.email_error}`);
      const what = before.length === 1 ? `${before[0].invoice_no}, ${cash(before[0].amount, before[0].currency)}` : `${before.length} cases`;
      setNote({
        text: decision === "approved" ? `Claiming back ${what}. ${r.email_held?.length ? r.email_held.join(" ") : r.emailed && !r.email_error ? "The email to the supplier was sent." : "The email is drafted."}` : decision === "rejected" ? `Not claiming ${what}.` : `Decision removed for ${what}.`,
        // Automatic sending may have emailed it: a sent claim can only move on from the Claims screen
        undo: decision === "open" || r.emailed ? undefined : async () => {
          try { for (const f of before) await save([f.id], f.decision ?? "open"); } catch (e) { fail(e as Error); }
        },
      });
      return true;
    } catch (e) {
      fail(e as Error);
      return false;
    }
  };
  // Errors are shown at the top of the page: bring them into view, wherever the button was
  useEffect(() => { if (error) window.scrollTo(0, 0); }, [error]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setSearching(true); }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);
  const findings = report?.findings ?? [];
  // Old addresses move to their step, and an empty or unknown one opens the step where the person left off.
  useEffect(() => {
    if (!ready || !status) return;
    const first = waiting(findings)[0];
    if (!status.invoices && !["files", "documents", "aiops", "activity", "settings"].includes(page)) go("files");
    else if (MOVED[page]) go(MOVED[page] + (item ? "/" + encodeURIComponent(item) : ""));
    else if (page === "findings" && item) go("decide/" + encodeURIComponent(item));
    else if (!PAGES.some(([id]) => id === page)) go(landing({ invoices: status.invoices, checked: !!report, firstWaiting: first?.id }));
    else if (page === "decide" && !findings.some((f) => f.id === item)) {
      const next = first ?? findings.find(canDecide);
      go(next ? findingPath(next) : report ? "claim" : "check");
    }
  }, [ready, page, item, status, report]);
  const here = PAGES.some(([id]) => id === page) ? page : "";
  // True only while a model is used, so the AI icon never moves for fixed code or the offline rules.
  const checking = job?.flow === "contract" && status?.mode === "model", ai = checking || (busy === "files" && scans);
  const empty = !!status && !status.invoices;
  const reached: Step[] = ["files", ...(status?.invoices ? ["check" as const] : []), ...(findings.length ? ["decide" as const] : []), ...(report ? ["claim" as const] : [])];
  const badge: Record<string, number> = { findings: waiting(findings).length, claim: letters.length + claims.filter((c) => c.overdue).length };
  const cases = findings.filter(canDecide);
  const commands = [
    ...[["files", "Add files"], ...SIDE.flat()].map(([id, name]) => ({ name, hint: "Screen", path: id })),
    ...findings.map((f) => ({ name: `${f.invoice_no}, ${f.supplier}`, hint: canDecide(f) ? `${cash(f.amount, f.currency)} to decide or claim` : "Looked wrong, but is correct", path: findingPath(f) })),
    ...files.map((f) => ({ name: f.name, hint: f.supplier || "File", path: "documents/" + encodeURIComponent(f.name) })),
  ];
  const drop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const list = e.dataTransfer.files;
    if (list.length && busy) setError("Files cannot be added while a check runs or other files are read. Wait until it ends, or stop the check, then add them again.");
    else if (list.length) loadFiles(() => upload(list));
  };

  return (
    <div className="shell" onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDragging(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false); }} onDrop={drop}>
      {dragging && <div className="dropzone"><p><Icon name="upload" />Drop your files to add them</p></div>}
      {note && <Toast note={note} onClose={() => setNote(null)} />}
      {searching && <Search commands={commands} onClose={() => setSearching(false)} />}
      <nav className="side" aria-label="Main">
        <a className="brand" href="#/"><svg viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="7" /><path d="M8 17l5 5 11-13" /></svg>RevenueGuard</a>
        {SIDE.map((group, i) => (
          <ul key={i}>
            {group.map(([id, name]) => (
              <li key={id}><a href={"#/" + id} aria-current={here === id || (id === "findings" && here === "decide") || (id === "dashboard" && here === "documents") ? "page" : undefined}>
                <Icon name={ICON[id] ?? id} />{name}{!!badge[id] && <span className="count">{badge[id]}</span>}{(checking ? ["check", "aiops"].includes(id) : ai && id === "dashboard") && <Core small working />}
              </a></li>
            ))}
          </ul>
        ))}
        <div className="theme-switch" role="group" aria-label="Theme">
          {([["light", "sun"], ["dark", "moon"], ["system", "monitor"]] as const).map(([mode, icon]) => (
            <button key={mode} aria-pressed={theme.mode === mode} title={mode === "system" ? "Match my computer" : `${mode[0].toUpperCase()}${mode.slice(1)} theme`} onClick={() => setTheme({ ...theme, mode })}><Icon name={icon} /></button>
          ))}
        </div>
        <SignOut />
        {status && (
          <p className={"engine" + (status.model ? " live" : "")} title={status.vision ? `Scans are read by ${modelName(status.vision)}` : "Scans cannot be read"}><Core working={ai} />{status.model ? <>AI model<b>{modelName(status.model)}</b></> : <>Offline rules<b>No AI model</b></>}</p>
        )}
      </nav>

      <div className="page-area">
      <header className={"bar-top" + (busy ? " busy" : "")}>
        <StepBar at={stepOf(here)} reached={reached} note={here === "decide" && cases.some((f) => f.id === item) ? `${cases.findIndex((f) => f.id === item) + 1} of ${cases.length}` : undefined} />
        <button className="find" onClick={() => setSearching(true)} aria-label="Search"><Icon name="findings" /><span>Search</span><kbd>Ctrl K</kbd></button>
        <input ref={picker} type="file" multiple hidden aria-label="Files to add" accept=".pdf,.docx,.txt,.csv,.xlsx,.html,.htm,.xml,.png,.jpg,.jpeg,.jfif,.webp,.bmp,.gif,.tif,.tiff,.zip"
          onChange={(e) => { const f = e.target.files; if (f?.length) loadFiles(() => upload(f)).then(() => { e.target.value = ""; }); }} />
      </header>
      <main>
        {busy === "files" && <p role="status">{ai ? <><Core small working /> The AI is reading your scans.</> : "Reading files."}</p>}
        {queue && <QueuePanel queue={queue} model={status?.model ?? ""} onStop={stop} watch={!["check", "aiops"].includes(here)} />}
        {report?.stale && !busy && ["dashboard", "findings", "decide", "claim"].includes(here) && <p className="notice"><b>Files were added since the last full check.</b> The amounts and letters may be out of date. <a href="#/check">Check again</a></p>}
        {error && <p className="notice bad" role="alert">{error}</p>}
        {!!status?.problems?.length && (
          <details className="notice" open={status.problems.length < 4}><summary>{status.problems.length === 1 ? "1 file needs" : `${status.problems.length} files need`} attention</summary>
            <ul>{status.problems.map((p) => <li key={p}>{p}</li>)}</ul></details>
        )}

        {!ready ? null : here === "files" && status ? (
          <FilesStep status={status} busy={!!busy} reading={reading} flow={flow} setFlow={setFlow} onPick={() => picker.current?.click()}
            onSample={() => (empty || confirm("Replace your files, results and decisions with the sample data?")) && loadFiles(api.sample)}
            onNext={() => { go("check"); investigate(); }} />
        ) : here === "check" && status ? (
          <CheckStep trace={trace} running={busy === "agent"} stopping={job?.state === "stopping"} ai={checking} report={report} status={status} flow={flow} setFlow={setFlow} question={question} setQuestion={setQuestion}
            onStart={() => investigate()} onNext={() => go(landing({ invoices: status.invoices, checked: true, firstWaiting: waiting(findings)[0]?.id }))} />
        ) : !report && ["findings", "decide", "claim"].includes(here) ? (
          <section className="blank">
            <Core working={ai} />
            <h1>{busy === "agent" ? ai ? "The AI is checking your payments" : "Your payments are being checked" : "Your files are ready to check"}</h1>
            <p>{busy === "agent" ? "You can follow each step it takes." : "The AI will compare every invoice with its contract."}</p>
            <button onClick={() => { go("check"); if (!busy) investigate(); }}>{busy === "agent" ? "Watch it work" : "Start check"}</button>
          </section>
        ) : here === "decide" && findings.some((f) => f.id === item) ? (
          <FindingPage key={item} finding={findings.find((f) => f.id === item)!} findings={findings} files={files} onDecide={decide} onDone={() => go("claim")} />
        ) : here === "findings" && report ? (
          <Review findings={findings} files={files} claims={claims} onDecide={decide} />
        ) : here === "documents" ? (<>
          <Documents files={files} findings={findings} open={item} onChecked={refresh} />
        </>
        ) : here === "claim" ? (
          claims.length ? <Claims letters={letters} claims={claims} settings={smtp} onReload={async () => setClaims(await api.claims())}
            onSend={async (l, subject, body) => { setError(""); try { setClaims(await api.send(l.supplier, subject, body)); setLetters(await api.letters()); setNote({ text: `The email to ${l.to} was sent.` }); } catch (e) { setError((e as Error).message); } }}
            onStatus={async (ids, st, text, received) => { setError(""); try { setClaims(await api.claimStatus(ids, st, text, received)); setLetters(await api.letters()); setNote({ text: `${ids.length === 1 ? "The claim is" : `${ids.length} claims are`} now: ${CLAIM[st].toLowerCase()}.` }); return true; } catch (e) { setError((e as Error).message); return false; } }} /> : (
            <section className="blank step"><h1>You haven't chosen anything to claim yet</h1><p>Choose "Claim" on a case and an email to that supplier is drafted here. Nothing is sent until you say so.</p>
              <button onClick={() => { const next = waiting(findings)[0]; go(next ? findingPath(next) : "findings"); }}>{waiting(findings).length ? "Decide the cases →" : "See all cases"}</button></section>
          )
        ) : here === "aiops" && status ? (
          <AiOps waiting={queue?.waiting.length ?? 0} events={trace} running={busy === "agent"} status={status} files={files} mode={busy === "agent" ? status.model || "offline" : report?.mode} />
        ) : here === "settings" && status ? <Settings section={item ?? ""} theme={theme} setTheme={setTheme} status={status} busy={!!busy} onSaved={setSmtp}
            onSample={() => loadFiles(api.sample)} onClear={() => loadFiles(api.clear)} />
        : here === "activity" ? <Activity /> : here === "dashboard" && status ? (
          <Dashboard report={report} files={files} status={status} running={busy === "agent"} agents={checking ? atWork(trace) : new Set()} busy={!!busy} reading={reading} onUpload={() => picker.current?.click()} />
        ) : null}
      </main>
      </div>
    </div>
  );
}
