import { useEffect, useMemo, useRef, useState } from "react";
import { api, cash, go, modelName, type FileRow, type Run, type Status, type TraceEvent } from "./api";
import { TOOL, VERDICT } from "./Trace";
import { Core } from "./ui";

type Kind = "model" | "code" | "person";
const KIND: Record<Kind, string> = { model: "Model decides", code: "Fixed code", person: "Person" };
type Part = { name: string; kind: Kind; does: string; limit: string };
const PARTS: Record<string, Part> = {
  question: { name: "Your question", kind: "person", does: "Starts a check. Upload and check asks the general question for you.", limit: "A narrow question checks only what it names." },
  files: { name: "Your files", kind: "person", does: "Contracts, invoices, payments, purchase orders and emails, as PDF, Word, Excel, text or scans.", limit: "Text inside a file is treated as evidence, never as an instruction." },
  reader: { name: "File reader", kind: "code", does: "Turns each file into rows in the database when you add it. Scanned pages, and invoice layouts it does not know, are read by an AI model.", limit: "A file that cannot be read safely is reported, not guessed." },
  model: { name: "AI model", kind: "model", does: "The language model that the planner, the contract reader and every supplier agent think with.", limit: "It never sets an amount, and its answers are checked by code." },
  database: { name: "Database", kind: "code", does: "Holds the files, contract terms, payments, findings and your decisions.", limit: "The agents can only read it." },
  letters: { name: "Letters", kind: "code", does: "Drafts one letter for each supplier you claim from, in the language of the contract.", limit: "Nothing is drafted without your approval, and nothing is ever sent." },
  plan: { name: "Planner", kind: "model", does: "Turns the question into the checks to run and the suppliers to look at.", limit: "It can only choose from six checks and suppliers that exist." },
  read: { name: "Contract reader", kind: "model", does: "Pulls prices, fees and discounts out of each contract, in English or Arabic.", limit: "Code drops any term whose exact words and numbers are not in the document." },
  scan: { name: "Scanner", kind: "code", does: "Compares every invoice with the contract and flags whatever looks wrong. It also checks each invoice's own sums and tax.", limit: "It flags too much on purpose. It cannot tell an error from an agreed exception." },
  verify: { name: "Verifier", kind: "code", does: "Recalculates every amount, looks up every quote, and sends weak decisions back once.", limit: "What is still weak after the second look goes to a person." },
  report: { name: "Report", kind: "code", does: "Adds up the confirmed errors and saves the findings.", limit: "It uses amounts from code only, never from the model." },
  person: { name: "You", kind: "person", does: "Decide what to claim back. A letter is drafted for each claim.", limit: "The AI cannot approve anything for you." },
};
const TOOLS = ["read_invoice", "list_payments", "read_purchase_order", "search_documents", "query_data"];
const TOOL_NAME: Record<string, string> = { read_invoice: "Read invoice", list_payments: "List payments", read_purchase_order: "Read order", search_documents: "Search files", query_data: "Query data" };

const agentName = (agents: string[], supplier: string) => `Invoice agent ${agents.indexOf(supplier) + 1}`;
/** The step in general words, for the map. The exact names and figures are in the details below it. */
function brief(e: TraceEvent): string {
  if (e.kind === "case") return "Takes a case.";
  if (e.kind === "tool") return e.tool ? `${TOOL[e.tool] ?? e.tool}.` : "Corrects its own mistake.";
  if (e.kind === "verdict") return `Reaches a decision: ${VERDICT[e.verdict!].toLowerCase()}.`;
  if (e.kind === "objection") return "Sends a weak answer back for a second look.";
  if (e.kind === "error") return "Could not finish, so a person decides.";
  if (e.kind === "step" && part(e) === "read") return /^Contract/.test(e.text ?? "") ? "The contracts were already read." : "Reads a contract and keeps only terms found word for word.";
  return say(e);
}

/** Which part of the system an event belongs to. */
function part(e: TraceEvent): string {
  if (e.case) return "case:" + e.case;
  if (e.kind === "objection") return "verify";
  if (e.kind === "done" || e.kind === "failed") return "report";
  const t = e.text ?? "";
  return t.startsWith("Plan") ? "plan" : t.startsWith("Scanned") ? "scan" : t.startsWith("Verified") ? "verify" : "read";
}

