import { useEffect, useMemo, useState } from "react";
import { api, cash, go, modelName, type Run, type Status, type TraceEvent } from "./api";
import { TOOL, VERDICT } from "./Trace";

type Kind = "model" | "code" | "person";
const KIND: Record<Kind, string> = { model: "Model decides", code: "Fixed code", person: "Person" };
type Part = { name: string; kind: Kind; does: string; limit: string };
const PARTS: Record<string, Part> = {
  plan: { name: "Planner", kind: "model", does: "Turns the question into the checks to run and the suppliers to look at.", limit: "It can only choose from six checks and suppliers that exist." },
  read: { name: "Contract reader", kind: "model", does: "Pulls prices, fees and discounts out of each contract, in English or Arabic.", limit: "Code drops any term whose exact words and numbers are not in the document." },
  scan: { name: "Scanner", kind: "code", does: "Compares every invoice with the contract and flags whatever looks wrong. It also checks each invoice's own sums and tax.", limit: "It flags too much on purpose. It cannot tell an error from an agreed exception." },
  verify: { name: "Verifier", kind: "code", does: "Recalculates every amount, looks up every quote, and sends weak decisions back once.", limit: "What is still weak after the second look goes to a person." },
  report: { name: "Report", kind: "code", does: "Adds up the confirmed errors and saves the findings.", limit: "It uses amounts from code only, never from the model." },
  person: { name: "You", kind: "person", does: "Decide what to claim back. A letter is drafted for each claim.", limit: "Nothing is ever sent by the app." },
};
const TOOLS = ["read_invoice", "list_payments", "read_purchase_order", "search_documents", "query_data"];
const TOOL_NAME: Record<string, string> = { read_invoice: "Read invoice", list_payments: "List payments", read_purchase_order: "Read order", search_documents: "Search documents", query_data: "Query data" };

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

export function AiOps({ events, running, status, mode }: { events: TraceEvent[]; running: boolean; status: Status; mode?: string }) {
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

  const cases = useMemo(() => [...new Set(events.filter((x) => x.case).map((x) => x.case!))], [events]);
  const highlights = useMemo(() => moments(events), [events]);
  const past = events.slice(0, now + 1);
  const active = e ? part(e) : "";
  const jump = (i: number) => { setPlaying(false); setPicked(""); setAt(Math.max(-1, Math.min(last, i))); };
  const offline = mode === "offline";
  const shown = picked || active || "plan";

  return (
    <section className="ops">
      <h1>AI operations</h1>
      <p className="lead">This is how the AI reached its results: several agents, each with one job, replayed from {running ? "the run happening now" : "your last check"}. Select any part to see what it did.</p>
      {offline && <p className="notice">This run used the offline rules, not a model, so its steps follow a fixed script. {status.mode === "offline" ? "Set RG_MODEL in .env and run" : "Run"} a new check to see the agents decide.</p>}
      {!events.length ? (
        <div className="panel"><p>{running ? "Waiting for the first step." : "There is no recorded run yet."}</p>{!running && <div><button onClick={() => go("investigate")}>Go to Check payments</button></div>}</div>
      ) : <>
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
        <div className="panel">
          <p className="caption" aria-live={playing ? "off" : "polite"}>{e
            ? <><b>{e.case ? `${e.case} agent` : PARTS[active].name}</b> {say(e)}</>
            : <><b>Ready.</b> Press play, or select any part of the map.</>}</p>
          <AgentMap cases={cases} past={past} now={now} event={e} active={active} shown={shown} onPick={(id) => { setPlaying(false); setPicked(id); }} />
          <ul className="legend">{(Object.keys(KIND) as Kind[]).map((k) => <li key={k}><i className={"key k-" + k} />{KIND[k]}</li>)}</ul>
        </div>
        <Detail id={shown} past={past} models={[...new Set(events.filter((x) => x.model).map((x) => modelName(x.model!)))].join(", ") || modelName(mode || status.model)} offline={offline} />
      </>}
      {runs.length > 0 && <div className="panel">
        <h2>Run history</h2>
        <p className="lead">Model calls and tokens are those of the supplier agents. A dash means the run did not record that figure.</p>
        <div className="scroll"><table className="grid">
          <thead><tr><th>Started (UTC) and question</th><th>Ran on</th><th className="num">Time</th><th className="num">Model calls</th><th className="num">Tokens</th><th className="num">Tool calls</th><th className="num">Sent back</th><th className="num">Failed</th><th className="num">Found</th></tr></thead>
          <tbody>{runs.map((r) => {
            const known = r.model_calls > 0 || r.mode === "offline";
            return <tr key={r.id}><td>{r.at}<small>{r.question}</small></td><td>{r.mode === "offline" ? "Offline rules" : (r.models.length ? r.models : [r.mode]).map(modelName).join(", ")}</td>
              <td className="num">{r.seconds == null ? "–" : r.seconds < 60 ? `${r.seconds}s` : `${Math.floor(r.seconds / 60)}m ${Math.round(r.seconds % 60)}s`}</td>
              <td className="num">{known ? r.model_calls : "–"}</td><td className="num">{known ? r.tokens.toLocaleString("en-US") : "–"}</td>
              <td className="num">{r.tools}</td><td className="num">{r.sent_back}</td><td className="num">{r.failed}</td><td className="num">{cash(r.total)}</td></tr>;
          })}</tbody>
        </table></div>
      </div>}
    </section>
  );
}

