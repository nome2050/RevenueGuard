export type Status = {
  mode: "model" | "offline"; model: string; contracts: number;
  vision: string; /** Invoiced so far, per currency. */ spend: Record<string, number>; invoices: number; payments: number; problems?: string[];
  /** A check is running or waiting. */
  running?: boolean; last_run_at?: string | null;
};
/** What a check compares: everything with the contract, or each invoice only with itself. */
export type Flow = "contract" | "invoice";
export type Finding = {
  id: string; check: string; supplier: string; invoice_no: string; invoice_date: string; po_number: string;
  related_invoice?: string | null; line_no?: number | null; description?: string; signal: string; reason: string;
  verdict: "confirmed" | "dismissed" | "needs_review"; amount: number; unpaid?: boolean; steps: { label: string; value: number }[];
  clause: { document: string; quote: string } | null; quote: string; quote_source: string | null;
  decision: "approved" | "rejected" | null; currency?: string;
};
export type TraceEvent = {
  kind: "step" | "case" | "tool" | "verdict" | "closed" | "objection" | "error" | "model" | "done" | "failed";
  /** How many contracts or cases there are in all, for the progress bar. */
  of?: number;
  text?: string; case?: string; why?: string; tool?: string; args?: Record<string, unknown>; result?: string;
  flow?: Flow; t?: number; seconds?: number; tokens?: number; model?: string; invoice?: string; verdict?: Finding["verdict"];
};
/** A check in the queue. by: the automatic job that asked for it, empty for a person. */
export type Job = { id: number; question: string; flow: Flow; by: string; state: "waiting" | "running" | "stopping" };
export type Queue = {
  current: (Job & { events: TraceEvent[]; seconds: number }) | null; waiting: Job[];
  last: { id: number; state: "done" | "failed" | "stopped"; error: string } | null;
};
export type Report = {
  question: string; mode: string; offline: boolean; stale?: boolean; flow?: Flow; found?: number; total: number; leads: number; confirmed: number; at: string;
  findings: Finding[]; trace: TraceEvent[]; gaps: string[]; emailed?: boolean; email_error?: string; email_held?: string[];
};
export type FileRow = {
  name: string; kind: "invoice" | "contract" | "amendment" | "email" | "payments" | "orders"; supplier: string; ref: string;
  scan: number; invoice_date: string | null; total: number | null; currency: string | null;
  /** Not read with certainty, and nobody has compared it with the document yet. */
  doubtful: number;
};
export type Mark = {
  finding: string; verdict: Finding["verdict"]; amount: number; currency?: string; invoice_no: string; label: string;
  page?: number; box?: [number, number, number, number]; row?: number;
};
export type FileView =
  | { type: "pages"; pages: number; scan: boolean; located: boolean; marks: Mark[] }
  | { type: "sheet"; rows: string[][]; marks: Mark[] }
  | { type: "text"; lines: string[]; marks: Mark[] };
