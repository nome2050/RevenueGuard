import { useEffect, useMemo, useState } from "react";
import { api, cash, cashes, go, modelName, type FileRow, type Run, type Status, type TraceEvent, type Usage } from "./api";
import { stageReached, TOOL, VERDICT } from "./Trace";
import { Core, PageHeader } from "./ui";

type Kind = "agent" | "model" | "engine" | "code" | "person";
const KIND: Record<Kind, string> = { agent: "AI agent that chooses its own steps", model: "AI agent with one task", engine: "AI model the agents use", code: "Fixed code", person: "Person" };
const usesAi = (k: Kind) => k !== "code" && k !== "person";
/** job and area are short enough to fit in a box on the map. usage: the name its AI calls are counted under. */
type Part = { name: string; kind: Kind; job: string; area: string; does: string; limit: string; usage?: string };
const PARTS: Record<string, Part> = {
  // Area 1: files
  files: { name: "Your files", kind: "person", job: "Invoices, contracts, more", area: "English or Arabic", does: "Contracts, invoices, payments, purchase orders and emails, as PDF, Word, Excel, text or scans, in English or Arabic.", limit: "Text inside a file is treated as evidence, never as an instruction." },
  ocr: { name: "Scan agent", kind: "model", usage: "Page reader (OCR)", job: "Reads the page image", area: "Scans, photos, Arabic PDFs", does: "Reads scanned pages, photos, and PDFs whose Arabic text comes out backwards, after code straightens the page.", limit: "A reading counts only when its sums add up, or when two readings at different sizes agree." },
  parser: { name: "Code reader", kind: "code", job: "Reads it without AI", area: "The common invoice layout", does: "Reads invoices in the common column layout with plain code: no AI, no cost.", limit: "Wrong sums count as the supplier's mistake only if every row was read." },
  reader: { name: "Document agent", kind: "model", usage: "File reader", job: "Says what each file is", area: "Every file in a new layout", does: "Says whether a file is an invoice, contract, amendment, payment record, purchase order or email, and who the supplier is.", limit: "Code keeps only names, numbers and dates that are printed in the file. A file that cannot be used is reported with the reason." },
  copy: { name: "Invoice agent", kind: "model", usage: "AI copy", job: "Copies every line and total", area: "Invoices in a new layout", does: "Copies an invoice field by field, with shipping, charges and discounts. If the lines do not make the total, it looks once more.", limit: "Kept only if the lines and tax make the total and every number is printed on the page. A line whose own sum is wrong is flagged for you, not hidden." },
  vision: { name: "Vision model", kind: "engine", job: "Sees the page images", area: "", does: "The model the scan agent reads page images with.", limit: "Each page is read once per size and cached, so the same scan never costs twice." },
  // Area 2: checking
  question: { name: "Start a check", kind: "person", job: "You, an upload or a schedule", area: "Any question about bills", does: "Starts a check. You press Check or ask something specific, or a check starts by itself after an upload or once a day if you switched that on.", limit: "A narrow question checks only what it names." },
  queue: { name: "Check queue", kind: "code", job: "Runs one check at a time", area: "Stop or remove any check", does: "Keeps up to 10 checks waiting and runs them in order, also when you leave the page. You can stop the running check or remove a waiting one.", limit: "A stopped check saves nothing. Waiting checks are lost if the server restarts." },
  model: { name: "Language model", kind: "engine", job: "Every AI agent except the scan agent thinks with this model", area: "", does: "The model every AI agent thinks with, except the scan agent, which uses the vision model.", limit: "It never sets an amount, and code checks its answers. One check may make only as many calls as you allow in Settings." },
  plan: { name: "Planning agent", kind: "model", usage: "Planner", job: "Chooses what to check", area: "Six checks, all suppliers", does: "Turns the question into the checks to run and the suppliers to look at.", limit: "It can only choose from six checks and suppliers that exist." },
  read: { name: "Contract agent", kind: "model", usage: "Contract reader", job: "Extracts prices and rules", area: "Contracts and amendments", does: "Pulls prices, fees and discounts out of each contract, and every other rule it sets (rates, caps, credits, penalties, minimums, tiers), in English or Arabic.", limit: "Code drops any term or rule whose exact words and numbers are not in the document." },
  scan: { name: "Scanner", kind: "code", job: "Flags what looks wrong", area: "Every invoice and payment", does: "Compares every invoice with its contract and flags whatever looks wrong. It also checks each invoice's own sums and tax.", limit: "It flags too much on purpose. It cannot tell an error from an agreed exception." },
  investigator: { name: "Investigator", kind: "agent", usage: "Supplier agents", job: "Proves or clears each error", area: "Duplicates, prices, fees, discounts", does: "Finds out whether each flagged invoice is a real error. It picks its own next tool from what it has found so far, and stops when every case has a decision. There is one for each supplier with something to look into.", limit: "It cannot change data, set an amount, or clear a case without an exact quote." },
  auditor: { name: "Auditor", kind: "agent", usage: "Audit agents", job: "Tests every contract rule", area: "Rates, caps, credits, penalties", does: "Tests every rule in one supplier's contracts on its invoices: rates, caps, credits, penalties, minimums. It chooses what to test and how, and proposes each overpayment with the calculation behind it.", limit: "Code works out every amount, and accepts a finding only if the rule's quote is in its document and every number is printed on the invoice or in the rule." },
  verify: { name: "Verifier", kind: "code", job: "Recalculates every amount", area: "Every finding and quote", does: "Recalculates every amount, looks up every quote, and sends weak decisions back once.", limit: "What is still weak after the second look goes to a person." },
  supervisor: { name: "Supervisor", kind: "model", usage: "Supervisor", job: "Picks what to double-check", area: "Large or unusual claims", does: "Decides which confirmed findings need a second opinion: large amounts, proof that rests on an email, judgment calls. Every auditor's finding always gets one.", limit: "It only chooses what the critic reads. It cannot confirm a finding or change an amount." },
  critic: { name: "Critic", kind: "model", usage: "Critic", job: "Looks for reasons to doubt", area: "Findings that were picked", does: "A sceptical second reviewer. It raises a doubt only with a concrete reason from the evidence; a doubted finding gets a second look by its investigator, and what it still doubts goes to a person.", limit: "It can only send a finding to a person, never confirm one or change an amount. Two rounds at most." },
  report: { name: "Report", kind: "code", job: "Adds up and saves", area: "The final results", does: "Adds up the confirmed errors and saves the findings.", limit: "It uses amounts from code only, never from the model." },
  // Area 3: claims
  translate: { name: "Translation agent", kind: "model", usage: "Translator", job: "Arabic and English", area: "Quotes, on your click", does: "On a case, shows a contract quote in the other language: Arabic into English, English into Arabic.", limit: "Runs only when you press Translate. The original words stay the proof; the translation is marked as AI." },
  person: { name: "Decide", kind: "person", job: "You claim, or you don't", area: "Every case", does: "You decide, case by case, what to claim back. Step 3 of the story.", limit: "The AI cannot approve anything for you." },
  writer: { name: "Email agent", kind: "model", usage: "Email writer", job: "Writes the claim email", area: "Claims, on your click", does: "Rewrites a supplier's claim email the way a person on your team would: warm, clear and brief, in the contract's language.", limit: "Runs only when you press Write with AI. Code refuses its email if an invoice or amount is missing or one is added." },
  letters: { name: "Claims", kind: "code", job: "Sends and tracks claims", area: "One email per supplier", does: "Drafts one email for each supplier you claim from, in the language of the contract, sends it through your mail server, and tracks each claim until it is paid back or closed. Step 4 of the story.", limit: "Nothing is drafted without your approval. An email goes only when you press Send, or when you switched on automatic sending in Settings." },
  replies: { name: "Reply agent", kind: "model", usage: "Reply reader", job: "Reads suppliers' answers", area: "Your inbox", does: "Reads the supplier's answers in your inbox, sums each one up and suggests the claim's next status and a reply. One it cannot read is kept for you.", limit: "Runs when you press Check replies, or on the schedule you set. It never sends anything; a status only moves forward." },
  database: { name: "Database", kind: "code", job: "Files, terms, rules, payments, findings and decisions", area: "", does: "Holds the files, contract terms, payments, findings and your decisions.", limit: "The agents can only read it." },
};
const INTAKE = ["files", "ocr", "parser", "reader", "copy", "vision"];
/** The AI team by area, in the order they work. */
const TEAM: [string, string[]][] = [
  ["Area 1: Files", ["ocr", "reader", "copy"]],
  ["Area 2: Checking", ["plan", "read", "investigator", "auditor", "supervisor", "critic"]],
  ["Area 3: Claims", ["translate", "writer", "replies"]],
];
// The last three belong to the auditors only
const TOOLS = ["read_invoice", "list_payments", "read_purchase_order", "search_documents", "query_data", "list_rules", "calculate", "propose_finding"];
const TOOL_NAME: Record<string, string> = { read_invoice: "Read invoice", list_payments: "Payments", read_purchase_order: "Read order", search_documents: "Search files", query_data: "Query data", list_rules: "Rules", calculate: "Calculator", propose_finding: "Propose" };
const STAGES = ["Plan", "Read contracts", "Scan", "Investigate", "Verify", "Report"];

