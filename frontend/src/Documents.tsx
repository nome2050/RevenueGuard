import { useEffect, useState } from "react";
import { api, cash, money, type FileRow, type Finding, type InvoiceView } from "./api";
import { Viewer } from "./Viewer";
import { PageHeader } from "./ui";

const KINDS: [string, string, string[]][] = [
  ["invoice", "Invoices", ["invoice"]], ["contract", "Contracts", ["contract", "amendment"]],
  ["payments", "Spreadsheets", ["payments", "orders"]], ["email", "Emails", ["email"]],
];

export function Documents({ files, findings, open, onChecked }: { files: FileRow[]; findings: Finding[]; open?: string; onChecked: () => Promise<void> }) {
  const chosen = files.find((f) => f.name === open);
  const [kind, setKind] = useState("invoice");
  useEffect(() => { if (chosen) setKind(KINDS.find((k) => k[2].includes(chosen.kind))![0]); }, [chosen?.name]);
  const [find, setFind] = useState("");
  const [only, setOnly] = useState(false);
  const flagged = (f: FileRow) => f.kind === "invoice" ? findings.filter((x) => x.invoice_no === f.ref && x.verdict !== "dismissed") : [];
  const list = files.filter((f) => KINDS.find((k) => k[0] === kind)![2].includes(f.kind)
    && (f.name + f.supplier).toLowerCase().includes(find.toLowerCase()) && (!only || kind !== "invoice" || flagged(f).length));
  const shown = chosen && list.includes(chosen) ? chosen : list[0];
  return (
    <section className="docs">
      <PageHeader icon="documents" title="File viewer" lead={<>Each file opened with the mistakes marked on it. <a href="#/dashboard">← Back to Invoices</a></>} />
      <div className="split">
        <div className="list">
          <div className="tabs" role="group" aria-label="Kind of file">
            {KINDS.map(([id, name]) => <button key={id} className="quiet" aria-pressed={kind === id} onClick={() => setKind(id)}>{name}</button>)}
          </div>
          <input type="search" aria-label="Find a file" placeholder="Find a file or supplier" value={find} onChange={(e) => setFind(e.target.value)} />
          {kind === "invoice" && <label className="check"><input type="checkbox" checked={only} onChange={(e) => setOnly(e.target.checked)} /> Only invoices with mistakes</label>}
          <ul>
            {list.map((f) => {
              const bad = flagged(f);
              return <li key={f.name}><a href={"#/documents/" + encodeURIComponent(f.name)} aria-current={f === shown ? "true" : undefined}>
                <span><b>{f.name}</b><small>{f.supplier || (f.kind === "payments" ? "All payments" : "All purchase orders")}{f.scan ? ", scan" : ""}</small></span>
                {!bad.length && !!f.doubtful && <span className="state judge">Check the reading</span>}
                {bad.length > 0 && <span className={"state " + (bad.some((x) => x.verdict === "confirmed") ? "error" : "judge")}>{bad.some((x) => x.verdict === "confirmed") ? "Overpaid" : "Not sure"}</span>}
              </a></li>;
            })}
            {!list.length && <li className="lead">No file matches.</li>}
          </ul>
        </div>
        {shown && <div>
          {!!shown.doubtful && <Doubt key={shown.ref} no={shown.ref} onChecked={onChecked} />}
          <Viewer key={shown.name} name={shown.name} />
        </div>}
      </div>
    </section>
  );
}

/** What the app could not prove on this invoice, what it read, and a button for the person who compared the two. */
function Doubt({ no, onChecked }: { no: string; onChecked: () => Promise<void> }) {
  const [v, setV] = useState<InvoiceView | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const fail = (e: unknown) => setError((e as Error).message);
  useEffect(() => { api.invoice(no).then(setV, fail); }, [no]);
  const confirmRead = async () => { setSaving(true); try { await api.invoiceChecked(no); await onChecked(); } catch (e) { fail(e); } finally { setSaving(false); } };
  if (!v) return error ? <p className="notice bad" role="alert">{error}</p> : null;
  const i = v.invoice;
  return (
    <div className="notice">
      <b>Compare this invoice with what was read</b>
      <ul>{v.details.doubts?.map((d) => <li key={d}>{d}</li>)}</ul>
      <p>Read as: {i.supplier}, invoice {i.invoice_no}, {i.invoice_date || "no date"}, total {cash(i.total, i.currency)}{i.tax ? `, of which tax ${cash(i.tax, i.currency)}` : ""}.</p>
      <div className="scroll"><table className="grid">
        <thead><tr><th>Description</th><th className="num">Quantity</th><th className="num">Unit price</th><th className="num">Amount</th></tr></thead>
        <tbody>{v.lines.map((l) => <tr key={l.line_no}><td dir="auto">{l.description}</td><td className="num">{l.quantity.toLocaleString("en-US")}</td><td className="num">{money(l.unit_price)}</td><td className="num">{money(l.amount)}</td></tr>)}</tbody>
      </table></div>
      <p>Until you confirm it, errors found on it stay "Not sure". If it is wrong, upload a clearer copy.</p>
      <button disabled={saving} onClick={confirmRead}>It is right</button>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
