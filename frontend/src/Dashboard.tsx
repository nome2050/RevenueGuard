import { useState } from "react";
import { cash, cashes, fileUrl, findingPath, go, waiting, type FileRow, type Finding, type Report, type Status } from "./api";
import { State } from "./Findings";
import { Core, Icon, PageHeader } from "./ui";

type Invoice = { file: FileRow; cases: Finding[]; stage: Stage };
type Stage = "open" | "decided" | "clear";
type Folder = { id: string; name: string; icon: string; test: (i: Invoice) => boolean };
type Sort = "newest" | "oldest" | "amount" | "name";
const isInvoice = (f: FileRow) => f.kind === "invoice";
const SMART: Folder[] = [
  { id: "all", name: "All invoices", icon: "dashboard", test: (i) => isInvoice(i.file) },
  { id: "open", name: "Needs your decision", icon: "alert", test: (i) => isInvoice(i.file) && i.stage === "open" },
  { id: "decided", name: "Decided", icon: "check", test: (i) => isInvoice(i.file) && i.stage === "decided" },
  { id: "clear", name: "Nothing flagged", icon: "shield", test: (i) => isInvoice(i.file) && i.stage === "clear" },
];
// Every other file lives here too, so there is one place for all files
const KINDS: Folder[] = [
  { id: "k:contracts", name: "Contracts", icon: "documents", test: (i) => ["contract", "amendment"].includes(i.file.kind) },
  { id: "k:payments", name: "Payment lists", icon: "wallet", test: (i) => i.file.kind === "payments" },
  { id: "k:other", name: "Orders, emails and other", icon: "folder", test: (i) => !["invoice", "contract", "amendment", "payments"].includes(i.file.kind) },
];
const KIND_NAME: Record<string, string> = { contract: "Contract", amendment: "Amendment", payments: "Payments", orders: "Purchase orders", email: "Email" };
const ext = (name: string) => name.split(".").pop()!.toLowerCase();
const hasPicture = (f: FileRow) => !!f.scan || ext(f.name) === "pdf";

