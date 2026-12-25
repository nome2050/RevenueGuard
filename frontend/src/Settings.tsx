import { useEffect, useMemo, useState, type ReactNode } from "react";
import { api, cashes, modelName, type Contact, type Settings as Smtp, type Status } from "./api";
import { useAccount } from "./Login";
import { AiBudget, Security } from "./Security";
import { ACCENTS, Icon, PageHeader, type Theme } from "./ui";
import { InboxSettings } from "./Replies";
import { Automation } from "./Automation";

type Section = "appearance" | "email" | "contacts" | "automation" | "data" | "security";
const EMAIL = /^[\w.+-]+@[\w-]+(\.[\w-]+)+$/;

/** The settings console: one section at a time, each saying whether it is set up. */
export function Settings({ section, theme, setTheme, status, busy, onSaved, onSample, onClear }: {
  section: string; theme: Theme; setTheme: (t: Theme) => void; status: Status; busy: boolean;
  onSaved: (s: Smtp) => void; onSample: () => void; onClear: () => void;
}) {
  const [saved, setSaved] = useState<Smtp | null>(null);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    api.settings().then(setSaved, (e) => setError((e as Error).message));
    api.contacts().then(setContacts, (e) => setError((e as Error).message));
  }, []);
  const here: Section = (["appearance", "email", "contacts", "automation", "data", "security"] as const).find((s) => s === section) ?? "email";
  const emailReady = !!saved?.host && !!saved?.sender;
  const missing = contacts.filter((c) => !c.email).length;
  const who = useAccount();
  const NAV: [Section, string, string, string, "ok" | "warn" | ""][] = [
    ["appearance", "palette", "Appearance", `${theme.mode === "system" ? "System" : theme.mode === "dark" ? "Dark" : "Light"} · ${theme.accent}`, ""],
    ["email", "send", "Email delivery", emailReady ? (saved!.send_mode === "auto" ? "Automatic sending" : "Send on click") : "Not set up", emailReady ? "ok" : "warn"],
    ["contacts", "users", "Supplier contacts", contacts.length ? (missing ? `${missing} of ${contacts.length} missing` : `All ${contacts.length} set`) : "No suppliers yet", contacts.length && !missing ? "ok" : contacts.length ? "warn" : ""],
    ["automation", "activity", "Automation", "Checks on their own", ""],
    ["data", "database", "AI & data", status.model ? modelName(status.model) : "Offline rules", status.model ? "ok" : "warn"],
    ["security", "shield", "Sign-in", who?.password_set ? "Password set" : "No password", who?.password_set ? "ok" : "warn"],
  ];

  return (
    <section className="settings">
      <PageHeader icon="settings" title="Settings" lead="How the app looks, how claims reach your suppliers, and what it runs on." />
      {error && <p className="notice bad" role="alert">{error}</p>}
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Settings sections">
          {NAV.map(([id, icon, name, sub, tone]) => (
            <a key={id} href={"#/settings/" + id} aria-current={here === id ? "page" : undefined}>
              <Icon name={icon} /><span>{name}<small>{sub}</small></span><i className={"dot " + tone} aria-hidden="true" />
            </a>
          ))}
        </nav>
        <div className="settings-body">
          {here === "appearance" && <Appearance theme={theme} setTheme={setTheme} />}
          {here === "email" && saved && <Email saved={saved} onSaved={(s) => { setSaved(s); onSaved(s); }} />}
          {here === "email" && <InboxSettings />}
          {here === "contacts" && <Contacts contacts={contacts} onSaved={setContacts} />}
          {here === "automation" && <Automation />}
          {here === "data" && <Data status={status} busy={busy} onSample={onSample} onClear={onClear} />}
          {here === "data" && saved && <AiBudget saved={saved} onSaved={setSaved} />}
          {here === "security" && <Security />}
        </div>
      </div>
    </section>
  );
}

export const Head = ({ icon, title, lead, pill }: { icon: string; title: string; lead: string; pill?: [string, "ok" | "warn" | "off"] }) => (
  <div className="section-head"><div><h2><Icon name={icon} />{title}</h2><p className="lead">{lead}</p></div>{pill && <span className={"status-pill " + pill[1]}>{pill[0]}</span>}</div>
);

