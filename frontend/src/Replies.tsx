import { useEffect, useState, type ReactNode } from "react";
import { Icon } from "./ui";
import { api, CLAIM, cash, type Claim, type Imap, type Reply, type Settings } from "./api";

type Result = { ok: boolean; text: string } | null;
const said = (r: Result) => r && <p className={"result-line " + (r.ok ? "ok" : "bad")} role="status"><Icon name={r.ok ? "check" : "alert"} />{r.text}</p>;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Claims page: read the suppliers' replies from the inbox, and answer each one by hand. */
export function ClaimReplies({ claims, settings, onChanged }: { claims: Claim[]; settings: Settings | null; onChanged: () => Promise<void> }) {
  const [list, setList] = useState<Reply[]>([]);
  const [result, setResult] = useState<Result>(null);
  const [working, setWorking] = useState(false);
  useEffect(() => { api.replies().then(setList, (e) => setResult({ ok: false, text: (e as Error).message })); }, []);
  const check = async () => {
    setWorking(true);
    try {
      const r = await api.checkReplies();
      setList(await api.replies());
      await onChanged();
      setResult({ ok: true, text: r.new ? `${plural(r.new, "new reply", "new replies")} in ${plural(r.checked, "message", "messages")}. ${plural(r.moved, "claim", "claims")} moved on.` : `No new replies in ${plural(r.checked, "message", "messages")}.` });
    } catch (e) { setResult({ ok: false, text: (e as Error).message }); } finally { setWorking(false); }
  };
  // Grouped by the claims a reply is about: one letter can cover several invoices.
  const groups = [...new Set(list.map((r) => r.finding_ids.join(" ")))];
  const name = (ids: string) => ids.split(" ").map((id) => claims.find((c) => c.finding_id === id)).filter(Boolean)
    .map((c) => `${c!.invoice_no} · ${c!.supplier} · ${cash(c!.amount, c!.currency)}`).join(", ");
  return (
    <div className="panel replies">
      <h2><Icon name="letters" />Supplier replies <small>{list.length ? plural(list.length, "reply", "replies") : ""}</small></h2>
      <div className="actions">
        <button disabled={working} onClick={check}><Icon name="search" />{working ? "Checking…" : "Check replies"}</button>
        <small>Reads the inbox set up in <a href="#/settings/email">Settings</a>. Nothing is sent: you answer each reply yourself.</small>
      </div>
      {said(result)}
      {groups.map((ids) => (
        <section key={ids} className="reply-group">
          <h3>{name(ids) || "A claim that was removed"}</h3>
          {list.filter((r) => r.finding_ids.join(" ") === ids).map((r) => <ReplyCard key={r.message_id} reply={r} currency={claims.find((c) => r.finding_ids.includes(c.finding_id))?.currency} settings={settings} onSent={setList} />)}
        </section>
      ))}
    </div>
  );
}

function ReplyCard({ reply, currency, settings, onSent }: { reply: Reply; currency?: string; settings: Settings | null; onSent: (r: Reply[]) => void }) {
  const [text, setText] = useState(reply.draft);
  const [copied, setCopied] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const why = reply.replied_at ? `Answered on ${reply.replied_at.slice(0, 10)}` : !settings?.host || !settings?.sender ? "Set up email in Settings first" : !text.trim() ? "Write an answer first" : "";
  const send = async () => {
    if (!confirm(`Send this answer to ${reply.sender} now? Once sent it cannot be taken back.`)) return;
    setSending(true);
    try { onSent(await api.sendReply(reply.message_id, text)); setError(""); } catch (e) { setError((e as Error).message); } finally { setSending(false); }
  };
  return (
    <article className="reply">
      <p className="reply-head"><b>{reply.subject || "(no subject)"}</b><span>{reply.sender} · {reply.received_at.slice(0, 16)}</span>
        <span className={"claim c-" + reply.suggested_status} title="What the reply suggests">{CLAIM[reply.suggested_status]}</span>
        {reply.amount != null && <span>{cash(reply.amount, currency)} received</span>}</p>
      {reply.summary && <p><Icon name="sparkles" />{reply.summary}</p>}
      <details><summary>Their email</summary><pre dir="auto">{reply.excerpt}</pre></details>
      <textarea aria-label={`Answer to ${reply.sender}`} dir="auto" value={text} onChange={(e) => { setText(e.target.value); setCopied(false); }} placeholder="Your answer" />
      <div className="actions">
        <button disabled={!!why || sending} title={why} onClick={send}><Icon name="send" />{sending ? "Sending…" : "Send reply"}</button>
        <button className="quiet" disabled={!text} onClick={() => navigator.clipboard.writeText(text).then(() => setCopied(true))}>{copied ? "Copied" : "Copy"}</button>
        {why && <small>{why}.</small>}
        {error && <small className="bad" role="alert">{error}</small>}
      </div>
    </article>
  );
}

