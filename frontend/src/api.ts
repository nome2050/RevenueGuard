export type Status = {
  mode: "model" | "offline"; model: string; contracts: number;
  vision: string; currency: string; spend: number; invoices: number; payments: number; problems?: string[];
};
/** What a check compares: everything with the contract, or each invoice only with itself. */
export type Flow = "contract" | "invoice";
export type Finding = {
  id: string; check: string; supplier: string; invoice_no: string; invoice_date: string; po_number: string;
  related_invoice?: string | null; line_no?: number | null; description?: string; signal: string; reason: string;
  verdict: "confirmed" | "dismissed" | "needs_review"; amount: number; unpaid?: boolean; steps: { label: string; value: number }[];
  clause: { document: string; quote: string } | null; quote: string; quote_source: string | null;
  decision: "approved" | "rejected" | null;
};
export type TraceEvent = {
  kind: "step" | "case" | "tool" | "verdict" | "objection" | "error" | "model" | "done" | "failed";
  text?: string; case?: string; why?: string; tool?: string; args?: Record<string, unknown>; result?: string;
  flow?: Flow; t?: number; seconds?: number; tokens?: number; model?: string; invoice?: string; verdict?: Finding["verdict"];
};
export type Report = {
  question: string; mode: string; offline: boolean; stale?: boolean; flow?: Flow; found?: number; total: number; leads: number; confirmed: number; at: string;
  findings: Finding[]; trace: TraceEvent[]; gaps: string[];
};
export type FileRow = {
  name: string; kind: "invoice" | "contract" | "amendment" | "email" | "payments" | "orders"; supplier: string; ref: string;
  scan: number; invoice_date: string | null; total: number | null;
};
export type Mark = {
  finding: string; verdict: Finding["verdict"]; amount: number; invoice_no: string; label: string;
  page?: number; box?: [number, number, number, number]; row?: number;
};
export type FileView =
  | { type: "pages"; pages: number; scan: boolean; located: boolean; marks: Mark[] }
  | { type: "sheet"; rows: string[][]; marks: Mark[] }
  | { type: "text"; lines: string[]; marks: Mark[] };
export type Run = {
  id: number; at: string; question: string; mode: string; leads: number; confirmed: number; total: number;
  seconds: number | null; tools: number; model_calls: number; models: string[]; tokens: number; sent_back: number; failed: number;
};
export type AuditRow = { at: string; actor: string; action: string; detail: string };
export type Letter = { supplier: string; lang: string; subject: string; body: string; total: number; items: number };

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let r: Response;
  try {
    r = await fetch("/api" + path, init);
  } catch {
    throw new Error("The server is not answering. Check that run.py is still running.");
  }
  if (!r.ok) {
    const detail = (await r.json().catch(() => null))?.detail;
    throw new Error(typeof detail === "string" ? detail : `The server answered with error ${r.status}.`);
  }
  return r.json();
}
let currency = "";
const withCurrency = (s: Status) => { currency = s.currency; return s; };
const json = (body: unknown): RequestInit => ({
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});

export const api = {
  status: () => call<Status>("/status").then(withCurrency),
  report: () => call<Report | null>("/report"),
  files: () => call<FileRow[]>("/files"),
  view: (name: string) => call<FileView>(`/files/${encodeURIComponent(name)}/view`),
  runs: () => call<Run[]>("/runs"),
  audit: () => call<AuditRow[]>("/audit"),
  letters: () => call<Letter[]>("/letters"),
  sample: () => call<Status>("/sample", { method: "POST" }).then(withCurrency),
  clear: () => call<Status>("/clear", { method: "POST" }).then(withCurrency),
  upload: (files: FileList) => {
    const form = new FormData();
    for (const f of files) form.append("files", f);
    return call<Status>("/upload", { method: "POST", body: form }).then(withCurrency);
  },
  decide: (ids: string[], decision: "approved" | "rejected" | "open") => call<Report>("/decisions", json({ ids, decision })),
  async investigate(question: string, flow: Flow, onEvent: (e: TraceEvent) => void) {
    const r = await fetch("/api/investigate", json({ question, flow }));
    if (!r.ok || !r.body) throw new Error((await r.json().catch(() => null))?.detail ?? "The investigation could not start.");
    const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
    let rest = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const lines = (rest + value).split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines) if (line) onEvent(JSON.parse(line));
    }
  },
};

export const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** An amount in the currency of the invoices. */
export const cash = (n: number) => (currency === "USD" ? "$" : currency && currency + "\u00a0") + (Number.isInteger(n) ? n.toLocaleString("en-US") : money(n));

export const fileUrl = (name: string, rest: string) => `/api/files/${encodeURIComponent(name)}/${rest}`;
export const TYPES = [
  { check: "duplicate", name: "Duplicate payments" }, { check: "price", name: "Prices above contract" },
  { check: "fee", name: "Charges not allowed" }, { check: "discount", name: "Discounts missed" },
  { check: "math", name: "Invoice does not add up" }, { check: "tax", name: "Wrong tax" },
];
export const typeName = (check: string) => TYPES.find((t) => t.check === check)?.name ?? check;
export const state = (f: Finding) =>
  f.decision ?? (f.verdict === "confirmed" ? "error" : f.verdict === "needs_review" ? "judge" : "fine");
export const STATE: Record<string, string> = {
  error: "Overpaid", judge: "Not sure", fine: "Correct", approved: "Claiming back", rejected: "Not claiming",
};
export const canDecide = (f: Finding) => f.verdict !== "dismissed" && f.amount > 0;
/** What still needs a yes or no from a person, largest first. */
export const waiting = (findings: Finding[]) => findings.filter((f) => f.verdict !== "dismissed" && f.amount > 0 && !f.decision);
export const findingPath = (f: Finding) => "findings/" + encodeURIComponent(f.id);
export const modelName = (id: string) => id.split(/[:/]/).pop()!;
/** Move to another screen. The address keeps the place, so Back and reload work. */
export const go = (path: string) => { location.hash = "/" + path; };
export type Decide = (ids: string[], d: "approved" | "rejected" | "open") => void;
