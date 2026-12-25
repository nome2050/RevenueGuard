import { useState } from "react";
import { Icon, PageHeader } from "./ui";
import { api, CLAIM, casePath, cash, cashes, money, totals, type Claim, type ClaimStatus, type Letter, type Settings } from "./api";
import { ClaimReplies } from "./Replies";
import { recovered } from "./story";

const FLOW: ClaimStatus[] = ["draft", "sent", "response", "disputed", "agreed", "paid", "closed"];
const shown = (c: Claim) => (c.overdue ? "Overdue" : CLAIM[c.status]);

/** Step 4: every claim and where it stands, the emails still to send, and a way to move each claim on. */
export function Claims({ letters, claims, settings, onSend, onStatus, onReload }: {
  letters: Letter[]; claims: Claim[]; settings: Settings | null;
  onSend: (l: Letter, subject: string, body: string) => Promise<void>;
  /** True once saved; on failure the error is shown and the form keeps what was typed. */
  onStatus: (ids: string[], status: ClaimStatus, note: string, received?: number | null) => Promise<boolean>;
  onReload: () => Promise<void>;
}) {
  const [filter, setFilter] = useState<ClaimStatus | "overdue" | "">("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const total = (list: Claim[]) => cashes(totals(list, (c) => c.amount));
  const back = totals(claims, (c) => recovered([c]));
  const tiles = [...FLOW.map((s) => [s, CLAIM[s], claims.filter((c) => c.status === s && !c.overdue)] as const),
    ["overdue", "Overdue", claims.filter((c) => c.overdue)] as const].filter(([, , list]) => list.length);
  const rows = claims.filter((c) => !filter || (filter === "overdue" ? c.overdue : c.status === filter && !c.overdue));
  const chosen = rows.filter((c) => picked.has(c.finding_id));
  const pick = (id: string) => setPicked((p) => { const n = new Set(p); if (!n.delete(id)) n.add(id); return n; });

  return (
    <section className="claims">
      <PageHeader icon="letters" title="Claims" lead={<>{claims.length ? `Claiming back ${total(claims)} from ${new Set(claims.map((c) => c.supplier)).size} supplier${new Set(claims.map((c) => c.supplier)).size === 1 ? "" : "s"}. ` : ""}Email each supplier or resolve a claim yourself, then keep its status up to date until the money is back.{Object.keys(back).length > 0 && <> Recovered so far: <b>{cashes(back)}</b>.</>}</>}>
        <a className="button quiet" href="#/settings/email"><Icon name="settings" />Email settings</a>
      </PageHeader>

      {tiles.length > 0 && <div className="tiles" role="group" aria-label="Claims by status">
        <button aria-pressed={!filter} onClick={() => setFilter("")}><small>All</small><b>{claims.length}</b><span>{total(claims)}</span></button>
        {tiles.map(([id, name, list]) => (
          <button key={id} className={"c-" + id} aria-pressed={filter === id} onClick={() => setFilter(filter === id ? "" : id)}><small>{name}</small><b>{list.length}</b><span>{total(list)}</span></button>
        ))}
      </div>}

      {letters.length > 0 && <Compose letters={letters} settings={settings} onSend={onSend} onSent={(ids) => onStatus(ids, "sent", "Emailed by hand")} claims={claims} />}

      {claims.length > 0 && <div className="panel">
        <h2><Icon name="checks" />Every claim</h2>
        <div className="scroll"><table className="grid">
          <thead><tr><th /><th>Invoice</th><th>Supplier</th><th className="num">Claimed</th><th>Status</th><th className="num">Received</th><th>Sent</th><th>Note</th></tr></thead>
          <tbody>{rows.map((c) => (
            <tr key={c.finding_id} onClick={(e) => { if (!(e.target as HTMLElement).closest("input,a")) pick(c.finding_id); }}>
              <td><input type="checkbox" aria-label={`Select ${c.invoice_no}`} checked={picked.has(c.finding_id)} onChange={() => pick(c.finding_id)} /></td>
              <td className="nowrap"><a href={"#/" + casePath(c.finding_id)}>{c.invoice_no}</a></td><td>{c.supplier}</td>
              <td className="num">{money(c.amount)}</td><td><span className={"claim c-" + (c.overdue ? "overdue" : c.status)}>{shown(c)}</span></td>
              <td className="num">{c.received == null ? "" : money(c.received)}</td><td className="nowrap">{c.sent_at?.slice(0, 10) ?? ""}</td><td>{c.note}</td>
            </tr>
          ))}</tbody>
        </table></div>
        <Update chosen={chosen} onSave={async (status, note, received) => { const ok = await onStatus(chosen.map((c) => c.finding_id), status, note, received); if (ok) setPicked(new Set()); return ok; }} />
      </div>}
      {claims.some((c) => c.sent_at) && <ClaimReplies claims={claims} settings={settings} onChanged={onReload} />}
      {!claims.length && <p className="lead">Nothing is claimed yet. Choose "Claim" on a case in step 3 and it appears here.</p>}
    </section>
  );
}

/** Move the selected claims on: a new status, a note, and for one claim the money received. */
function Update({ chosen, onSave }: { chosen: Claim[]; onSave: (s: ClaimStatus, note: string, received?: number | null) => Promise<boolean> }) {
  const [status, setStatus] = useState<ClaimStatus>("response");
  const [note, setNote] = useState("");
  const [received, setReceived] = useState("");
  if (!chosen.length) return <p className="lead">Select claims in the table to change their status.</p>;
  const one = chosen.length === 1;
  return (
    <form className="update" onSubmit={(e) => { e.preventDefault(); onSave(status, note, one ? (received ? +received : status === "paid" ? chosen[0].amount : null) : null).then((ok) => { if (ok) { setNote(""); setReceived(""); } }); }}>
      <b>{one ? chosen[0].invoice_no : `${chosen.length} claims`}</b>
      <label>New status <select value={status} onChange={(e) => setStatus(e.target.value as ClaimStatus)}>{FLOW.filter((s) => s !== "draft").map((s) => <option key={s} value={s}>{CLAIM[s]}</option>)}</select></label>
      {one && ["agreed", "paid"].includes(status) && <label>Money received <input type="number" min={0} step="0.01" max={chosen[0].amount} value={received} onChange={(e) => setReceived(e.target.value)} placeholder={status === "paid" ? `${money(chosen[0].amount)} if left empty` : money(chosen[0].amount)} /></label>}
      <label className="grow">Note <input value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} placeholder={status === "closed" ? "Why it was closed" : status === "disputed" ? "What the supplier says" : "Optional"} /></label>
      <button>Save</button>
    </form>
  );
}