/** How the app runs on any data: a typical check, then what happens after it. Shown by default and replayed in a loop. */
const A = "Supplier A", B = "Supplier B", C = "Supplier C", AUDIT = "Audit · Supplier A";
const GENERIC: TraceEvent[] = [
  { kind: "step", text: "Scan agent: reads a scanned page or a photo" },
  { kind: "step", text: "Code reader: reads an invoice in the common layout, without AI" },
  { kind: "step", text: "Document agent: says what a file is, and whose" },
  { kind: "step", text: "Invoice agent: copies an invoice in a new layout, and looks again if it does not add up" },
  { kind: "step", text: "Queue: takes the next check in line" },
  { kind: "step", text: "Plan: every check, every supplier" },
  { kind: "step", text: "Reading every contract, amendment and rate sheet into terms and rules" },
  { kind: "step", text: "Scanned every invoice against its contract: the leads go to one agent per supplier" },
  { kind: "case", case: A, text: "the leads of Supplier A" }, { kind: "case", case: B, text: "the leads of Supplier B" }, { kind: "case", case: C, text: "the leads of Supplier C" },
  { kind: "case", case: AUDIT, text: "every contract rule of Supplier A" },
  { kind: "model", case: A, seconds: 2, tokens: 1800 }, { kind: "tool", case: A, tool: "read_invoice", result: "the invoice, its lines and total" },
  { kind: "model", case: B, seconds: 2, tokens: 1700 }, { kind: "tool", case: B, tool: "list_payments", result: "two payments for one invoice" },
  { kind: "model", case: AUDIT, seconds: 3, tokens: 2400 }, { kind: "tool", case: AUDIT, tool: "query_data", result: "the invoices a rule applies to" },
  { kind: "model", case: C, seconds: 2, tokens: 1600 }, { kind: "tool", case: C, tool: "search_documents", args: { query: "amendment price" }, result: "a signed amendment" },
  { kind: "tool", case: A, tool: "read_purchase_order", result: "the order behind the invoice" },
  { kind: "verdict", case: A, verdict: "confirmed", invoice: "an invoice", text: "billed above the contract price" },
  { kind: "verdict", case: C, verdict: "dismissed", invoice: "an invoice", text: "an amendment allows the price" },
  { kind: "verdict", case: B, verdict: "confirmed", invoice: "an invoice", text: "paid twice" },
  { kind: "verdict", case: AUDIT, verdict: "needs_review", invoice: "an invoice", text: "a rule was broken; a person judges" },
  { kind: "step", text: "Verified every amount and quote with code" },
  { kind: "objection", invoice: "a weak answer", text: "its quote is not in the document" },
  { kind: "step", text: "Supervisor: picks the findings that need a second opinion" },
  { kind: "step", text: "Critic: doubts only with a concrete reason" },
  { kind: "done" },
  { kind: "step", text: "Translation agent: a contract quote in English or Arabic, when you press Translate" },
  { kind: "step", text: "Decide: you claim or don't, case by case" },
  { kind: "step", text: "Email agent: your claim email in a person's words, when you press Write with AI" },
  { kind: "step", text: "Claims: one email per supplier, sent by you or by automatic sending" },
  { kind: "step", text: "Reply agent: reads the supplier's answer and moves the claim on" },
];
const AFTER = ["translate", "person", "writer", "letters", "replies"];