function Appearance({ theme, setTheme }: { theme: Theme; setTheme: (t: Theme) => void }) {
  const MODES: [Theme["mode"], string, string, string][] = [
    ["light", "sun", "Light", "Bright surfaces, best in daylight and for printing."],
    ["dark", "moon", "Dark", "Dim surfaces for long sessions. Documents stay on white paper."],
    ["system", "monitor", "Match my computer", "Follows the light or dark setting of this computer."],
  ];
  const SWATCH = { blue: "#2745c4", teal: "#0f766e", violet: "#6d28d9" };
  return <>
    <div className="panel">
      <Head icon="sun" title="Theme" lead="Saved in this browser, so each person can choose their own." />
      <div className="choice-grid" role="radiogroup" aria-label="Theme">{MODES.map(([id, icon, name, text]) => (
        <label key={id} className="choice"><input type="radio" name="mode" checked={theme.mode === id} onChange={() => setTheme({ ...theme, mode: id })} />
          <b><Icon name={icon} />{name}</b><small>{text}</small></label>))}</div>
    </div>
    <div className="panel">
      <Head icon="palette" title="Accent colour" lead="The colour of buttons, links and the parts you can press. Result colours (red, amber, green) never change." />
      <div className="swatches" role="group" aria-label="Accent colour">{ACCENTS.map(([id, name]) => (
        <button key={id} className="swatch" aria-pressed={theme.accent === id} onClick={() => setTheme({ ...theme, accent: id })}><i style={{ background: SWATCH[id] }} />{name}</button>))}</div>
    </div>
  </>;
}

/** Email delivery: the sending mode and the mail server, with checks as you type and a test you can run. */
function Email({ saved, onSaved }: { saved: Smtp; onSaved: (s: Smtp) => void }) {
  const [s, setS] = useState<Smtp>(saved);
  const [password, setPassword] = useState("");
  const [to, setTo] = useState("");
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [working, setWorking] = useState("");
  useEffect(() => setS(saved), [saved]);
  const set = (k: keyof Smtp, v: string | number) => { setS({ ...s, [k]: v }); setResult(null); };
  const keys: (keyof Smtp)[] = ["host", "port", "security", "username", "sender", "sender_name", "cc", "send_mode", "auto_limit"];
  const dirty = !!password || keys.some((k) => s[k] !== saved[k]);
  const serverChanged = s.host !== saved.host || s.username !== saved.username;
  const problems: Partial<Record<keyof Smtp, string>> = {
    ...(s.sender && !EMAIL.test(s.sender) && { sender: "Not an email address" }),
    ...(s.cc && !EMAIL.test(s.cc) && { cc: "Not an email address" }),
    ...((s.port < 1 || s.port > 65535) && { port: "Between 1 and 65535" }),
    ...(s.host && !s.sender && { sender: "Needed to send" }),
    ...(s.username && serverChanged && saved.has_password && !password && { password: "The server changed: type the password again" }),
  };
  const save = async () => {
    setWorking("save");
    try { const n = await api.saveSettings({ ...s, password }); setPassword(""); onSaved(n); setResult({ ok: true, text: "Settings saved." }); }
    catch (e) { setResult({ ok: false, text: (e as Error).message }); } finally { setWorking(""); }
  };
  const test = async () => {
    setWorking("test");
    try { await api.testEmail(to); setResult({ ok: true, text: `Connected to ${saved.host} and sent a test email to ${to || saved.sender} at ${new Date().toLocaleTimeString()}.` }); }
    catch (e) { setResult({ ok: false, text: (e as Error).message }); } finally { setWorking(""); }
  };
  const field = (k: keyof Smtp, label: string, input: ReactNode, hint?: string, wide = false) => (
    <label className={"field" + (problems[k] ? " bad" : "") + (wide ? " wide" : "")}>{label}{input}<small>{problems[k] ?? hint ?? " "}</small></label>
  );
  const ready = !!saved.host && !!saved.sender;
  return <>
    <div className="panel">
      <Head icon="send" title="How claims are sent" lead="Applies to every claim email." pill={s.send_mode === "auto" ? ["Automatic", "warn"] : ["On my click", "ok"]} />
      <div className="choice-grid" role="radiogroup" aria-label="Sending mode">
        <label className="choice"><input type="radio" name="mode" checked={s.send_mode === "manual"} onChange={() => set("send_mode", "manual")} />
          <b>When I press Send</b><small>You see each email, change it if you like, and press Send. Nothing leaves without your click.</small></label>
        <label className="choice"><input type="radio" name="mode" checked={s.send_mode === "auto"} onChange={() => set("send_mode", "auto")} />
          <b><Icon name="alert" />Automatically when I claim a case</b><small>The drafted email goes to the supplier as soon as you press Claim. A mistaken click emails the supplier, and an email cannot be taken back.</small></label>
      </div>
      {s.send_mode === "auto" && <div className="form-grid">
        {field("auto_limit", "Send automatically only up to", <input type="number" min={0} value={s.auto_limit} onChange={(e) => set("auto_limit", Math.max(0, +e.target.value))} />,
          "A supplier's email above this total stays a draft for you to send. 0 means no limit")}
      </div>}
    </div>
    <form className="panel" onSubmit={(e) => { e.preventDefault(); if (!Object.keys(problems).length) save(); }}>
      <Head icon="server" title="Mail server (SMTP)" lead="The details your email provider gives for sending from another program, for example smtp.office365.com or smtp.gmail.com on port 587 with STARTTLS and an app password."
        pill={ready ? ["Configured", "ok"] : ["Not set up", "off"]} />
      <div className="form-grid">
        {field("host", "Server", <input value={s.host} onChange={(e) => set("host", e.target.value.trim())} placeholder="smtp.example.com" />)}
        {field("port", "Port", <input type="number" value={s.port} onChange={(e) => set("port", +e.target.value)} />, "587 for STARTTLS, 465 for SSL")}
        {field("security", "Security", <select value={s.security} onChange={(e) => set("security", e.target.value)}>
          <option value="starttls">STARTTLS</option><option value="ssl">SSL/TLS</option><option value="none">None (not encrypted)</option></select>, s.security === "none" ? "The password and emails cross the network unencrypted" : undefined)}
        {field("username", "User name", <input value={s.username} autoComplete="username" onChange={(e) => set("username", e.target.value.trim())} placeholder="Often your email address" />)}
        {field("password", "Password", <input type="password" value={password} autoComplete="new-password" onChange={(e) => { setPassword(e.target.value); setResult(null); }}
          placeholder={saved.has_password && !serverChanged ? "•••••••• saved" : "SMTP or app password"} />, saved.has_password && !serverChanged ? "Leave empty to keep the saved one" : "Stored on the server only, never shown again")}
        {field("sender", "From address", <input type="email" value={s.sender} onChange={(e) => set("sender", e.target.value.trim())} placeholder="accounts@yourcompany.com" />)}
        {field("sender_name", "From name", <input value={s.sender_name} onChange={(e) => set("sender_name", e.target.value)} />)}
        {field("cc", "Copy every email to (Cc)", <input type="email" value={s.cc} onChange={(e) => set("cc", e.target.value.trim())} placeholder="Optional, e.g. your AP team" />)}
      </div>
      <div className="danger-row">
        <div className="contact-tools"><input type="email" aria-label="Send the test to" value={to} onChange={(e) => setTo(e.target.value)} placeholder={saved.sender || "Test address"} />
          <button type="button" className="quiet" disabled={!ready || dirty || !!working} title={dirty ? "Save first: the test uses the saved settings" : ""} onClick={test}><Icon name="send" />{working === "test" ? "Sending…" : "Send a test email"}</button></div>
        {dirty && <small>Save first: the test uses the saved settings.</small>}
      </div>
      {result && <p className={"result-line " + (result.ok ? "ok" : "bad")} role="status"><Icon name={result.ok ? "check" : "alert"} />{result.text}</p>}
      {dirty && <div className="save-bar"><span>You have unsaved changes.</span><span className="actions">
        <button type="button" className="quiet" onClick={() => { setS(saved); setPassword(""); }}>Discard</button>
        <button disabled={!!Object.keys(problems).length || !!working}>{working === "save" ? "Saving…" : "Save changes"}</button></span></div>}
    </form>
  </>;
}