export type Run = {
  id: number; at: string; question: string; mode: string; leads: number; confirmed: number; total: number; totals?: Record<string, number>;
  seconds: number | null; tools: number; model_calls: number; models: string[]; tokens: number; sent_back: number; failed: number;
};
export type AuditRow = { at: string; actor: string; action: string; detail: string };
export type Letter = { supplier: string; lang: string; subject: string; body: string; total: number; totals: Record<string, number>; items: number; to: string };
type UsageRow = { calls: number; input: number; output: number; tokens: number };
export type Usage = { parts: (UsageRow & { part: string })[]; total: UsageRow; today: UsageRow };
export type ClaimStatus = "draft" | "sent" | "response" | "disputed" | "agreed" | "paid" | "closed";
/** In the order a claim usually moves. "sent" waits for the supplier's reply. */
export const CLAIM: Record<ClaimStatus, string> = {
  draft: "Draft", sent: "Awaiting reply", response: "Response received", disputed: "Disputed", agreed: "Agreed", paid: "Paid back", closed: "Closed",
};
export type Claim = {
  finding_id: string; supplier: string; invoice_no: string; amount: number; status: ClaimStatus; note: string;
  received: number | null; sent_at: string | null; updated_at: string | null; overdue?: boolean; currency?: string;
};
export type Settings = {
  host: string; port: number; security: "starttls" | "ssl" | "none"; username: string; sender: string; sender_name: string; cc: string;
  send_mode: "manual" | "auto"; has_password: boolean; password?: string;
  /** Auto mode sends a supplier's email only up to this total. 0: no limit. */
  auto_limit: number;
  /** Most model calls one check may make. 0: no limit. */
  ai_budget: number;
};
export type WhoAmI = { password_set: boolean; signed_in: boolean };
export type Check = { check: string; block: string; status: "pass" | "fail" | "review" | "explained" | "skipped"; expected: number | null; actual: number | null; difference: number | null; detail: string; finding: string | null };
export type InvoiceView = {
  invoice: { invoice_no: string; supplier: string; invoice_date: string; po_number: string; note: string; tax: number; tax_rate: number | null; total: number; currency: string; document: string };
  details: { doubts?: string[] } & Partial<Record<"buyer" | "supplier_address" | "buyer_address" | "supplier_vat" | "buyer_vat" | "account_no" | "reference" | "supply_date" | "due_date", string>>;
  lines: { line_no: number; code: string; description: string; quantity: number; unit_price: number; amount: number }[];
  payments: { payment_id: string; payment_date: string; amount: number; type: string; memo: string }[];
  contracts: string[]; email: string; checks: Check[];
};
export type Contact = { supplier: string; email: string; suggested: string };
export type Imap = { host: string; port: number; security: "ssl" | "starttls" | "none"; username: string; folder: string; has_imap_password: boolean; password?: string };
/** A supplier's answer read from the inbox, with what the AI made of it. */
export type Reply = {
  message_id: string; finding_ids: string[]; received_at: string; sender: string; subject: string; excerpt: string;
  suggested_status: ClaimStatus; summary: string; amount: number | null; draft: string; replied_at: string | null;
};
type ReplyCheck = { checked: number; new: number; moved: number };
/** Checks that start on their own. daily_check_at is "HH:MM" in the server's time, or "" for off. */
export type Automation = { check_after_upload: boolean; replies_every_minutes: number; daily_check_at: string };

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let r: Response;
  try {
    r = await fetch("/api" + path, init);
  } catch {
    throw new Error("The server is not answering. Check that run.py is still running.");
  }
  // The session ended (12 hours, or signed out in another tab): reloading shows the sign-in screen
  if (r.status === 401 && !path.startsWith("/auth/")) location.reload();
  if (!r.ok) {
    const detail = (await r.json().catch(() => null))?.detail;
    throw new Error(typeof detail === "string" ? detail : `The server answered with error ${r.status}.`);
  }
  return r.json();
}
const json = (body: unknown, method = "POST"): RequestInit => ({
  method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});