// Investigators come first, then the audit agents ("Audit · <supplier>"), each numbered within their own group
const isAudit = (c: string) => c.startsWith("Audit · ");
const agentName = (agents: string[], c: string) => `${PARTS[isAudit(c) ? "auditor" : "investigator"].name} ${agents.filter((a) => isAudit(a) === isAudit(c)).indexOf(c) + 1}`;
/** The step in general words, for the caption. The exact names and figures are in the details below the map. */
function brief(e: TraceEvent): string {
  if (e.kind === "case") return "Takes a case.";
  if (e.kind === "tool") return e.tool ? `${TOOL[e.tool] ?? e.tool}.` : "Corrects its own mistake.";
  if (e.kind === "verdict") return `Reaches a decision: ${VERDICT[e.verdict!].toLowerCase()}.`;
  if (e.kind === "objection") return "Sends a weak answer back for a second look.";
  if (e.kind === "error") return e.case ? "Could not finish, so a person decides." : say(e);
  if (e.kind === "step" && part(e) === "read") return /^Contract/.test(e.text ?? "") ? "The contracts were already read." : "Reads a contract and keeps only terms found word for word.";
  return say(e);
}

/** Which part of the system an event belongs to. */
function part(e: TraceEvent): string {
  if (e.case) return "case:" + e.case;
  if (/^(The critic|Critic)/.test(e.text ?? "")) return "critic";
  if ((e.text ?? "").startsWith("AI budget")) return "report";
  if ((e.text ?? "").startsWith("Supervisor")) return "supervisor";
  if (e.kind === "objection") return "verify";
  if (e.kind === "done" || e.kind === "failed") return "report";
  const t = e.text ?? "";
  const after = { "Scan agent": "ocr", "Code reader": "parser", "Document agent": "reader", "Invoice agent": "copy", Queue: "queue",
    "Translation agent": "translate", Decide: "person", "Email agent": "writer", Claims: "letters", "Reply agent": "replies" }[t.split(":")[0]];
  if (after) return after;
  return t.startsWith("Plan") ? "plan" : t.startsWith("Scanned") ? "scan" : t.startsWith("Verified") ? "verify" : "read";
}