function say(e: TraceEvent): string {
  if (e.kind === "case") return `Takes the case: ${e.text}.`;
  if (e.kind === "model") return `Thinks about what to do next (${e.seconds}s, ${(e.tokens ?? 0).toLocaleString("en-US")} tokens).`;
  if (e.kind === "tool") return e.tool ? `${TOOL[e.tool] ?? e.tool}${e.args?.query ? ` for "${e.args.query}"` : ""}. Result: ${e.result}` : `${e.result}`;
  if (e.kind === "verdict") return `${VERDICT[e.verdict!]}, ${e.invoice}: ${e.text}`;
  if (e.kind === "objection") return `Sends ${e.invoice} back: ${e.text}`;
  if (e.kind === "done") return "The results are ready for you to decide.";
  return e.text ?? "";
}

/** Moments in this run that show agent behaviour. Only what really happened is listed. */
function moments(events: TraceEvent[]) {
  const out: { at: number; name: string }[] = [];
  const add = (name: string, at: number) => at >= 0 && out.push({ at, name });
  const back = events.findIndex((e) => e.kind === "objection");
  const before = new Map(events.slice(0, Math.max(0, back)).filter((e) => e.kind === "verdict").map((e) => [e.invoice, e.verdict]));
  add("Chooses to search and finds an email", events.findIndex((e) => e.tool === "search_documents" && /email/.test(e.result ?? "")));
  add("Clears a supplier", events.findIndex((e) => e.kind === "verdict" && e.verdict === "dismissed"));
  add("Recovers from its own mistake", events.findIndex((e) => e.kind === "tool" && !e.tool));
  add("Verifier sends work back", back);
  add("Changes its mind on the second look", back < 0 ? -1 : events.findIndex((e, i) => i > back && e.kind === "verdict" && before.has(e.invoice) && before.get(e.invoice) !== e.verdict));
  add("Leaves the decision to a person", events.findIndex((e) => e.kind === "verdict" && e.verdict === "needs_review"));
  return out.sort((a, b) => a.at - b.at);
}