/** Supplier contacts: where each claim goes, with suggestions from the supplier's own files. */
function Contacts({ contacts, onSaved }: { contacts: Contact[]; onSaved: (c: Contact[]) => void }) {
  const [emails, setEmails] = useState<Record<string, string>>({});
  const [find, setFind] = useState("");
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => setEmails(Object.fromEntries(contacts.map((c) => [c.supplier, c.email]))), [contacts]);
  const rows = useMemo(() => contacts.filter((c) => c.supplier.toLowerCase().includes(find.toLowerCase())), [contacts, find]);
  const dirty = contacts.some((c) => (emails[c.supplier] ?? "") !== c.email);
  const bad = contacts.filter((c) => emails[c.supplier] && !EMAIL.test(emails[c.supplier]));
  const offer = contacts.filter((c) => c.suggested && !emails[c.supplier]);
  const set = (supplier: string, email: string) => { setEmails({ ...emails, [supplier]: email.trim() }); setResult(null); };
  const save = () => api.saveContacts(emails).then((c) => { onSaved(c); setResult({ ok: true, text: "Supplier addresses saved." }); }, (e) => setResult({ ok: false, text: (e as Error).message }));
  const done = contacts.filter((c) => c.email).length;
  return (
    <form className="panel" onSubmit={(e) => { e.preventDefault(); if (!bad.length) save(); }}>
      <Head icon="users" title="Supplier contacts" lead="Where each supplier's claim goes. Suggestions come from the supplier's own contract or emails and need its name in the address: check them before use."
        pill={contacts.length ? [`${done} of ${contacts.length} set`, done === contacts.length ? "ok" : "warn"] : ["No suppliers", "off"]} />
      {contacts.length ? <>
        <div className="contact-tools">
          <input type="search" aria-label="Find a supplier" placeholder="Find a supplier…" value={find} onChange={(e) => setFind(e.target.value)} />
          <button type="button" className="quiet" disabled={!offer.length} onClick={() => setEmails({ ...emails, ...Object.fromEntries(offer.map((c) => [c.supplier, c.suggested])) })}>
            <Icon name="sparkles" />Use {offer.length} suggestion{offer.length === 1 ? "" : "s"}</button>
        </div>
        <div className="scroll"><table className="grid">
          <thead><tr><th>Supplier</th><th>Email address</th><th>Found in their files</th><th>Status</th></tr></thead>
          <tbody>{rows.map((c) => { const v = emails[c.supplier] ?? ""; return (
            <tr key={c.supplier}><td><b>{c.supplier}</b></td>
              <td><input type="email" aria-label={`Email address of ${c.supplier}`} value={v} onChange={(e) => set(c.supplier, e.target.value)} placeholder={c.suggested || "name@supplier.com"} /></td>
              <td>{c.suggested ? <>{c.suggested} {v !== c.suggested && <button type="button" className="link" onClick={() => set(c.supplier, c.suggested)}>Use it</button>}</> : <small>Nothing found</small>}</td>
              <td>{v && !EMAIL.test(v) ? <span className="status-pill warn">Not an address</span> : v ? <span className="status-pill ok">Set</span> : <span className="status-pill off">Missing</span>}</td></tr>); })}</tbody>
        </table></div>
      </> : <p className="lead">Suppliers appear here once their invoices are loaded.</p>}
      {result && <p className={"result-line " + (result.ok ? "ok" : "bad")} role="status"><Icon name={result.ok ? "check" : "alert"} />{result.text}</p>}
      {dirty && <div className="save-bar"><span>{bad.length ? `${bad.length} address${bad.length === 1 ? " is" : "es are"} not valid.` : "You have unsaved changes."}</span><span className="actions">
        <button type="button" className="quiet" onClick={() => setEmails(Object.fromEntries(contacts.map((c) => [c.supplier, c.email])))}>Discard</button>
        <button disabled={!!bad.length}>Save addresses</button></span></div>}
    </form>
  );
}