/** The emails still to send: one per supplier, editable, with the invoices it covers beside it. */
function Compose({ letters, settings, claims, onSend, onSent }: {
  letters: Letter[]; settings: Settings | null; claims: Claim[];
  onSend: (l: Letter, subject: string, body: string) => Promise<void>; onSent: (ids: string[]) => Promise<boolean>;
}) {
  const [supplier, setSupplier] = useState(letters[0].supplier);
  const letter = letters.find((l) => l.supplier === supplier) ?? letters[0];
  // Edits are kept per supplier while its draft is the same, so switching tabs loses nothing. A changed draft starts fresh.
  const [edits, setEdits] = useState<Record<string, [string, string]>>({});
  const at = letter.supplier + "\n" + letter.body;
  const [subject, text] = edits[at] ?? [letter.subject, letter.body];
  const setSubject = (v: string) => setEdits({ ...edits, [at]: [v, text] });
  const setText = (v: string) => setEdits({ ...edits, [at]: [subject, v] });
  const [copied, setCopied] = useState(false);
  const [sending, setSending] = useState(false);
  const [writing, setWriting] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  // AI only on a click, so no tokens are spent on letters nobody asked to rewrite
  const write = async () => {
    setWriting(true); setNote(null);
    try {
      const l = await api.writeLetter(letter.supplier);
      setEdits({ ...edits, [at]: [l.subject, l.body] });
      setNote({ ok: true, text: "Written by the AI email writer. Code checked that every invoice and amount is right. Read it before you send." });
    } catch (e) { setNote({ ok: false, text: (e as Error).message }); } finally { setWriting(false); }
  };
  const ready = !!settings?.host && !!settings?.sender;
  const why = !ready ? "Set up email in Settings first" : !letter.to ? `Add ${letter.supplier}'s email address in Settings` : "";
  const mine = claims.filter((c) => c.status === "draft" && c.supplier === letter.supplier);

  const download = () => {
    const url = URL.createObjectURL(new Blob([`${subject}\n\n${text}`], { type: "text/plain;charset=utf-8" }));
    Object.assign(document.createElement("a"), { href: url, download: `claim ${letter.supplier}.txt` }).click();
    URL.revokeObjectURL(url);
  };
  const send = async () => {
    if (!confirm(`Send this email to ${letter.to} now? Once sent it cannot be taken back.`)) return;
    setSending(true);
    try { await onSend(letter, subject, text); } finally { setSending(false); }
  };
  return (
    <div className="panel compose">
      <h2><Icon name="send" />Ready to send <small>{letters.length === 1 ? "1 email" : `${letters.length} emails`}{settings?.send_mode === "auto" && " · automatic sending is on in Settings"}</small></h2>
      <div className="tabs" role="group" aria-label="Supplier">
        {letters.map((l) => <button key={l.supplier} className="quiet" aria-pressed={l.supplier === letter.supplier} onClick={() => { setSupplier(l.supplier); setCopied(false); setNote(null); }}>{l.supplier} <span className="num">{cashes(l.totals)}</span></button>)}
      </div>
      <div className="letter-view">
        <nav className="queue" aria-label={`Invoices in the email to ${letter.supplier}`}>
          <ul>{mine.map((c) => <li key={c.finding_id}><a href={"#/" + casePath(c.finding_id)}><b>{c.invoice_no}</b><span className="num">{cash(c.amount, c.currency)}</span><small>Draft</small></a></li>)}</ul>
        </nav>
        <div>
          <p className="to"><span>To</span>{letter.to ? <b>{letter.to}</b> : <a href="#/settings/contacts">Add {letter.supplier}'s email address</a>}{settings?.cc && <small>Cc {settings.cc}</small>}</p>
          <label className="subject-line"><span>Subject</span><input dir="auto" value={subject} maxLength={300} onChange={(e) => setSubject(e.target.value)} /></label>
          <textarea key={letter.supplier} aria-label={`Email to ${letter.supplier}`} dir={letter.lang === "ar" ? "rtl" : "ltr"} value={text} onChange={(e) => setText(e.target.value)} />
          <div className="actions">
            <button disabled={!!why || sending} title={why} onClick={send}>{sending ? "Sending…" : "Send email"}</button>
            <button className="quiet" disabled={writing} onClick={write} title="Uses the AI model (tokens)"><Icon name="sparkles" />{writing ? "Writing…" : "Write with AI"}</button>
            <button className="quiet" onClick={() => navigator.clipboard.writeText(`${subject}\n\n${text}`).then(() => setCopied(true))}>{copied ? "Copied" : "Copy"}</button>
            <button className="quiet" onClick={download}>Download</button>
            <button className="quiet" onClick={() => onSent(mine.map((c) => c.finding_id))}>I sent it myself</button>
            {note && <small className={note.ok ? "" : "bad"} role="status">{note.text}</small>}
            {why && <small>{why}. <a href={letter.to ? "#/settings/email" : "#/settings/contacts"}>Open Settings</a></small>}
          </div>
        </div>
      </div>
    </div>
  );
}