function AgentMap({ cases, past, now, event: e, active, shown, onPick }: {
  cases: string[]; past: TraceEvent[]; now: number; event?: TraceEvent; active: string; shown: string; onPick: (id: string) => void;
}) {
  const lanes = Math.max(5, cases.length), step = 66, top = 58;
  const height = top + lanes * step + 62, mid = top + (lanes * step) / 2 - 6;
  const lane = (i: number) => top + i * step;
  const spot: Record<string, [number, number]> = {
    plan: [10, mid - 125], read: [10, mid - 27], scan: [10, mid + 71], verify: [698, mid - 125], report: [698, mid - 27], person: [698, mid + 71],
  };
  const seen = new Set(past.map(part));
  if (past.some((x) => x.kind === "done")) seen.add("person");
  const box = { left: 180, right: 662, bottom: top + lanes * step + 4 };
  const down = (a: string, b: string) => `M${spot[a][0] + 70} ${spot[a][1] + 54} L${spot[b][0] + 70} ${spot[b][1]}`;
  const toCase = (i: number) => `M150 ${mid + 98} C178 ${mid + 98} 168 ${lane(i) + 27} 196 ${lane(i) + 27}`;
  const toTool = (i: number, t: number) => `M406 ${lane(i) + 27} C450 ${lane(i) + 27} 450 ${lane(t) + 27} 494 ${lane(t) + 27}`;
  const forward = `M${box.right} ${mid - 98} L698 ${mid - 98}`;
  const loop = `M790 ${mid - 125} C790 16 740 16 690 16 L314 16 C304 16 301 20 301 ${top - 24}`;

  const lines: [string, string][] = [["plan>read", down("plan", "read")], ["read>scan", down("read", "scan")], ["forward", forward], ["loop", loop],
    ["verify>report", down("verify", "report")], ["report>person", down("report", "person")], ...cases.map((c, i): [string, string] => ["case:" + c, toCase(i)])];
  const at = e?.case ? cases.indexOf(e.case) : -1;
  const tool = e?.kind === "tool" && e.tool ? TOOLS.indexOf(e.tool) : -1;
  const path = !e ? "" : tool >= 0 ? toTool(at, tool) : e.kind === "case" ? toCase(at) : e.kind === "objection" ? loop : active === "read" ? down("plan", "read")
    : active === "scan" ? down("read", "scan") : active === "verify" ? forward : active === "report" ? down("verify", "report") : "";
  const used = (t: string) => past.filter((x) => x.tool === t).length;

  const node = (id: string, x: number, y: number, w: number, kind: Kind, name: string, note: string) => (
    <g key={id} role="button" tabIndex={0} aria-label={note === KIND[kind] ? `${name}, ${note}` : `${name}, ${KIND[kind]}. ${note}`} aria-pressed={shown === id}
      className={`node k-${kind}${active === id ? " active" : ""}${seen.has(id) ? " seen" : ""}${shown === id ? " shown" : ""}`}
      onClick={() => onPick(id)} onKeyDown={(k) => { if (k.key === "Enter" || k.key === " ") { k.preventDefault(); onPick(id); } }}>
      <rect x={x} y={y} width={w} height={54} rx={7} /><rect className="edge" x={x} y={y + 8} width={5} height={38} rx={2.5} />
      <text x={x + 16} y={y + 23}>{name}</text><text className="note" x={x + 16} y={y + 41}>{note}</text>
    </g>
  );
  return (
    <div className="map-scroll"><svg className="arch" viewBox={`0 -8 850 ${height - 32}`} role="group" aria-label="Map of the agents">
      <defs><marker id="tip" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 L8 4 L0 8 z" /></marker></defs>
      <rect className="group" x={box.left} y={top - 24} width={box.right - box.left} height={box.bottom - top + 32} rx={10} />
      <text className="note" x={196} y={top - 7}>One agent for each supplier</text><text className="note" x={494} y={top - 7}>Tools, all read only</text>
      {lines.map(([id, d]) => <path key={id} className={"wire" + (id === "loop" ? " loop" : "")} d={d} markerEnd="url(#tip)" />)}
      <text className="note" x={500} y={9} textAnchor="middle">Sent back with a reason, once</text>
      {tool >= 0 && <path className="wire on" d={path} />}
      {TOOLS.map((t, i) => <g key={t} className={"tool" + (tool === i ? " active" : "")}><rect x={494} y={lane(i)} width={154} height={54} rx={27} />
        <text x={571} y={lane(i) + 24} textAnchor="middle">{TOOL_NAME[t]}</text><text className="note" x={571} y={lane(i) + 41} textAnchor="middle">{used(t) ? `used ${used(t)}×` : "not used yet"}</text></g>)}
      {cases.map((c, i) => {
        const mine = past.filter((x) => x.case === c);
        const final = new Map<string | undefined, TraceEvent["verdict"]>(mine.filter((x) => x.kind === "verdict").map((x) => [x.invoice, x.verdict]));
        const n = (v: string) => [...final.values()].filter((x) => x === v).length;
        const note = final.size ? [n("confirmed") && `${n("confirmed")} overpaid`, n("dismissed") && `${n("dismissed")} correct`, n("needs_review") && `${n("needs_review")} not sure`].filter(Boolean).join(", ")
          : mine.some((x) => x.kind === "error") ? "Failed, goes to a person" : mine.length ? "Investigating" : "Waiting";
        return node("case:" + c, 196, lane(i), 210, "model", c, note);
      })}
      {Object.entries(spot).map(([id, [x, y]]) => node(id, x, y, 140, PARTS[id].kind, PARTS[id].name, KIND[PARTS[id].kind]))}
      {path && <circle key={now} className="pulse" r={8} style={{ offsetPath: `path("${path}")` }} />}
    </svg></div>
  );
}