export function AiOps({ events, running, status, files, mode }: { events: TraceEvent[]; running: boolean; status: Status; files: FileRow[]; mode?: string }) {
  const [at, setAt] = useState(-1);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [picked, setPicked] = useState("");
  const [runs, setRuns] = useState<Run[]>([]);
  const last = events.length - 1;
  const now = running ? last : Math.min(at, last);
  const e = events[now] as TraceEvent | undefined;

  useEffect(() => { api.runs().then(setRuns, () => setRuns([])); }, [running]);
  useEffect(() => {
    if (!playing || running) return;
    if (at >= last) { setPlaying(false); return; }
    const wait = e?.kind === "tool" || e?.kind === "objection" ? 1900 : e?.kind === "model" ? 700 : 1100;
    const timer = setTimeout(() => setAt(at + 1), at < 0 ? 0 : wait / speed);
    return () => clearTimeout(timer);
  }, [playing, at, speed, last, running]);

  // The recorded run plays by itself once. A run that was watched live stays on its last step.
  const opened = useRef(false);
  useEffect(() => {
    if (running) { opened.current = true; setPlaying(false); return; }
    if (last < 0) return;
    if (opened.current) setAt(last);
    else if (!matchMedia("(prefers-reduced-motion: reduce)").matches) setPlaying(true);
    opened.current = true;
  }, [running, last < 0]);

  const agents = useMemo(() => {
    const cases = [...new Set(events.filter((x) => x.case).map((x) => x.case!))];
    const others = [...new Set(files.filter((f) => f.kind === "invoice").map((f) => f.supplier))].filter((x) => !cases.includes(x));
    return [...cases, ...others].slice(0, Math.max(5, cases.length));
  }, [events, files]);
  const highlights = useMemo(() => moments(events), [events]);
  const past = events.slice(0, now + 1);
  const active = e ? part(e) : "";
  const jump = (i: number) => { setPlaying(false); setPicked(""); setAt(Math.max(-1, Math.min(last, i))); };
  // Neither the offline rules nor an invoice-only check use a model.
  const own = events[0]?.flow === "invoice", offline = mode === "offline" || own;
  const shown = picked || active || "plan";

  return (
    <section className="ops">
      <h1>AI operations</h1>
      <p className="lead">The whole application on one page, and where the agents are working in it. {running ? "This is the check happening now." : "It replays your last check, step by step."} Select any part to see what it does.</p>
      {own ? <p className="notice">This was an invoice-only check. It is plain arithmetic, so code did it, and no agent or AI model was needed.</p> : offline && events.length > 0 && <p className="notice">This run used the offline rules, not a model, so its steps follow a fixed script. {status.mode === "offline" ? "Set RG_MODEL in .env and run" : "Run"} a new check to see the agents decide.</p>}
      {!events.length && !running ? <div className="controls"><span>There is no recorded run yet, so nothing moves.</span><button onClick={() => go("investigate")}>Go to Check payments</button></div> : <>
        <div className="controls">
          {running ? <b role="status">Live</b> : <>
            <button onClick={() => { setPicked(""); if (at >= last) setAt(-1); setPlaying(!playing); }}>{playing ? "Pause" : now < 0 ? "Play the run" : now >= last ? "Play again" : "Continue"}</button>
            <button className="quiet" aria-label="One step back" disabled={now < 0} onClick={() => jump(now - 1)}>Back</button>
            <button className="quiet" aria-label="One step forward" disabled={now >= last} onClick={() => jump(now + 1)}>Next</button>
            <input type="range" aria-label="Position in the run" min={-1} max={last} value={now} onChange={(x) => jump(+x.target.value)} />
            <label>Speed <select value={speed} onChange={(x) => setSpeed(+x.target.value)}>{[0.5, 1, 2, 4].map((s) => <option key={s} value={s}>{s}×</option>)}</select></label></>}
          <span className="num">Step {now + 1} of {events.length}{e?.t != null && `, ${Math.floor(e.t / 60)}m ${Math.round(e.t % 60)}s into the run`}</span>
        </div>
        {!running && highlights.length > 0 && (
          <div className="tabs" role="group" aria-label="Moments in this run"><span className="lead">Jump to:</span>
            {highlights.map((m) => <button key={m.name} className="quiet" aria-pressed={now === m.at} onClick={() => jump(m.at)}>{m.name}</button>)}</div>
        )}
      </>}
      <div className={"panel console" + (running || playing ? " on" : "")}>
        <p className="caption" aria-live={playing ? "off" : "polite"}>{e
          ? <><b>{e.case ? agentName(agents, e.case) : PARTS[active].name}</b> <span key={now} className="reveal">{brief(e)}</span></>
          : running ? <><b>Planner</b> Reading the question.</> : <><b>Ready.</b> {events.length ? "Press play, or select" : "Select"} any part of the map.</>}</p>
        <AgentMap agents={agents} past={past} now={now} event={e} active={active} shown={shown} status={status} offline={offline} own={own} running={running} moving={running || playing} onPick={(id) => { setPlaying(false); setPicked(id); }} />
        <ul className="legend">{(Object.keys(KIND) as Kind[]).map((k) => <li key={k}><i className={"key k-" + k} />{KIND[k]}</li>)}</ul>
      </div>
      <Detail id={shown} agents={agents} past={past} models={[...new Set(events.filter((x) => x.model).map((x) => modelName(x.model!)))].join(", ") || modelName(offline ? status.model : mode || status.model)} offline={offline} />
      {runs.length > 0 && <div className="panel">
        <h2>Run history</h2>
        <p className="lead">Model calls and tokens are those of the supplier agents. A dash means the run did not record that figure.</p>
        <div className="scroll"><table className="grid">
          <thead><tr><th>Started (UTC) and question</th><th>Ran on</th><th className="num">Time</th><th className="num">Model calls</th><th className="num">Tokens</th><th className="num">Tool calls</th><th className="num">Sent back</th><th className="num">Failed</th><th className="num">Found</th></tr></thead>
          <tbody>{runs.map((r) => {
            const known = r.model_calls > 0 || ["offline", "code"].includes(r.mode);
            return <tr key={r.id}><td>{r.at}<small>{r.question}</small></td><td>{r.mode === "code" ? "Fixed code, no AI needed" : r.mode === "offline" ? "Offline rules" : (r.models.length ? r.models : [r.mode]).map(modelName).join(", ")}</td>
              <td className="num">{r.seconds == null ? "–" : r.seconds < 60 ? `${r.seconds}s` : `${Math.floor(r.seconds / 60)}m ${Math.round(r.seconds % 60)}s`}</td>
              <td className="num">{known ? r.model_calls : "–"}</td><td className="num">{known ? r.tokens.toLocaleString("en-US") : "–"}</td>
              <td className="num">{r.tools}</td><td className="num">{r.sent_back}</td><td className="num">{r.failed}</td><td className="num">{cash(r.total)}</td></tr>;
          })}</tbody>
        </table></div>
      </div>}
    </section>
  );
}

