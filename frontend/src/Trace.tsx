import type { TraceEvent } from "./api";

export const TOOL: Record<string, string> = {
  read_invoice: "Opened invoice", list_payments: "Checked payments", read_purchase_order: "Opened purchase order",
  search_documents: "Searched contracts and emails", query_data: "Queried the data",
};
export const VERDICT = { confirmed: "Overpaid", dismissed: "Correct", needs_review: "Not sure" };

/** Everything the agent did, in order. Cases run in parallel, so their events are grouped. */
export function Trace({ events, running }: { events: TraceEvent[]; running: boolean }) {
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
    <aside className="trace" aria-label="What the AI did">
      <h2>What the AI did</h2>
      {!events.length && <p>{running ? "Starting." : "Each step will appear here."}</p>}
      <ol>
        {blocks.map((b, i) =>
          "step" in b ? (
            <li key={i} className={b.step.kind}>{b.step.kind === "objection" && <b>Verifier sent back {b.step.invoice}: </b>}{b.step.text}</li>
          ) : (
            <li key={i} className="case">
              <details open={running || undefined}>
                <summary>{b.name}<span className="tally">{tally(b.items)}</span></summary>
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