function Detail({ id, past, models, offline }: { id: string; past: TraceEvent[]; models: string; offline: boolean }) {
  const supplier = id.startsWith("case:") ? id.slice(5) : "";
  const p: Part = supplier ? {
    name: `${supplier} agent`, kind: "model", does: "Finds out whether each flagged invoice is a real error. It picks its own next tool from what it has found so far, and stops when every case has a decision.",
    limit: "It cannot change data, set an amount, or clear a case without an exact quote.",
  } : PARTS[id];
  const mine = past.filter((e) => part(e) === id && e.kind !== "model");
  return (
    <div className="panel detail-part">
      <div><h2>{p.name}</h2>
        <p><i className={"key k-" + p.kind} /> {offline && p.kind === "model" ? "Offline rules in this run" : KIND[p.kind]}{!offline && p.kind === "model" && `, ${models}`}</p>
        <p>{p.does}</p><p className="lead">{p.limit}</p>
        {id === "person" && <button onClick={() => go("findings")}>Review errors</button>}</div>
      <div><h2>What it did in this run</h2>
        {mine.length ? <ol className="did">{mine.map((e, i) => <li key={i} className={e.kind + " " + (e.verdict ?? "")}>{say(e)}</li>)}</ol>
          : <p className="lead">{id === "person" ? "Your decisions are recorded on the History screen." : "Nothing up to this step. Play on, or move the slider."}</p>}</div>
    </div>
  );
}