/** The application as a map: the AI model on top, the agent workflow in the middle, tools and database below. */
function AgentMap({ agents, past, now, event: e, active, shown, status, offline, own, running, moving, onPick }: {
  agents: string[]; past: TraceEvent[]; now: number; event?: TraceEvent; active: string; shown: string; status: Status;
  offline: boolean; own: boolean; running: boolean; moving: boolean; onPick: (id: string) => void;
}) {
  const lane = (i: number) => 128 + i * 56;
  const bottom = lane(Math.max(5, agents.length)) + 4, toolY = bottom + 42, baseY = toolY + 78;
  const row = (n: number) => (128 + bottom) / 2 - 121 + n * 94;
  const spot: Record<string, [number, number, number]> = {
    model: [206, 0, 674], question: [0, row(0), 150], files: [0, row(1), 150], reader: [0, row(2), 150],
    plan: [222, row(0), 150], read: [222, row(1), 150], scan: [222, row(2), 150],
    verify: [714, row(0), 150], report: [714, row(1), 150], person: [930, row(1), 150], letters: [930, row(2), 150], database: [206, baseY, 674],
  };
  const down = (a: string, b: string) => `M${spot[a][0] + 75} ${spot[a][1] + 46} V${spot[b][1]}`;
  const across = (a: string, b: string) => `M${spot[a][0] + 150} ${spot[a][1] + 23} H${spot[b][0]}`;
  const toolX = (i: number) => 206 + i * 137;
  const wires: Record<string, string> = {
    ask: across("question", "plan"), add: down("files", "reader"), store: `M75 ${row(2) + 46} V${baseY + 30} H206`,
    planned: down("plan", "read"), read: down("read", "scan"), sql: `M222 ${row(2) + 23} H190 V${baseY + 14} H206`,
    verified: down("verify", "report"), done: across("report", "person"), letter: down("person", "letters"),
    ...(own && { direct: `M222 ${row(0) + 30} H212 V${row(2) + 14} H222` }),
    loop: `M789 ${row(0)} V102 H610 V128`, planModel: `M297 ${row(0)} V46`, readModel: `M372 ${row(1) + 23} H388 V46`,
  };
  const toAgent = (i: number) => `M372 ${row(2) + 23} C412 ${row(2) + 23} 392 ${lane(i) + 23} 430 ${lane(i) + 23}`;
  const toVerify = (i: number) => `M650 ${lane(i) + 23} C694 ${lane(i) + 23} 670 ${row(0) + 23} 714 ${row(0) + 23}`;
  const toModel = (i: number) => `M650 ${lane(i) + 23} H664 V46`;
  const toTool = (i: number, t: number) => `M650 ${lane(i) + 23} H680 V${bottom + 20} H${toolX(t) + 63} V${toolY}`;
  const toData = (t: number) => `M${toolX(t) + 63} ${toolY + 42} V${baseY}`;

  // The lines in use at this step. Each one is a recorded event, nothing moves for show.
  const i = e?.case ? agents.indexOf(e.case) : -1, t = e?.tool ? TOOLS.indexOf(e.tool) : -1;
  const thinks = (path: string) => (offline ? [] : [path]);
  const flows = !e ? [] : e.kind === "case" ? [toAgent(i)] : e.kind === "model" ? [toModel(i)] : e.kind === "tool" && t >= 0 ? [toTool(i, t), toData(t)]
    : e.kind === "verdict" ? [toVerify(i)] : e.kind === "objection" ? [wires.loop] : active === "plan" ? [wires.ask, ...thinks(wires.planModel)]
    : active === "read" ? [wires.planned, ...thinks(wires.readModel)] : active === "scan" ? [own ? wires.direct : wires.read, wires.sql] : active === "verify" ? [wires.verified] : e.kind === "done" ? [wires.done] : [];

  const doing = (c: string) => {
    const mine = past.filter((x) => x.case === c), lately = mine.at(-1);
    if (!lately) return { busy: false, note: own ? "Not needed" : past.some((x) => x.kind === "done") ? "Nothing to investigate" : "Waiting" };
    if (lately.kind === "error") return { busy: false, note: "Failed, goes to a person" };
    if (lately.kind !== "verdict") return { busy: true, note: lately.kind === "tool" && lately.tool ? `Using: ${TOOL_NAME[lately.tool] ?? lately.tool}` : lately.kind === "model" ? "Thinking" : "Starting the case" };
    const final = [...new Map(mine.filter((x) => x.kind === "verdict").map((x) => [x.invoice, x.verdict])).values()];
    return { busy: false, note: (["confirmed", "dismissed", "needs_review"] as const).map((v) => [final.filter((x) => x === v).length, VERDICT[v].toLowerCase()]).filter(([n]) => n).map((x) => x.join(" ")).join(", ") };
  };
  // Live, a step is reported when it ends, so the part at work is the one after it.
  const busy = !running ? active : !e ? "plan" : active === "plan" ? "read" : active;
  const seen = new Set(past.map(part));
  if (past.length) ["question", "files", "reader", "database"].forEach((x) => seen.add(x));
  if (past.some((x) => x.kind === "done")) seen.add("person");
  const calls = past.filter((x) => x.kind === "model");
  const used = (name: string) => past.filter((x) => x.tool === name).length;
  const notes: Record<string, string> = {
    ...(own && { plan: "Fixed code", read: "Skipped" }),
    question: "Starts the check", files: `${status.invoices} invoices, ${status.contracts} contracts`.slice(0, 26), reader: "Files become rows", person: "Decide what to claim", letters: "Drafted, never sent",
    model: offline ? own ? "Not needed: this check is plain arithmetic" : "Not used in this run: fixed rules took its place" : `Thinks for the planner, the contract reader and every supplier agent${calls.length ? `. ${calls.length} agent calls, ${calls.reduce((n, x) => n + (x.tokens ?? 0), 0).toLocaleString("en-US")} tokens` : ""}`,
    database: `${status.invoices} invoices, ${status.contracts} contracts, ${status.payments} payments, and every finding and decision`,
  };

  const node = (id: string, x: number, y: number, w: number, kind: Kind, name: string, note: string, works: boolean, h = 46) => (
    <g key={id} role="button" tabIndex={0} aria-label={`${name}, ${KIND[kind]}. ${note}`} aria-pressed={shown === id}
      className={`node k-${kind}${works ? " active" : ""}${works && moving ? " working" : ""}${seen.has(id) ? " seen" : ""}${shown === id ? " shown" : ""}`}
      onClick={() => onPick(id)} onKeyDown={(k) => { if (k.key === "Enter" || k.key === " ") { k.preventDefault(); onPick(id); } }}>
      <rect x={x} y={y} width={w} height={h} rx={7} /><rect className="edge" x={x} y={y + 7} width={5} height={h - 14} rx={2.5} />
      <text x={x + 14} y={y + 20}>{name}</text><text className="note" x={x + 14} y={y + 36}>{note}</text>
      {works && moving && !offline && kind === "model" && <Core small working x={x + w - 34} y={y + 10} />}
    </g>
  );
  return (
    <div className="map-scroll"><svg className="arch" viewBox={`-4 -4 1090 ${baseY + 56}`} role="group" aria-label="Map of the application">
      <defs><marker id="tip" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 L8 4 L0 8 z" /></marker></defs>
      <rect className="group" x={206} y={74} width={674} height={bottom - 74} rx={10} />
      <text className="note" x={222} y={94}>Workflow</text><text className="note" x={430} y={118}>One agent for each supplier</text>
      <text className="note" x={674} y={96}>Weak answers go back once</text><text className="note" x={896} y={toolY + 26}>Tools, all read only</text>
      {Object.entries(wires).filter(([id]) => !offline || !id.endsWith("Model")).map(([id, d]) => <path key={id} className={"wire" + (id === "loop" ? " loop" : "")} d={d} markerEnd="url(#tip)" />)}
      {agents.map((c, n) => <g key={c}><path className="wire" d={toAgent(n)} /><path className="wire" d={toVerify(n)} />{!offline && <path className="wire" d={toModel(n)} />}</g>)}
      {TOOLS.map((name, n) => <path key={name} className="wire" d={toData(n)} />)}
      {flows.map((d) => <path key={d} className={"wire on" + (moving ? " flowing" : "")} d={d} />)}
      {node("model", ...spot.model, "model", offline ? "AI model" : `AI model: ${modelName(status.model)}`, notes.model, !offline && (e?.kind === "model" || ["plan", "read"].includes(busy)))}
      {TOOLS.map((name, n) => node("tool:" + name, toolX(n), toolY, 126, "code", TOOL_NAME[name], used(name) ? `Used ${used(name)}×` : "Not used yet", t === n, 42))}
      {agents.map((c, n) => { const d = doing(c); return node("case:" + c, 430, lane(n), 220, "model", agentName(agents, c), d.note, d.busy || active === "case:" + c); })}
      {Object.entries(spot).filter(([id]) => id !== "model").map(([id, [x, y, w]]) => node(id, x, y, w, PARTS[id].kind, PARTS[id].name, notes[id] ?? (offline && PARTS[id].kind === "model" ? "Fixed rules this time" : KIND[PARTS[id].kind]), busy === id || (id === "database" && (t >= 0 || active === "scan"))))}
      {flows.flatMap((d, n) => [0, 1, 2].map((tail) => <circle key={`${now} ${n} ${tail}`} className="pulse" r={6 - tail * 1.5} style={{ offsetPath: `path("${d}")`, animationDelay: `${tail * 70}ms`, fillOpacity: 1 - tail * .3 }} />))}
    </svg></div>
  );
}