/** Settings, Email delivery: the inbox the replies are read from. Same password rules as the mail server. */
export function InboxSettings() {
  const [saved, setSaved] = useState<Imap | null>(null);
  const [s, setS] = useState<Imap | null>(null);
  const [password, setPassword] = useState("");
  const [result, setResult] = useState<Result>(null);
  const [working, setWorking] = useState("");
  useEffect(() => { api.imap().then((i) => { setSaved(i); setS(i); }, (e) => setResult({ ok: false, text: (e as Error).message })); }, []);
  if (!saved || !s) return said(result);
  const set = (k: keyof Imap, v: string | number) => { setS({ ...s, [k]: v }); setResult(null); };
  const keys: (keyof Imap)[] = ["host", "port", "security", "username", "folder"];
  const dirty = !!password || keys.some((k) => s[k] !== saved[k]);
  const serverChanged = s.host !== saved.host || s.username !== saved.username;
  const problems: Partial<Record<keyof Imap, string>> = {
    ...((s.port < 1 || s.port > 65535) && { port: "Between 1 and 65535" }),
    ...(s.username && serverChanged && saved.has_imap_password && !password && { password: "The server changed: type the password again" }),
  };
  const save = async () => {
    setWorking("save");
    try { const n = await api.saveImap({ ...s, password }); setPassword(""); setSaved(n); setS(n); setResult({ ok: true, text: "Inbox settings saved." }); }
    catch (e) { setResult({ ok: false, text: (e as Error).message }); } finally { setWorking(""); }
  };
  const test = async () => {
    setWorking("test");
    try { const r = await api.testImap(); setResult({ ok: true, text: `Connected to ${saved.host}: ${saved.folder} holds ${plural(r.messages, "message", "messages")}.` }); }
    catch (e) { setResult({ ok: false, text: (e as Error).message }); } finally { setWorking(""); }
  };
  const field = (k: keyof Imap, label: string, input: ReactNode, hint?: string) => (
    <label className={"field" + (problems[k] ? " bad" : "")}>{label}{input}<small>{problems[k] ?? hint ?? " "}</small></label>
  );
  const ready = !!saved.host;
  return (
    <form className="panel" onSubmit={(e) => { e.preventDefault(); if (!Object.keys(problems).length) save(); }}>
      <div className="section-head"><div><h2><Icon name="server" />Inbox (IMAP)</h2>
        <p className="lead">Where suppliers' replies arrive, for example outlook.office365.com or imap.gmail.com on port 993 with SSL. It is only read, never changed, and nothing is sent from it.</p></div>
        <span className={"status-pill " + (ready ? "ok" : "off")}>{ready ? "Configured" : "Not set up"}</span></div>
      <div className="form-grid">
        {field("host", "Server", <input value={s.host} onChange={(e) => set("host", e.target.value.trim())} placeholder="imap.example.com" />)}
        {field("port", "Port", <input type="number" value={s.port} onChange={(e) => set("port", +e.target.value)} />, "993 for SSL, 143 for STARTTLS")}
        {field("security", "Security", <select value={s.security} onChange={(e) => set("security", e.target.value)}>
          <option value="ssl">SSL/TLS</option><option value="starttls">STARTTLS</option><option value="none">None (not encrypted)</option></select>, s.security === "none" ? "The password and emails cross the network unencrypted" : undefined)}
        {field("username", "User name", <input value={s.username} autoComplete="username" onChange={(e) => set("username", e.target.value.trim())} placeholder="Often your email address" />)}
        {field("password", "Password", <input type="password" value={password} autoComplete="new-password" onChange={(e) => { setPassword(e.target.value); setResult(null); }}
          placeholder={saved.has_imap_password && !serverChanged ? "•••••••• saved" : "IMAP or app password"} />, saved.has_imap_password && !serverChanged ? "Leave empty to keep the saved one" : "Stored on the server only, never shown again")}
        {field("folder", "Folder", <input value={s.folder} onChange={(e) => set("folder", e.target.value)} placeholder="INBOX" />)}
      </div>
      <div className="danger-row">
        <button type="button" className="quiet" disabled={!ready || dirty || !!working} title={dirty ? "Save first: the test uses the saved settings" : ""} onClick={test}><Icon name="server" />{working === "test" ? "Connecting…" : "Test connection"}</button>
        {dirty && <small>Save first: the test uses the saved settings.</small>}
      </div>
      {said(result)}
      {dirty && <div className="save-bar"><span>You have unsaved changes.</span><span className="actions">
        <button type="button" className="quiet" onClick={() => { setS(saved); setPassword(""); }}>Discard</button>
        <button disabled={!!Object.keys(problems).length || !!working}>{working === "save" ? "Saving…" : "Save changes"}</button></span></div>}
    </form>
  );
}