export const api = {
  status: () => call<Status>("/status"),
  report: () => call<Report | null>("/report"),
  files: () => call<FileRow[]>("/files"),
  view: (name: string) => call<FileView>(`/files/${encodeURIComponent(name)}/view`),
  runs: () => call<Run[]>("/runs"),
  audit: () => call<AuditRow[]>("/audit"),
  usage: () => call<Usage>("/usage"),
  letters: () => call<Letter[]>("/letters"),
  /** AI, only on a click: the email writer rewrites one letter as a person would; code checks its facts */
  writeLetter: (supplier: string) => call<Letter>("/letters/write", json({ supplier })),
  claims: () => call<Claim[]>("/claims"),
  invoice: (no: string) => call<InvoiceView>(`/invoices/${encodeURIComponent(no)}`),
  /** A person compared a doubtful invoice with its document and found it right. */
  invoiceChecked: (no: string) => call<InvoiceView>(`/invoices/${encodeURIComponent(no)}/checked`, { method: "POST" }),
  claimStatus: (ids: string[], status: ClaimStatus, note = "", received?: number | null) => call<Claim[]>("/claims/status", json({ ids, status, note, received })),
  send: (supplier: string, subject: string, body: string) => call<Claim[]>("/claims/send", json({ supplier, subject, body })),
  settings: () => call<Settings>("/settings"),
  saveSettings: (s: Partial<Settings>) => call<Settings>("/settings", json(s, "PUT")),
  testEmail: (to: string) => call<{ ok: boolean }>("/settings/test", json({ to })),
  imap: () => call<Imap>("/settings/imap"),
  saveImap: (s: Partial<Imap>) => call<Imap>("/settings/imap", json(s, "PUT")),
  testImap: () => call<{ ok: boolean; messages: number }>("/settings/imap/test", { method: "POST" }),
  checkReplies: () => call<ReplyCheck>("/claims/check-replies", { method: "POST" }),
  replies: () => call<Reply[]>("/claims/replies"),
  sendReply: (id: string, body: string) => call<Reply[]>(`/claims/replies/${encodeURIComponent(id)}/send`, json({ body })),
  automation: () => call<Automation>("/automation"),
  saveAutomation: (a: Automation) => call<Automation>("/automation", json(a, "PUT")),
  contacts: () => call<Contact[]>("/contacts"),
  saveContacts: (emails: Record<string, string>) => call<Contact[]>("/contacts", json(emails, "PUT")),
  sample: () => call<Status>("/sample", { method: "POST" }),
  clear: () => call<Status>("/clear", { method: "POST" }),
  upload: (files: FileList) => {
    const form = new FormData();
    for (const f of files) form.append("files", f);
    return call<Status>("/upload", { method: "POST", body: form });
  },
  decide: (ids: string[], decision: "approved" | "rejected" | "open") => call<Report>("/decisions", json({ ids, decision })),
  translate: (text: string) => call<{ text: string; to: string }>("/translate", json({ text })),
  whoami: () => call<WhoAmI>("/auth/whoami"),
  login: (password: string) => call<WhoAmI>("/auth/login", json({ password })),
  setup: (token: string, password: string) => call<WhoAmI>("/auth/setup", json({ token, password })),
  logout: () => call<WhoAmI>("/auth/logout", { method: "POST" }),
  changePassword: (current: string, next: string) => call<{ ok: boolean }>("/auth/password", json({ current, new: next })),
  queue: () => call<Queue>("/queue"),
  enqueue: (question: string, flow: Flow) => call<Queue>("/queue", json({ question, flow })),
  /** Stops the running check, or takes a waiting one out of the queue. */
  stop: (id: number) => call<Queue>(`/queue/${id}`, { method: "DELETE" }),
};

export const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** An amount in its own currency. */
export const cash = (n: number, currency?: string | null) => (currency === "USD" ? "$" : currency ? currency + "\u00a0" : "") + (Number.isInteger(n) ? n.toLocaleString("en-US") : money(n));
type Priced = { currency?: string | null };
/** Totals per currency, largest first. Two currencies are never added together. */
export function totals<T extends Priced>(list: T[], of: (x: T) => number): Record<string, number> {
  const t: Record<string, number> = {};
  for (const x of list) if (of(x)) t[x.currency ?? ""] = (t[x.currency ?? ""] ?? 0) + of(x);
  return t;
}
export const cashes = (t: Record<string, number>) => Object.entries(t).sort((a, b) => b[1] - a[1]).map(([c, n]) => cash(n, c)).join(" + ") || "0";

export const fileUrl = (name: string, rest: string) => `/api/files/${encodeURIComponent(name)}/${rest}`;
const TYPES = [
  { check: "duplicate", name: "Duplicate payments" }, { check: "price", name: "Prices above contract" },
  { check: "fee", name: "Charges not allowed" }, { check: "discount", name: "Discounts missed" },
  { check: "math", name: "Invoice does not add up" }, { check: "tax", name: "Wrong tax" }, { check: "rule", name: "Contract rule" },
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
export const casePath = (id: string) => "decide/" + encodeURIComponent(id);
export const findingPath = (f: Finding) => casePath(f.id);
export const modelName = (id: string) => id.split(/[:/]/).pop()!;
/** Move to another screen. The address keeps the place, so Back and reload work. */
export const go = (path: string) => { location.hash = "/" + path; };
/** Saves a decision. True once it is saved, false if it failed (the error is shown). */
export type Decide = (ids: string[], d: "approved" | "rejected" | "open") => Promise<boolean>;