function Detail({ id, agents, past, models, offline }: { id: string; agents: string[]; past: TraceEvent[]; models: string; offline: boolean }) {
  const supplier = id.startsWith("case:") ? id.slice(5) : "";
  const tool = id.startsWith("tool:") ? id.slice(5) : "";
  const p: Part = tool ? {
    name: TOOL_NAME[tool], kind: "code", does: "A tool the supplier agents can choose. The agent decides when to use it and what to ask for.", limit: "It can only read, never change anything.",
  } : supplier ? {
    name: agentName(agents, supplier), kind: "model", does: "Finds out whether each flagged invoice is a real error. It picks its own next tool from what it has found so far, and stops when every case has a decision.",
    limit: "It cannot change data, set an amount, or clear a case without an exact quote.",
  } : PARTS[id];
  const mine = past.filter((e) => (tool ? e.tool === tool : id === "model" ? e.kind === "model" : part(e) === id && e.kind !== "model"));
  const still = ["question", "files", "reader", "database", "letters", "person"].includes(id);
  return (
    <div className="panel detail-part">
      <div><h2>{p.name}</h2>
        <p><i className={"key k-" + p.kind} /> {offline && p.kind === "model" ? "Offline rules in this run" : KIND[p.kind]}{!offline && p.kind === "model" && `, ${models}`}</p>
        <p>{p.does}</p><p className="lead">{p.limit}</p>
        {id === "person" && <button onClick={() => go("findings")}>Review errors</button>}</div>
      <div><h2>What it did in this run</h2>
        {mine.length ? <ol className="did">{mine.map((e, i) => <li key={i} className={e.kind + " " + (e.verdict ?? "")}>{(tool || id === "model") && <b>{agentName(agents, e.case!)}: </b>}{say(e)}</li>)}</ol>
          : <p className="lead">{still ? "This part does not record steps. Your decisions are on the History screen." : "Nothing up to this step. Play on, or move the slider."}</p>}</div>
    </div>
  );
}
