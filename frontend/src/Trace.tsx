import { useEffect, useState } from "react";
import type { TraceEvent } from "./api";
import { Core } from "./ui";

const STAGES = ["Plan", "Read contracts", "Scan invoices", "Investigate", "Verify", "Report"];
/** Where a model works. The other stages are fixed code. */
const AI_STAGES = [0, 1, 3];
/** An invoice-only check has no contracts to read and nothing to investigate. */
const SKIPPED = [1, 3];
/** The furthest stage the events have reached. */
function reached(events: TraceEvent[]) {
  return events.reduce((top, e) => {
    const t = e.text ?? "";
    const n = e.kind === "done" ? 6 : e.kind === "objection" || t.startsWith("Verified") ? 4 : e.case ? 3 : t.startsWith("Scanned") ? 2 : /^(Read|Contract)/.test(t) ? 1 : 0;
    return Math.max(top, n);
  }, 0);
}

/** Suppliers whose agent has started and has not decided yet. */
export const atWork = (events: TraceEvent[]) =>
  new Set([...new Map(events.filter((e) => e.case).map((e) => [e.case!, e.kind]))].filter(([, kind]) => !["verdict", "error"].includes(kind)).map(([name]) => name));

export function Stages({ events, running, ai }: { events: TraceEvent[]; running: boolean; ai: boolean }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!running) return;
    const start = Date.now();
    setSeconds(0);
    const timer = setInterval(() => setSeconds(Math.round((Date.now() - start) / 1000)), 500);
    return () => clearInterval(timer);
  }, [running]);
  if (!running && !events.length) return null;
  const at = reached(events), short = events[0]?.flow === "invoice";
  const stages = STAGES.map((name, i) => ({ name, i })).filter(({ i }) => !short || !SKIPPED.includes(i));
  return (
    <div className={"stages" + (running ? " running" : "")}>
      {ai && <Core working={AI_STAGES.includes(at)} />}
      <div>
      <ol style={{ gridTemplateColumns: `repeat(${stages.length}, minmax(0, 1fr))` }}>{stages.map(({ name, i }, n) => {
        const s = i < at ? "done" : i === at && running ? "now" : "next";
        return <li key={name} className={s} aria-current={s === "now" ? "step" : undefined}><i>{s === "done" ? "✓" : s === "now" && ai && AI_STAGES.includes(i) ? <Core small working /> : n + 1}</i>{name}</li>;
      })}</ol>
      <p role="status">{running ? `Checking, ${seconds}s` : at === 6 ? "Check finished" : "Check stopped"}</p>
      </div>
    </div>
  );
}

export const TOOL: Record<string, string> = {
  read_invoice: "Opened invoice", list_payments: "Checked payments", read_purchase_order: "Opened purchase order",
  search_documents: "Searched contracts and emails", query_data: "Queried the data",
};
export const VERDICT = { confirmed: "Overpaid", dismissed: "Correct", needs_review: "Not sure" };

/** Everything the agent did, in order. Cases run in parallel, so their events are grouped. */
export function Trace({ events, running, ai }: { events: TraceEvent[]; running: boolean; ai: boolean }) {
  const blocks: ({ step: TraceEvent } | { name: string; items: TraceEvent[] })[] = [];
  let cases = new Map<string, TraceEvent[]>();
  for (const e of events) {
    if (e.case) {
      let items = cases.get(e.case);
      if (!items) {
        items = [];
        cases.set(e.case, items);
        blocks.push({ name: e.case, items });
      }
      items.push(e);
    } else if (e.kind !== "done" && e.kind !== "failed") {
      if (e.kind === "objection") cases = new Map(); // a second look opens new cases
      blocks.push({ step: e });
    }
  }
  return (
    <aside className="trace" aria-label="What happened">
      <h2>What happened, step by step</h2>
      {!events.length && <p>{ai ? <><Core small working /> The AI is planning the check.</> : running ? "Starting." : "Each step will appear here."}</p>}
      <ol>
        {blocks.map((b, i) =>
          "step" in b ? (
            <li key={i} className={b.step.kind}>{b.step.kind === "objection" && <b>Verifier sent back {b.step.invoice}: </b>}{b.step.text}</li>
          ) : (
            <li key={i} className="case">
              <details open={running || undefined}>
                <summary>{b.name}{ai && tally(b.items) === "working" && <Core small working />}<span className="tally">{tally(b.items)}</span></summary>
                <ol>
                  {b.items.filter((e) => e.kind !== "case" && e.kind !== "model").map((e, j) => (
                    <li key={j} className={e.kind + " " + (e.verdict ?? "")}>
                      {e.kind === "tool" ? (
                        <>{e.why && <span>{e.why}</span>}<small>{e.tool ? `${TOOL[e.tool] ?? e.tool}: ` : ""}{e.result}</small></>
                      ) : e.kind === "verdict" ? (
                        <><b>{VERDICT[e.verdict!]}: {e.invoice}.</b> {e.text}</>
                      ) : e.text}
                    </li>
                  ))}
                </ol>
              </details>
            </li>
          ),
        )}
      </ol>
    </aside>
  );
}

function tally(items: TraceEvent[]) {
  const n = (v: string) => items.filter((e) => e.verdict === v).length;
  const parts = [[n("confirmed"), "overpaid"], [n("dismissed"), "correct"], [n("needs_review"), "not sure"]].filter(([c]) => c);
  return parts.length ? parts.map(([c, w]) => `${c} ${w}`).join(", ") : items.some((e) => e.kind === "error") ? "not finished" : "working";
}
