import { useEffect, useState } from "react";
import { type FileRow, type Finding } from "./api";
import { Viewer } from "./Viewer";

const KINDS: [string, string, string[]][] = [
  ["invoice", "Invoices", ["invoice"]], ["contract", "Contracts", ["contract", "amendment"]],
  ["payments", "Spreadsheets", ["payments", "orders"]], ["email", "Emails", ["email"]],
];

export function Documents({ files, findings, open }: { files: FileRow[]; findings: Finding[]; open?: string }) {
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
      <h1>Files</h1>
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
                {bad.length > 0 && <span className={"state " + (bad.some((x) => x.verdict === "confirmed") ? "error" : "judge")}>{bad.some((x) => x.verdict === "confirmed") ? "Overpaid" : "Not sure"}</span>}
              </a></li>;
            })}
            {!list.length && <li className="lead">No file matches.</li>}
          </ul>
        </div>
        {shown && <Viewer key={shown.name} name={shown.name} />}
      </div>
    </section>
  );
}
