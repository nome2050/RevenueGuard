/** The four steps of the story, and the plain words for each finding. No React and no value imports, so node --test can load it. */
import type { Claim, Finding, TraceEvent } from "./api";

/** Money back so far. A claim marked paid with no amount recorded (several at once, or from a reply) was paid in full. */
export const recovered = (claims: Pick<Claim, "status" | "amount" | "received">[]) =>
  claims.reduce((t, c) => t + (c.received ?? (c.status === "paid" ? c.amount : 0)), 0);

export type Step = "files" | "check" | "decide" | "claim";
export const STEPS: [Step, string][] = [["files", "Files"], ["check", "Check"], ["decide", "Decide"], ["claim", "Claim"]];

/** Old addresses still work: each belongs to the step that replaced it. Other pages are not steps. */
const ALIASES: Record<string, Step> = { files: "files", check: "check", investigate: "check", decide: "decide", findings: "decide", claim: "claim", letters: "claim" };
export const stepOf = (page: string): Step | null => ALIASES[page] ?? null;

/** Where to open the app: the step where the person left off. */
export function landing(s: { invoices: number; checked: boolean; firstWaiting?: string }): string {
  if (!s.invoices) return "files";
  if (!s.checked) return "check";
  return s.firstWaiting ? "decide/" + encodeURIComponent(s.firstWaiting) : "claim";
}

/** [what it is when sure, what it is when not sure], with {s} supplier, {i} invoice, {p} paid or billed. */
const TITLES: Record<string, [string, string]> = {
  duplicate: ["{s} was {p} twice for {i}", "{s} may have been {p} twice for {i}"],
  price: ["{s} charged more than the contract price on {i}", "{s} may have charged more than the contract price on {i}"],
  fee: ["{s} added a charge the contract does not allow on {i}", "{s} may have added a charge the contract does not allow on {i}"],
  discount: ["{s} did not give the discount the contract promises on {i}", "{s} may not have given the discount the contract promises on {i}"],
  math: ["{i} from {s} does not add up", "{i} from {s} may not add up"],
  tax: ["{s} charged too much tax on {i}", "{s} may have charged too much tax on {i}"],
  rule: ["{s} did not follow the contract on {i}", "{s} may not have followed the contract on {i}"],
};

export function plainTitle(f: Pick<Finding, "check" | "supplier" | "invoice_no" | "verdict" | "unpaid"> & { signal?: string }): string {
  const [sure, unsure] = TITLES[f.check] ?? ["{i} from {s} looked wrong", "{i} from {s} may be wrong"];
  // A case found to be correct must never read as an accusation.
  return (f.verdict === "dismissed" ? "{i} from {s} looked wrong but is correct" : f.verdict === "needs_review" ? unsure : sure)
    .replace("{s}", f.supplier).replace("{i}", f.invoice_no).replace("{p}", f.unpaid ? "billed" : "paid")
    + (f.check === "rule" && f.verdict !== "dismissed" && f.signal?.includes(":") ? `: ${f.signal.split(":")[0]}` : ""); // the rule's kind
}

/** One CSV cell. Text that starts like a formula gets a ' first, so a spreadsheet never runs what a supplier printed on an invoice. */
export const csvCell = (v: string | number) => `"${(/^[=+\-@\t\r]/.test(String(v)) ? "'" : "") + String(v).replace(/"/g, '""')}"`;

/** How far a check is, in percent, from the steps it really finished. It only moves forward. */
export function progress(events: Pick<TraceEvent, "kind" | "text" | "of" | "flow">[]): number {
  let at = 1, read = 0, closed = 0, cases = 0, second = false;
  for (const e of events) {
    const t = e.text ?? "";
    if (e.kind === "case") cases = e.of ?? cases;
    if (e.kind === "objection") second = true; // the second look is short and has its own small part
    const now = e.kind === "done" ? 100
      : e.kind === "closed" ? (second || !cases ? 0 : 35 + (50 * ++closed) / cases)
      : e.kind === "objection" ? 88
      : e.kind !== "step" ? 0
      : t.startsWith("Plan") ? 5
      : t.startsWith("Read ") ? 5 + (25 * ++read) / (e.of || read)
      : t.startsWith("Contract terms") ? 30
      : t.startsWith("Scanned") ? 35
      : t.startsWith("Verified") ? 90
      : /^(Supervisor|Critic)/.test(t) ? 94 : 0;
    at = Math.max(at, now);
  }
  return Math.round(at);
}