/** The main page: a big place to add files, then every invoice in a file manager, the ones that need a person easy to find. */
export function Dashboard({ report, files, status, running, agents, busy, reading, onUpload }: {
  report: Report | null; files: FileRow[]; status: Status; running: boolean; agents: Set<string>; busy: boolean; reading: boolean; onUpload: () => void;
}) {
  const [folder, setFolder] = useState("all");
  const [find, setFind] = useState("");
  const [sort, setSort] = useState<Sort>("newest");
  const [view, setView] = useState<"grid" | "list">(() => (localStorage.getItem("rg-view") as "grid" | "list") || "grid");
  const show = (v: "grid" | "list") => { setView(v); localStorage.setItem("rg-view", v); };
  const findings = report?.findings ?? [];
  const items = files.map((file): Invoice => {
    const cases = isInvoice(file) ? findings.filter((f) => f.invoice_no === file.ref) : [];
    return { file, cases, stage: waiting(cases).length || file.doubtful ? "open" : cases.some((f) => f.decision) ? "decided" : "clear" };
  });
  const invoices = items.filter((i) => isInvoice(i.file));
  const suppliers = [...new Set(items.map((i) => i.file.supplier).filter(Boolean))].sort();
  const folders: Folder[] = [...SMART, ...KINDS, ...suppliers.map((s) => ({ id: "s:" + s, name: s, icon: "folder", test: (i: Invoice) => i.file.supplier === s }))];
  const current = folders.find((f) => f.id === folder) ?? SMART[0];
  const order: Record<Sort, (a: Invoice, b: Invoice) => number> = {
    newest: (a, b) => (b.file.invoice_date ?? "").localeCompare(a.file.invoice_date ?? ""), oldest: (a, b) => (a.file.invoice_date ?? "").localeCompare(b.file.invoice_date ?? ""),
    amount: (a, b) => (b.file.total ?? 0) - (a.file.total ?? 0), name: (a, b) => (a.file.ref || a.file.name).localeCompare(b.file.ref || b.file.name),
  };
  const rows = items.filter((i) => current.test(i) && [i.file.name, i.file.ref, i.file.supplier].join(" ").toLowerCase().includes(find.toLowerCase())).sort(order[sort]);
  const open = invoices.filter((i) => i.stage === "open").length;
  const target = (i: Invoice) => { const first = waiting(i.cases)[0] ?? i.cases[0]; return "#/" + (first && !(i.file.doubtful && !waiting(i.cases).length) ? findingPath(first) : "documents/" + encodeURIComponent(i.file.name)); };
  const badge = (i: Invoice) => !isInvoice(i.file) ? <span className="state">{KIND_NAME[i.file.kind] ?? "Other file"}</span> : agents.has(i.file.supplier) ? <span className="state ai"><Core small working />AI at work</span>
    : waiting(i.cases).length ? <State f={waiting(i.cases)[0]} /> : i.file.doubtful ? <span className="state judge">Check the reading</span>
    : i.cases.length ? <State f={i.cases[0]} /> : <span className="state fine">{report ? "Nothing flagged" : "Not checked yet"}</span>;

  return (
    <section className="library">
      <PageHeader icon="dashboard" title="Invoices" lead={invoices.length ? `${invoices.length} invoices from ${suppliers.length} suppliers. ${open ? `${open} ${open === 1 ? "needs" : "need"} your decision.` : report ? "None is waiting for your decision." : "Run a check to find overpayments."}` : "Add your files to begin."}>
        <button disabled={!invoices.length} onClick={() => go("check")}><Icon name="investigate" />Check payments</button>
      </PageHeader>

      <div className="upload-hero">
        <button className="upload-drop" disabled={busy} onClick={onUpload}>
          <span className="upload-icon"><Icon name="upload" /></span>
          <b>{reading ? "Reading your files…" : busy ? "Add files when the check ends, or stop it" : "Upload invoices, contracts and payments"}</b>
          <small>Drop files anywhere on this page, or choose them · PDF, Word, Excel, CSV, web pages, scans, photos or one zip</small>
          <span className="upload-cta">Choose files</span>
        </button>
        <dl className="upload-stats">
          <div><dt><Icon name="receipt" />Invoices</dt><dd>{status.invoices}</dd></div>
          <div><dt><Icon name="documents" />Contracts</dt><dd>{status.contracts}</dd></div>
          <div><dt><Icon name="wallet" />Payments</dt><dd>{status.payments}</dd></div>
          <div><dt><Icon name="card" />Invoiced</dt><dd>{status.invoices ? cashes(status.spend) : "—"}</dd></div>
        </dl>
      </div>
      {report?.offline && <p className="notice">These results come from the built-in offline rules, not the AI model. <a href="#/check">Run a check with the AI</a></p>}

      <div className="fm">
        <nav className="fm-tree" aria-label="Folders">
          <p className="fm-label">Library</p>
          {SMART.map((f) => <FolderLink key={f.id} f={f} n={invoices.filter(f.test).length} on={current.id === f.id} pick={setFolder} />)}
          <p className="fm-label">Other files</p>
          {KINDS.map((f) => <FolderLink key={f.id} f={f} n={items.filter(f.test).length} on={current.id === f.id} pick={setFolder} />)}
          {suppliers.length > 0 && <p className="fm-label">Suppliers</p>}
          {folders.slice(SMART.length + KINDS.length).map((f) => <FolderLink key={f.id} f={f} n={items.filter(f.test).length} on={current.id === f.id} pick={setFolder} />)}
        </nav>
        <div className="fm-main">
          <div className="fm-bar">
            <p className="crumbs"><button className="link" onClick={() => setFolder("all")}>Invoices</button>{current.id !== "all" && <> <span aria-hidden="true">›</span> <b>{current.name}</b></>}<small>{rows.length} item{rows.length === 1 ? "" : "s"}</small></p>
            <input type="search" aria-label="Search invoices" placeholder="Search invoice, supplier or file…" value={find} onChange={(e) => setFind(e.target.value)} />
            <select aria-label="Sort" value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
              <option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="amount">Largest total</option><option value="name">Invoice number</option>
            </select>
            <span className="view-switch" role="group" aria-label="View">
              <button className="quiet" aria-pressed={view === "grid"} aria-label="Grid" onClick={() => show("grid")}><Icon name="dashboard" /></button>
              <button className="quiet" aria-pressed={view === "list"} aria-label="List" onClick={() => show("list")}><Icon name="list" /></button>
            </span>
          </div>

          {!rows.length ? <div className="fm-empty"><Icon name="folder" /><p>{items.length ? "No file here matches." : "No files yet. Upload them above."}</p></div>
            : view === "grid" ? (
              <ul className={"fm-grid" + (running ? " scanning" : "")}>{rows.map((i) => (
                <li key={i.file.name}><a className="tile" href={target(i)}>
                  <span className="thumb">{hasPicture(i.file)
                    ? <img src={fileUrl(i.file.name, "pages/0.png")} alt="" loading="lazy" />
                    : <span className="thumb-icon"><Icon name={["xlsx", "csv"].includes(ext(i.file.name)) ? "sheet" : "documents"} /><b>{ext(i.file.name)}</b></span>}
                    <span className="thumb-badge">{badge(i)}</span></span>
                  <span className="tile-body"><b>{isInvoice(i.file) ? i.file.ref || i.file.name : i.file.name}</b><small>{i.file.supplier}</small>
                    <span className="tile-meta"><span>{i.file.invoice_date ?? ""}</span><span className="num">{i.file.total != null ? cash(i.file.total, i.file.currency) : ""}</span></span></span>
                </a></li>
              ))}</ul>
            ) : (
              <div className="scroll"><table className="grid fm-list">
                <thead><tr><th>Name</th><th>Invoice</th><th>Supplier</th><th>Date</th><th className="num">Total</th><th>Status</th><th className="num">Cases</th></tr></thead>
                <tbody>{rows.map((i) => (
                  <tr key={i.file.name} onClick={() => { location.hash = target(i).slice(1); }}>
                    <td><span className="file-name"><Icon name={i.file.scan ? "image" : ["xlsx", "csv"].includes(ext(i.file.name)) ? "sheet" : "documents"} />{i.file.name}</span></td>
                    <td className="nowrap"><a href={target(i)}>{i.file.ref}</a></td><td>{i.file.supplier}</td><td className="nowrap">{i.file.invoice_date}</td>
                    <td className="num">{i.file.total != null ? cash(i.file.total, i.file.currency) : ""}</td><td>{badge(i)}</td><td className="num">{i.cases.length || ""}</td>
                  </tr>
                ))}</tbody>
              </table></div>
            )}
        </div>
      </div>
      {report && report.gaps.length > 0 && <div className="notice"><b>Also worth knowing</b><ul>{report.gaps.map((g) => <li key={g}>{g}</li>)}</ul></div>}
    </section>
  );
}

const FolderLink = ({ f, n, on, pick }: { f: Folder; n: number; on: boolean; pick: (id: string) => void }) => (
  <button className="fm-folder" aria-pressed={on} onClick={() => pick(f.id)}><Icon name={f.icon} /><span>{f.name}</span><small>{n}</small></button>
);