function say(e: TraceEvent): string {
  if (e.kind === "case") return `Takes the case: ${e.text}.`;
  if (e.kind === "model") return `Thinks about what to do next (${e.seconds}s, ${(e.tokens ?? 0).toLocaleString("en-US")} tokens).`;
  if (e.kind === "tool") return e.tool ? `${TOOL[e.tool] ?? e.tool}${e.args?.query ? ` for "${e.args.query}"` : ""}. Result: ${e.result}` : `${e.result}`;
  if (e.kind === "verdict") return `${VERDICT[e.verdict!]}, ${e.invoice}: ${e.text}`;
  if (e.kind === "closed") return "Finishes the case.";
  if (e.kind === "objection") return `Sends ${e.invoice} back: ${e.text}`;
  if (e.kind === "done") return "The results are ready for you to decide.";
  // The map already shows the name, so the text does not repeat it
  const t = (e.text ?? "").replace(/^((Scan|Document|Invoice|Translation|Email|Reply) agent|Code reader|Queue|Decide|Claims|Supervisor|Critic|Plan): /, "");
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** The colour group of an event on the timeline. */
const tick = (e: TraceEvent) => (e.kind === "model" ? "model" : e.kind === "tool" ? "tool" : e.kind === "verdict" ? "verdict " + (e.verdict ?? "") : e.kind === "objection" || e.kind === "error" ? "back" : "step");

export function AiOps({ events: recorded, running, status, files: yours, mode: ran, waiting }: { events: TraceEvent[]; running: boolean; status: Status; files: FileRow[]; mode?: string; waiting: number }) {
  // How it works (any data) by default; your last check, or the one running now, on request
  const [view, setView] = useState<"how" | "mine">("how");
  const generic = view === "how" && !running;
  const events = generic ? GENERIC : recorded, files = generic ? [] : yours, mode = generic ? status.model || "model" : ran;
  const [at, setAt] = useState(-1);
  useEffect(() => setAt(-1), [generic]);
  const [picked, setPicked] = useState("");
  const [runs, setRuns] = useState<Run[]>([]);
  const last = events.length - 1;
  const still = useMemo(() => matchMedia("(prefers-reduced-motion: reduce)").matches, []);
  // The last run replays on its own, over and over. Live, it shows each step as it happens. Reduced motion: the end, still.
  const now = running || still ? last : Math.min(at, last);
  const e = events[now] as TraceEvent | undefined;
  const playing = !running && !still && last >= 0;

  const [usage, setUsage] = useState<Usage | null>(null);
  useEffect(() => { api.runs().then(setRuns, () => setRuns([])); api.usage().then(setUsage, () => setUsage(null)); }, [running]);
  useEffect(() => {
    if (!playing) return;
    const wait = at >= last ? 2600 : e?.kind === "tool" || e?.kind === "objection" ? 1700 : e?.kind === "model" ? 650 : 1000;
    const timer = setTimeout(() => setAt(at >= last ? -1 : at + 1), at < 0 ? 400 : wait);
    return () => clearTimeout(timer);
  }, [playing, at, last]);

  const agents = useMemo(() => {
    const cases = [...new Set(events.filter((x) => x.case).map((x) => x.case!))];
    const investigators = cases.filter((c) => !isAudit(c));
    const others = [...new Set(files.filter((f) => f.kind === "invoice").map((f) => f.supplier))].filter((x) => !cases.includes(x));
    return [...[...investigators, ...others].slice(0, Math.max(5, investigators.length)), ...cases.filter(isAudit)];
  }, [events, files]);
  const past = events.slice(0, now + 1);
  const active = e ? part(e) : "";
  const stage = INTAKE.includes(active) || active === "queue" ? -1 : Math.min(stageReached(past), 6);
  // Neither the offline rules nor an invoice-only check use a model.
  const own = !generic && events[0]?.flow === "invoice", offline = !generic && (mode === "offline" || own);
  const shown = picked || active || "plan";

  return (
    <section className="ops">
      <PageHeader icon="aiops" title="AIOps" lead={<>The whole application as one map: how files are read, how the agents check them, and what is left for you. {running ? "This is the check happening now." : generic ? "It shows how the app runs on any data, step by step, again and again." : "It replays your last check, step by step."} Select any part to see what it does.</>} />
      <div className="tabs" role="group" aria-label="What the map shows">
        <button className="quiet" aria-pressed={generic} disabled={running} onClick={() => setView("how")}>How it works</button>
        <button className="quiet" aria-pressed={!generic} onClick={() => setView("mine")}>{running ? "The check running now" : "Your last check"}</button>
      </div>
      {generic ? <p className="notice">This is a typical run on any files: three suppliers stand for however many you have, each with its own investigator. Nothing here is your data, and nothing calls the AI.</p> : own ? <p className="notice">This was an invoice-only check. It is plain arithmetic, so code did it, and no agent or AI model was needed.</p> : offline && events.length > 0 && <p className="notice">This run used the offline rules, not a model, so its steps follow a fixed script. {status.mode === "offline" ? "Set RG_MODEL in .env and run" : "Run"} a new check to see the agents decide.</p>}
      {!events.length && !running ? <div className="controls"><span>There is no recorded run yet, so nothing moves.</span><button onClick={() => go("check")}>Go to Check</button></div> : <>
        <div className="controls">
          {running ? <b role="status" className="live-dot">Live: the check happening now</b> : <span className="replay-dot">{generic ? "How the app runs, continuously" : "Replaying your last check, continuously"}</span>}
          <span className="num">Step {Math.max(now + 1, 0)} of {events.length}{e?.t != null && `, ${Math.floor(e.t / 60)}m ${Math.round(e.t % 60)}s into the run`}</span>
        </div>
        <ol className="stage-rail" aria-label="Stages of the check">{STAGES.map((name, i) => (
          <li key={name} className={i < stage || stage === 6 ? "done" : i === stage && now >= 0 ? "now" : ""}>{name}</li>
        ))}</ol>
        <div className="timeline" aria-hidden="true">{events.map((x, i) => <span key={i} className={"t-" + tick(x) + (i === now ? " at" : i < now ? " past" : "")} />)}</div>
      </>}
      <div className={"panel console" + (running || playing ? " on" : "")}>
        <p className="caption" aria-live={playing ? "off" : "polite"}>{e
          ? <><b>{e.case ? agentName(agents, e.case) : PARTS[active].name}</b> <span key={now} className="reveal">{brief(e)}</span></>
          : running ? <><b>Planning agent</b> Reading the question.</> : <><b>Starting.</b> Select any part of the map to see what it does.</>}</p>
        <AgentMap generic={generic} agents={agents} past={past} now={now} event={e} active={active} shown={shown} status={status} files={files} offline={offline} own={own} running={running} moving={running || playing} waiting={waiting} onPick={(id) => setPicked(picked === id ? "" : id)} />
        <ul className="legend">{(Object.keys(KIND) as Kind[]).map((k) => <li key={k}><i className={"key k-" + k} />{KIND[k]}</li>)}<li><i className="key pulse-key" />A step moving through the system</li></ul>
      </div>
      <Detail generic={generic} id={shown} agents={agents} past={past} status={status} files={files} models={[...new Set(events.filter((x) => x.model).map((x) => modelName(x.model!)))].join(", ") || modelName(offline ? status.model : mode || status.model)} offline={offline} />
      <Team usage={usage} />
      {usage && <Tokens usage={usage} />}
      {!generic && runs.length > 0 && <div className="panel">
        <h2>Run history</h2>
        <p className="lead">Model calls and tokens are those of the investigators and auditors. A dash means the run did not record that figure.</p>
        <div className="scroll"><table className="grid">
          <thead><tr><th>Started (UTC) and question</th><th>Ran on</th><th className="num">Time</th><th className="num">Model calls</th><th className="num">Tokens</th><th className="num">Tool calls</th><th className="num">Sent back</th><th className="num">Failed</th><th className="num">Found</th></tr></thead>
          <tbody>{runs.map((r) => {
            const known = r.model_calls > 0 || ["offline", "code"].includes(r.mode);
            return <tr key={r.id}><td>{r.at}<small>{r.question}</small></td><td>{r.mode === "code" ? "Fixed code, no AI needed" : r.mode === "offline" ? "Offline rules" : (r.models.length ? r.models : [r.mode]).map(modelName).join(", ")}</td>
              <td className="num">{r.seconds == null ? "–" : r.seconds < 60 ? `${r.seconds}s` : `${Math.floor(r.seconds / 60)}m ${Math.round(r.seconds % 60)}s`}</td>
              <td className="num">{known ? r.model_calls : "–"}</td><td className="num">{known ? r.tokens.toLocaleString("en-US") : "–"}</td>
              <td className="num">{r.tools}</td><td className="num">{r.sent_back}</td><td className="num">{r.failed}</td><td className="num">{r.totals ? cashes(r.totals) : cash(r.total)}</td></tr>;
          })}</tbody>
        </table></div>
      </div>}
    </section>
  );
}

/** The application as a map. Left: intake, when files are added. Middle: the check, with one agent per supplier.
 *  Right: you. Top: the language model. Bottom: the read-only tools, the vision model and the database. */
function AgentMap({ generic, agents, past, now, event: e, active, shown, status, files, offline, own, running, moving, waiting, onPick }: {
  generic: boolean; agents: string[]; past: TraceEvent[]; now: number; event?: TraceEvent; active: string; shown: string; status: Status; files: FileRow[];
  offline: boolean; own: boolean; running: boolean; moving: boolean; waiting: number; onPick: (id: string) => void;
}) {
  const H = 62, W = 184, TOOL_W = 108;
  const row = (n: number) => 152 + n * 80;
  const first = agents.findIndex(isAudit), audits = first < 0 ? 0 : agents.length - first;
  const lane = (i: number) => 152 + i * 72 + (audits && i >= first ? 44 : 0); // the auditors sit below, in their own box
  const bottom = Math.max(lane(agents.length - 1), row(4)) + H + 26, toolY = bottom + 40, baseY = toolY + 80;
  const X = { intake: 0, flow: 248, agent: 476, check: 770, you: 990 }, edge = X.agent + 230, end = X.you + W;
  const spot: Record<string, [number, number, number]> = {
    files: [X.intake, row(0), W], ocr: [X.intake, row(1), W], parser: [X.intake, row(2), W], reader: [X.intake, row(3), W], copy: [X.intake, row(4), W],
    vision: [X.intake, toolY - 10, W], model: [X.flow, 40, end - X.flow],
    question: [X.flow, row(0), W], queue: [X.flow, row(1), W], plan: [X.flow, row(2), W], read: [X.flow, row(3), W], scan: [X.flow, row(4), W],
    verify: [X.check, row(0), W], supervisor: [X.check, row(1), W], critic: [X.check, row(2), W], report: [X.check, row(3), W],
    translate: [X.you, row(0), W], person: [X.you, row(1), W], writer: [X.you, row(2), W], letters: [X.you, row(3), W], replies: [X.you, row(4), W],
    database: [X.intake, baseY, end],
  };
  const mid = (id: string) => spot[id][1] + H / 2, right = (id: string) => spot[id][0] + spot[id][2], cx = (id: string) => spot[id][0] + W / 2;
  const down = (a: string, b: string) => `M${cx(a)} ${spot[a][1] + H} V${spot[b][1]}`;
  const toolX = (i: number) => X.flow + i * (TOOL_W + 8);
  const up = 40 + H; // the bottom of the language model
  const wires: Record<string, string> = {
    add: down("files", "ocr"), scanned: down("ocr", "parser"), parse: down("parser", "reader"), fallback: down("reader", "copy"),
    see: `M${X.intake} ${mid("ocr")} H${X.intake - 5} V${mid("vision")} H${X.intake}`,
    store: `M${right("copy")} ${mid("copy") + 12} H${W + 14} V${baseY}`,
    readerModel: `M${right("reader")} ${mid("reader")} H${W + 24} V${40 + H / 2} H${X.flow}`, copyModel: `M${right("copy")} ${mid("copy")} H${W + 24} V${40 + H / 2} H${X.flow}`,
    ask: down("question", "queue"), next: down("queue", "plan"), planned: down("plan", "read"), read: down("read", "scan"),
    sql: `M${X.flow} ${mid("scan")} H${X.flow - 12} V${baseY}`,
    review: down("verify", "supervisor"), doubt: down("supervisor", "critic"), passed: down("critic", "report"),
    verified: `M${right("verify")} ${mid("verify")} H${right("verify") + 5} V${mid("report")} H${right("report")}`,
    second: `M${X.check} ${mid("critic")} H${edge + 30} V${lane(0) + H - 14} H${edge}`,
    done: `M${right("report")} ${mid("report") + 12} H${right("report") + 18} V${mid("person")} H${X.you}`,
    translated: down("translate", "person"), write: down("person", "writer"), letter: down("writer", "letters"), reply: down("letters", "replies"),
    translateModel: `M${cx("translate")} ${row(0)} V${up}`, writerModel: `M${end} ${mid("writer")} H${end + 14} V${40 + H / 2} H${end}`, repliesModel: `M${end} ${mid("replies")} H${end + 14} V${40 + H / 2} H${end}`,
    ...(own && { direct: `M${X.flow} ${mid("plan")} H${X.flow - 5} V${mid("scan") - 12} H${X.flow}` }),
    loop: `M${cx("verify")} ${row(0)} V${row(0) - 24} H${edge + 22} V${lane(0) + 14} H${edge}`,
    planModel: `M${right("plan")} ${mid("plan")} H${right("plan") + 12} V${up}`, readModel: `M${right("read")} ${mid("read")} H${right("read") + 22} V${up}`,
  };
  const toAgent = (i: number) => `M${right("scan")} ${mid("scan")} C${right("scan") + 40} ${mid("scan")} ${X.agent - 34} ${lane(i) + H / 2} ${X.agent} ${lane(i) + H / 2}`;
  const toVerify = (i: number) => `M${edge} ${lane(i) + H / 2} C${X.check - 14} ${lane(i) + H / 2} ${X.check - 34} ${mid("verify")} ${X.check} ${mid("verify")}`;
  const toModel = (i: number) => `M${edge} ${lane(i) + H / 2} H${edge + 14} V${up}`;
  const toTool = (i: number, t: number) => `M${edge} ${lane(i) + H / 2} H${edge + 26} V${bottom + 14} H${toolX(t) + TOOL_W / 2} V${toolY}`;
  const toData = (t: number) => `M${toolX(t) + TOOL_W / 2} ${toolY + 42} V${baseY}`;

  // The lines in use at this step. Each one is a recorded event, nothing moves for show.
  const i = e?.case ? agents.indexOf(e.case) : -1, t = e?.tool ? TOOLS.indexOf(e.tool) : -1;
  const thinks = (path: string) => (offline ? [] : [path]);
  const flows = !e ? [] : e.kind === "case" ? [toAgent(i)] : e.kind === "model" ? [toModel(i)] : e.kind === "tool" && t >= 0 ? [toTool(i, t), toData(t)]
    : e.kind === "verdict" ? [toVerify(i)] : e.kind === "objection" ? [(e.text ?? "").startsWith("Critic") ? wires.second : wires.loop] : active === "queue" ? [wires.ask] : active === "plan" ? [wires.next, ...thinks(wires.planModel)]
    : active === "read" ? [wires.planned, ...thinks(wires.readModel)] : active === "scan" ? [own ? wires.direct : wires.read, wires.sql] : active === "verify" ? [wires.verified] : active === "supervisor" ? [wires.review] : active === "critic" ? [wires.doubt, wires.passed] : e.kind === "done" ? [wires.done]
    : active === "translate" ? [wires.translateModel] : active === "person" ? [wires.translated] : active === "writer" ? [wires.write, wires.writerModel]
    : active === "ocr" ? [wires.add, wires.see] : active === "parser" ? [wires.scanned] : active === "reader" ? [wires.parse, ...thinks(wires.readerModel)] : active === "copy" ? [wires.fallback, wires.store, ...thinks(wires.copyModel)]
    : active === "letters" ? [wires.letter] : active === "replies" ? [wires.reply, wires.repliesModel] : [];

  const doing = (c: string) => {
    const mine = past.filter((x) => x.case === c), lately = mine.filter((x) => x.kind !== "closed").at(-1), closed = mine.at(-1)?.kind === "closed";
    const tools = mine.filter((x) => x.kind === "tool").length;
    if (!lately) return { busy: false, tools, note: own ? "Not needed" : past.some((x) => x.kind === "done") ? "Nothing to investigate" : "Waiting" };
    if (lately.kind === "error") return { busy: false, tools, note: "Failed, goes to a person" };
    if (closed && lately.kind !== "verdict") return { busy: false, tools, note: "Nothing found" };
    if (lately.kind !== "verdict") return { busy: true, tools, note: lately.kind === "tool" && lately.tool ? `Using: ${TOOL_NAME[lately.tool] ?? lately.tool}` : lately.kind === "model" ? "Thinking" : "Starting the case" };
    const final = [...new Map(mine.filter((x) => x.kind === "verdict").map((x) => [x.invoice, x.verdict])).values()];
    return { busy: false, tools, note: (["confirmed", "dismissed", "needs_review"] as const).map((v) => [final.filter((x) => x === v).length, VERDICT[v].toLowerCase()]).filter(([n]) => n).map((x) => x.join(" ")).join(", ") };
  };
  // Live, a step is reported when it ends, so the part at work is the one after it.
  const busy = !running ? active : !e ? "plan" : active === "plan" ? "read" : active;
  const seen = new Set(past.map(part));
  const invoices = files.filter((f) => f.kind === "invoice").length, scans = files.filter((f) => f.scan).length;
  if (files.length) ["files", "reader", "parser", "database"].forEach((x) => seen.add(x));
  if (scans) ["ocr", "vision"].forEach((x) => seen.add(x));
  if (past.length) ["question", "queue"].forEach((x) => seen.add(x));
  if (past.some((x) => x.kind === "done")) seen.add("person");
  const calls = past.filter((x) => x.kind === "model");
  const used = (name: string) => past.filter((x) => x.tool === name).length;
  const notes: Record<string, string> = {
    ...(own && { plan: "Fixed code this time", read: "Skipped" }),
    ...(!generic && { files: `${files.length} files, ${invoices} invoices` }), ...(!generic && scans && { ocr: `${scans} files read` }),
    ...(!status.model && { reader: "Off: fixed rules instead", copy: "Off: no AI model is set" }), ...(!status.vision && { ocr: "Off: no vision model is set" }),
    ...(running && { queue: waiting ? `1 running, ${waiting} waiting` : "1 running, none waiting" }),
    vision: status.vision ? modelName(status.vision) : "Not set",
    model: offline ? own ? "Not needed: this check is plain arithmetic" : "Not used in this run: fixed rules took its place" : calls.length ? `${calls.length} calls by investigators and auditors, ${calls.reduce((n, x) => n + (x.tokens ?? 0), 0).toLocaleString("en-US")} tokens` : "Code checks its answers",
    database: generic ? "The agents can only read it" : `${status.invoices} invoices, ${status.contracts} contracts, ${status.payments} payments`,
  };

  /** One box: the name, the job, and the area it covers or what it is doing now. */
  const node = (id: string, x: number, y: number, w: number, kind: Kind, name: string, job: string, note: string, works: boolean, h = H, dots = 0) => {
    const spins = works && moving && usesAi(kind) && (!offline || INTAKE.includes(id));
    return (
      <g key={id} role="button" tabIndex={0} aria-label={`${name}, ${KIND[kind]}. ${job}. ${note}`} aria-pressed={shown === id}
        className={`node k-${kind}${works ? " active" : ""}${works && moving ? " working" : ""}${seen.has(id) ? " seen" : ""}${shown === id ? " shown" : ""}`}
        onClick={() => onPick(id)} onKeyDown={(k) => { if (k.key === "Enter" || k.key === " ") { k.preventDefault(); onPick(id); } }}>
        <rect x={x} y={y} width={w} height={h} rx={8} /><rect className="edge" x={x} y={y + 8} width={4} height={h - 16} rx={2} />
        {works && moving && <rect className="ants" x={x - 3} y={y - 3} width={w + 6} height={h + 6} rx={10} />}
        <text x={x + 14} y={y + 20}>{fit(name, w - 24 - (dots ? Math.min(dots, 8) * 9 + 4 : 0) - (spins ? 30 : 0), 7)}</text>
        <text className={h < H ? "note" : "job"} x={x + 14} y={y + 36}>{fit(job, w - 16, 5.8)}</text>
        {note && <text className="note" x={x + 14} y={y + 52}>{fit(note, w - 16, 5.8)}</text>}
        {Array.from({ length: Math.min(dots, 8) }, (_, d) => <circle key={d} className="dot" cx={x + w - 12 - d * 9} cy={y + 12} r={3} />)}
        {spins && <Core small working x={x + w - 34} y={y + 8} />}
      </g>
    );
  };
  // SVG text does not wrap, so a long name is cut to fit its box (the full text is in the label and the details)
  const fit = (text: string, room: number, perChar: number) => (text.length > room / perChar ? text.slice(0, Math.floor(room / perChar) - 1) + "…" : text);
  const box = (x: number, y: number, w: number, h: number, label: string) => <g className="zone"><rect x={x} y={y} width={w} height={h} rx={12} /><text className="note" x={x + 14} y={y + 20}>{label}</text></g>;
  return (
    <div className="map-scroll"><svg className="arch" viewBox={`-16 30 1218 ${baseY + H - 20}`} role="group" aria-label="Map of the application">
      <defs>
        <marker id="tip" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 L8 4 L0 8 z" /></marker>
        <linearGradient id="beam" x1="0" x2="1"><stop offset="0" stopColor="#7d9bff" stopOpacity="0" /><stop offset=".5" stopColor="#bfd0ff" /><stop offset="1" stopColor="#7d9bff" stopOpacity="0" /></linearGradient>
      </defs>
      {box(X.intake - 9, 114, W + 18, row(4) + H + 12 - 114, "Area 1 · Files")}
      {box(X.flow - 8, 114, X.check + W + 16 - X.flow, bottom - 114, "Area 2 · Checking")}
      {box(X.you - 8, 114, W + 16, row(4) + H + 12 - 114, "Area 3 · Claims")}
      {box(X.agent - 8, lane(0) - 30, 246, lane((audits ? first : agents.length) - 1) + H + 38 - lane(0), PARTS.investigator.area)}
      {audits > 0 && box(X.agent - 8, lane(first) - 30, 246, lane(agents.length - 1) + H + 38 - lane(first), PARTS.auditor.area)}
      <text className="note" x={X.check} y={row(0) - 30}>Weak answers go back once</text>
      <text className="note" x={X.flow} y={toolY - 8}>Tools the investigators and auditors choose from</text>
      <text className="note" x={toolX(5)} y={toolY - 8}>Auditors only</text>
      {Object.entries(wires).filter(([id]) => !offline || !id.endsWith("Model")).map(([id, d]) => <path key={id} className={"wire" + (id === "loop" ? " loop" : "")} d={d} markerEnd="url(#tip)" />)}
      {agents.map((c, n) => <g key={c}><path className="wire" d={toAgent(n)} /><path className="wire" d={toVerify(n)} />{!offline && <path className="wire" d={toModel(n)} />}</g>)}
      {TOOLS.map((name, n) => <path key={name} className="wire" d={toData(n)} />)}
      {flows.map((d) => <path key={d} className={"wire on" + (moving ? " flowing" : "")} d={d} />)}
      {node("model", ...spot.model, "engine", offline || !status.model ? "Language model" : `Language model · ${modelName(status.model)}`, PARTS.model.job, notes.model, !offline && (e?.kind === "model" || ["plan", "read"].includes(busy)))}
      {TOOLS.map((name, n) => node("tool:" + name, toolX(n), toolY, TOOL_W, "code", TOOL_NAME[name], used(name) ? `Used ${used(name)}×` : "Not used yet", "", t === n, 42))}
      {agents.map((c, n) => { const d = doing(c), p = PARTS[isAudit(c) ? "auditor" : "investigator"]; return node("case:" + c, X.agent, lane(n), 230, p.kind, agentName(agents, c), p.job, d.note, d.busy || active === "case:" + c, H, d.tools); })}
      {Object.entries(spot).filter(([id]) => id !== "model").map(([id, [x, y, w]]) => node(id, x, y, w, PARTS[id].kind, PARTS[id].name, PARTS[id].job, notes[id] ?? (offline && usesAi(PARTS[id].kind) && !INTAKE.includes(id) && !AFTER.includes(id) ? "Fixed rules this time" : PARTS[id].area), busy === id || (id === "vision" && active === "ocr") || (id === "database" && (t >= 0 || active === "scan"))))}
      {flows.flatMap((d, n) => [0, 1, 2, 3].map((tail) => <circle key={`${now} ${n} ${tail}`} className="pulse" r={6 - tail * 1.3} style={{ offsetPath: `path("${d}")`, animationDelay: `${tail * 60}ms`, fillOpacity: 1 - tail * .22 }} />))}
    </svg></div>
  );
}

function Detail({ generic, id, agents, past, models, offline, status, files }: { generic: boolean; id: string; agents: string[]; past: TraceEvent[]; models: string; offline: boolean; status: Status; files: FileRow[] }) {
  const supplier = id.startsWith("case:") ? id.slice(5) : "";
  const tool = id.startsWith("tool:") ? id.slice(5) : "";
  const p: Part = tool ? {
    name: TOOL_NAME[tool], kind: "code", job: "", area: "", does: TOOLS.indexOf(tool) > 4 ? "A tool only the auditors have. The auditor decides when to use it." : "A tool the investigators and auditors can choose. The agent decides when to use it and what to ask for.",
    limit: tool === "propose_finding" ? "It only proposes: code checks the proof and works out the amount." : "It can only read, never change anything.",
  } : supplier ? { ...PARTS[isAudit(supplier) ? "auditor" : "investigator"], name: agentName(agents, supplier) } : PARTS[id];
  const mine = past.filter((e) => (tool ? e.tool === tool : id === "model" ? e.kind === "model" : part(e) === id && e.kind !== "model"));
  const intake = INTAKE.includes(id);
  const still = intake || ["question", "queue", "database"].includes(id) || (!generic && AFTER.includes(id));
  const which = ["vision", "ocr"].includes(id) ? modelName(status.vision) || "not set" : ["copy", "reader"].includes(id) ? modelName(status.model) || "not set" : models;
  return (
    <div className="panel detail-part">
      <div><h2>{p.name}</h2>
        <p><i className={"key k-" + p.kind} /> {offline && usesAi(p.kind) && !intake ? "Offline rules in this run" : KIND[p.kind]}{usesAi(p.kind) && (intake || !offline) && `, ${which}`}</p>
        {supplier && <p><b>Supplier it checks:</b> {supplier.replace("Audit · ", "")}</p>}
        {p.area && <p><b>Area it covers:</b> {p.area}</p>}
        <p>{p.does}</p><p className="lead">{p.limit}</p>
        {id === "person" && <button onClick={() => go("decide")}>Decide the cases</button>}
        {id === "letters" && <button onClick={() => go("claim")}>Open the claims</button>}
        {intake && <button className="quiet" onClick={() => go("dashboard")}>See your files</button>}</div>
      <div><h2>{generic ? "What it does in a typical run" : "What it did in this run"}</h2>
        {mine.length ? <ol className="did">{mine.map((e, i) => <li key={i} className={e.kind + " " + (e.verdict ?? "")}>{(tool || id === "model") && <b>{agentName(agents, e.case!)}: </b>}{say(e)}</li>)}</ol>
          : <p className="lead">{generic && intake ? "This part works when you add files, before any check." : intake ? `This part works when you add files, not during a check. You have ${files.length} files: ${files.filter((f) => f.kind === "invoice").length} invoices, ${files.filter((f) => f.scan).length} read from the page image.`
            : still ? "This part does not record steps. Your decisions are on the History screen." : "Nothing up to this step. Play on, or move along the timeline."}</p>}</div>
    </div>
  );
}

/** Every AI agent by name: its area, its job, what it may not do, and the AI calls it has really made. */
function Team({ usage }: { usage: Usage | null }) {
  return (
    <div className="panel team">
      <h2>Your AI agents</h2>
      <p className="lead">The investigator and the auditor choose their own next step and tools, and there can be one of each per supplier. Every other agent does one task when it is its turn. Code checks their work, and you decide.</p>
      {TEAM.map(([area, ids]) => <div key={area}><h3>{area}</h3>
        <div className="scroll"><table className="grid">
          <thead><tr><th>Agent</th><th>Area it covers</th><th>What it does</th><th>What it cannot do</th><th className="num">AI calls so far</th></tr></thead>
          <tbody>{ids.map((id) => { const p = PARTS[id]; return (
            <tr key={id}><td><i className={"key k-" + p.kind} /><b>{p.name}</b><small>{KIND[p.kind]}</small></td><td>{p.area}</td><td>{p.does}</td><td>{p.limit}</td>
              <td className="num">{usage ? n(usage.parts.find((u) => u.part === p.usage)?.calls ?? 0) : "–"}</td></tr>); })}</tbody>
        </table></div></div>)}
    </div>
  );
}

const n = (x: number) => x.toLocaleString("en-US");
/** Every real AI call the app made, by the part that made it. Answers read from the cache cost nothing and are not counted. */
function Tokens({ usage: u }: { usage: Usage }) {
  const top = Math.max(1, ...u.parts.map((p) => p.tokens));
  return (
    <div className="panel tokens">
      <h2>AI tokens used</h2>
      <p className="lead">Every call to the AI model, by the agent that made it. A file or quote read before is answered from the cache and costs nothing.</p>
      <dl className="token-totals">
        <div><dt>All time</dt><dd>{n(u.total.tokens)}</dd><small>{n(u.total.calls)} calls · {n(u.total.input)} in · {n(u.total.output)} out</small></div>
        <div><dt>Today (UTC)</dt><dd>{n(u.today.tokens)}</dd><small>{n(u.today.calls)} calls · {n(u.today.input)} in · {n(u.today.output)} out</small></div>
      </dl>
      {u.parts.length ? <div className="scroll"><table className="grid">
        <thead><tr><th>Agent</th><th className="num">Calls</th><th className="num">Tokens in</th><th className="num">Tokens out</th><th className="num">Total</th><th>Share</th></tr></thead>
        <tbody>{u.parts.map((p) => <tr key={p.part}><td>{Object.values(PARTS).find((x) => x.usage === p.part)?.name ?? p.part}</td><td className="num">{n(p.calls)}</td><td className="num">{n(p.input)}</td><td className="num">{n(p.output)}</td>
          <td className="num"><b>{n(p.tokens)}</b></td>
          <td><span className="share" title={`${Math.round((100 * p.tokens) / Math.max(1, u.total.tokens))}% of all tokens`}><i style={{ width: `${(100 * p.tokens) / top}%` }} /></span>
            <small>{Math.round((100 * p.tokens) / Math.max(1, u.total.tokens))}%</small></td></tr>)}</tbody>
      </table></div> : <p className="lead">No AI calls are recorded yet. They are counted from now on.</p>}
    </div>
  );
}