/** What the app runs on, and the data it holds. Models are set on the server, in .env. */
function Data({ status, busy, onSample, onClear }: { status: Status; busy: boolean; onSample: () => void; onClear: () => void }) {
  return <>
    <div className="panel">
      <Head icon="sparkles" title="AI models" lead="Set by whoever runs the server, in the .env file next to run.py. Restart the app after a change." pill={status.model ? ["AI on", "ok"] : ["Offline rules", "warn"]} />
      <dl className="facts">
        <div><dt>Language model</dt><dd>{status.model ? modelName(status.model) : "None: fixed offline rules"}</dd></div>
        <div><dt>Used for</dt><dd>Planning, contracts, unusual invoices, investigating</dd></div>
        <div><dt>Vision model</dt><dd>{status.vision ? modelName(status.vision) : "None: scans are reported as unreadable"}</dd></div>
        <div><dt>Used for</dt><dd>Scanned pages, photos, backwards Arabic PDFs</dd></div>
      </dl>
    </div>
    <div className="panel">
      <Head icon="database" title="Your data" lead="Stored on this server only. Email settings and supplier contacts are kept when you remove everything." />
      <dl className="facts">
        <div><dt>Invoices</dt><dd>{status.invoices}</dd></div><div><dt>Contracts and amendments</dt><dd>{status.contracts}</dd></div>
        <div><dt>Payments</dt><dd>{status.payments}</dd></div><div><dt>Invoiced in total</dt><dd>{cashes(status.spend)}</dd></div>
      </dl>
    </div>
    <div className="panel danger">
      <Head icon="alert" title="Danger zone" lead="These replace or delete your files, results, decisions and claims. They cannot be undone." />
      <div className="danger-row"><div><b>Load the sample data</b><p className="lead">5 invoices from 5 suppliers, to try the app.</p></div>
        <button className="quiet" disabled={busy} onClick={() => confirm("Replace your files, results, decisions and claims with the sample data?") && onSample()}>Use sample data</button></div>
      <div className="danger-row"><div><b>Remove everything</b><p className="lead">Every file, result, decision and claim.</p></div>
        <button className="bad" disabled={busy} onClick={() => confirm("Remove all files, results, decisions and claims? This cannot be undone.") && onClear()}><Icon name="trash" />Remove everything</button></div>
    </div>
  </>;
}
