import { useState } from "react";
import { canDecide, cash, cashes, findingPath, go, money, STATE, state, totals, typeName, type Claim, type Decide, type FileRow, type Finding } from "./api";
import { State } from "./Findings";
import { csvCell, recovered } from "./story";
import { Icon, PageHeader } from "./ui";

/** The three results a check can give. Status colours, each always shown with its name; overpaid also has a stripe. */
const RESULTS = [
  { id: "confirmed", name: "Overpaid", cls: "r-over" },
  { id: "needs_review", name: "Not sure", cls: "r-unsure" },
  { id: "dismissed", name: "Correct", cls: "r-fine" },
] as const;
type Result = (typeof RESULTS)[number]["id"];
const atStake = (f: Finding) => (f.verdict === "dismissed" ? 0 : f.amount);
const month = (d: string) => !d ? "No date" : new Date(d + "T00:00:00").toLocaleDateString("en-US", { month: "short", year: "numeric" });
type Group = "supplier" | "check" | "month";
const GROUPS: [Group, string][] = [["supplier", "Supplier"], ["check", "Kind of mistake"], ["month", "Invoice month"]];
const key = (f: Finding, g: Group) => (g === "supplier" ? f.supplier : g === "check" ? typeName(f.check) : month(f.invoice_date));

/** Review errors: the overview first (how much, where, how sure), then every case in one queue. */
export function Review({ findings, files, claims, onDecide }: { findings: Finding[]; files: FileRow[]; claims: Claim[]; onDecide: Decide }) {
  const [tab, setTab] = useState<"amount" | "checks">("amount");
  const [group, setGroup] = useState<Group>("supplier");
  const [results, setResults] = useState<Set<Result>>(new Set(RESULTS.map((r) => r.id)));
  const [find, setFind] = useState("");
  const [only, setOnly] = useState<{ group: Group; value: string } | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());

  const invoices = files.filter((f) => f.kind === "invoice").length;
  const count = (v: Result) => findings.filter((f) => f.verdict === v).length;
  // The bars compare amounts, so they show one currency at a time
  const stake = totals(findings, atStake), currencies = Object.keys(stake).sort((a, b) => stake[b] - stake[a]);
  const [chosenCurrency, setCurrency] = useState("");
  const currency = currencies.includes(chosenCurrency) ? chosenCurrency : currencies[0] ?? "";
  const inCurrency = findings.filter((f) => (f.currency ?? "") === currency);
  const bySupplier = rollup(inCurrency, "supplier");
  const risk = bySupplier[0];
  const decidable = findings.filter(canDecide), decided = decidable.filter((f) => f.decision).length;
  const claiming = totals(findings.filter((f) => f.decision === "approved"), (f) => f.amount);
  const back = totals(claims, (c) => recovered([c])), claimed = Object.keys(claiming);
  const withProblem = new Set(findings.filter((f) => f.verdict !== "dismissed").map((f) => f.invoice_no)).size;

  const rows = findings.filter((f) => results.has(f.verdict as Result) && (!only || key(f, only.group) === only.value)
    && [f.invoice_no, f.supplier, f.signal, f.po_number, typeName(f.check)].join(" ").toLowerCase().includes(find.toLowerCase()));
  const able = rows.filter((f) => canDecide(f) && !f.decision), chosen = able.filter((f) => picked.has(f.id));
  const toggle = (r: Result) => setResults((s) => { const n = new Set(s); if (!n.delete(r)) n.add(r); return n; });
  const pick = (id: string) => setPicked((p) => { const n = new Set(p); if (!n.delete(id)) n.add(id); return n; });
  const act = async (d: "approved" | "rejected") => { if (await onDecide(chosen.map((f) => f.id), d)) setPicked(new Set()); };
  const csv = () => {
    const head = ["Invoice", "Supplier", "Invoice date", "PO", "Kind", "What looked wrong", "Result", "Decision", "Amount", "Currency"];
    const body = rows.map((f) => [f.invoice_no, f.supplier, f.invoice_date, f.po_number, typeName(f.check), f.signal, STATE[state(f)], f.decision ?? "", atStake(f).toFixed(2), f.currency ?? ""].map(csvCell).join(","));
    const url = URL.createObjectURL(new Blob([[head.map(csvCell).join(","), ...body].join("\n")], { type: "text/csv;charset=utf-8" }));
    Object.assign(document.createElement("a"), { href: url, download: "review-errors.csv" }).click();
    URL.revokeObjectURL(url);
  };

  return (
    <section className="review">
      <PageHeader icon="findings" title="Review errors" lead={`${findings.length} cases found in ${invoices} invoices. ${decidable.length - decided ? `${decidable.length - decided} wait for your decision.` : "Every case is decided."}`}>
        <button className="quiet" onClick={csv}><Icon name="download" />Export CSV</button>
        {decidable.length - decided > 0 && <button onClick={() => go(findingPath(findings.find((f) => canDecide(f) && !f.decision)!))}>Review one by one →</button>}
      </PageHeader>

      <div className="kpis">
        <Kpi tone="ink" name="Invoices checked" value={String(invoices)} sub={`${withProblem} with a problem`} />
        <Kpi tone="over" name="Overpaid" value={String(count("confirmed"))} sub={`out of ${findings.length} cases`} />
        <Kpi tone="unsure" name="Not sure" value={String(count("needs_review"))} sub="a person must judge" />
        <Kpi tone="fine" name="Correct" value={String(count("dismissed"))} sub="looked wrong, explained" />
        <Kpi tone="ink" name="Money at stake" value={cashes(stake)} sub="overpaid and not sure" />
        <Kpi tone="over" name="Highest risk supplier" value={risk?.name ?? "None"} sub={risk ? `${cash(risk.over + risk.unsure, currency)} in ${risk.cases} ${risk.cases === 1 ? "case" : "cases"}` : ""} long />
      </div>

      <div className="overview-body">
        <div className="panel chart-card">
          <div className="tabs" role="tablist" aria-label="Chart">
            <button role="tab" className="quiet" aria-selected={tab === "amount"} aria-pressed={tab === "amount"} onClick={() => setTab("amount")}>Amount at stake</button>
            <button role="tab" className="quiet" aria-selected={tab === "checks"} aria-pressed={tab === "checks"} onClick={() => setTab("checks")}>Check results</button>
          </div>
          {tab === "amount" ? <>
            <div className="radios" role="radiogroup" aria-label="Group by">{GROUPS.map(([g, name]) => (
              <label key={g}><input type="radio" name="group" checked={group === g} onChange={() => setGroup(g)} />{name}</label>))}
              {currencies.length > 1 && <select aria-label="Currency" value={currency} onChange={(e) => setCurrency(e.target.value)}>{currencies.map((c) => <option key={c} value={c}>{c || "No currency"}</option>)}</select>}</div>
            <Bars rows={rollup(inCurrency, group).filter((r) => r.over + r.unsure > 0)} value={(r) => [r.over, r.unsure]} label={(n) => cash(n, currency)} empty="Nothing is at stake."
              onPick={(name) => setOnly(only?.value === name ? null : { group, value: name })} picked={only?.group === group ? only.value : ""} parts={["over", "unsure"]} />
            <p className="lead">Select a bar to show only its cases in the queue below.</p>
          </> : <>
            <Bars rows={rollup(findings, "check")} value={(r) => [r.overN, r.unsureN, r.fineN]} label={(n) => String(n)} empty="No checks found anything."
              onPick={(name) => setOnly(only?.value === name ? null : { group: "check", value: name })} picked={only?.group === "check" ? only.value : ""} parts={["over", "unsure", "fine"]} />
            <p className="lead">Cases per kind of check. A correct case looked wrong, but a document explained it.</p>
          </>}
        </div>
        <aside className="side-stats">
          <Stat name="Decided" value={`${decided}/${decidable.length}`} sub="cases with a decision" />
          <Stat name="Claiming back" value={cashes(claiming)} sub={`${findings.filter((f) => f.decision === "approved").length} cases`} />
          <Stat name="Recovered" value={cashes(back)} sub={claimed.length === 1 ? `${Math.round(((back[claimed[0]] ?? 0) / claiming[claimed[0]]) * 100)}% of what is claimed` : claimed.length ? "of what is claimed" : "nothing claimed yet"} />
          <div className="panel"><Donut parts={RESULTS.map((r) => ({ ...r, n: count(r.id) }))} /></div>
        </aside>
      </div>

      <div className="queue-head"><h2><Icon name="checks" />Case queue <span className="pill">{rows.length}</span></h2>
        <input type="search" aria-label="Search" placeholder="Search invoice, supplier, order or mistake…" value={find} onChange={(e) => setFind(e.target.value)} /></div>
      <div className="chips" role="group" aria-label="Show results">
        {RESULTS.map((r) => <button key={r.id} className={"chip " + r.cls} aria-pressed={results.has(r.id)} onClick={() => toggle(r.id)}>{r.name}{results.has(r.id) ? " ×" : ""}</button>)}
        {only && <button className="chip" aria-pressed onClick={() => setOnly(null)}>{only.value} ×</button>}
        <span className="grow" />
        <span className="lead">{chosen.length ? `${chosen.length} selected, ${cashes(totals(chosen, (f) => f.amount))}` : ""}</span>
        <button className="quiet" disabled={!chosen.length} onClick={() => act("rejected")}>Don't claim selected</button>
        <button className="quiet" disabled={!chosen.length} onClick={() => act("approved")}>Claim selected</button>
      </div>
      <div className="scroll"><table className="grid">
        <thead><tr>
          <th><input type="checkbox" aria-label="Select all that are waiting" disabled={!able.length} checked={able.length > 0 && chosen.length === able.length}
            onChange={(e) => setPicked(new Set(e.target.checked ? able.map((f) => f.id) : []))} /></th>
          <th>Invoice</th><th>Supplier</th><th>Invoice date</th><th>Order</th><th>Kind</th><th>What looked wrong</th><th>Result</th><th className="num">Amount</th></tr></thead>
        <tbody>
          {rows.map((f) => (
            <tr key={f.id} onClick={(e) => { if (!(e.target as HTMLElement).closest("input,a")) go(findingPath(f)); }}>
              <td>{canDecide(f) && !f.decision && <input type="checkbox" aria-label={`Select ${f.invoice_no}`} checked={picked.has(f.id)} onChange={() => pick(f.id)} />}</td>
              <td className="nowrap"><a href={"#/" + findingPath(f)}>{f.invoice_no}</a></td><td>{f.supplier}</td><td className="nowrap">{f.invoice_date}</td>
              <td className="nowrap">{f.po_number}</td><td>{typeName(f.check)}</td><td>{f.signal}</td><td><State f={f} /></td>
              <td className="num">{f.verdict === "dismissed" ? "" : currencies.length > 1 ? cash(f.amount, f.currency) : money(f.amount)}</td>
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={9}>Nothing matches. Turn a result back on, or clear the search.</td></tr>}
        </tbody>
      </table></div>
      <p className="lead">Select a row to open the case with the mistake marked on the invoice. Results come from the check; you only set the decision.</p>
    </section>
  );
}

type Roll = { name: string; over: number; unsure: number; overN: number; unsureN: number; fineN: number; cases: number };
/** Totals per group, largest at stake first. */
function rollup(findings: Finding[], g: Group): Roll[] {
  const m = new Map<string, Roll>();
  for (const f of findings) {
    const k = key(f, g), r = m.get(k) ?? { name: k, over: 0, unsure: 0, overN: 0, unsureN: 0, fineN: 0, cases: 0 };
    r.cases++;
    if (f.verdict === "confirmed") { r.over += f.amount; r.overN++; } else if (f.verdict === "needs_review") { r.unsure += f.amount; r.unsureN++; } else r.fineN++;
    m.set(k, r);
  }
  return [...m.values()].sort((a, b) => b.over + b.unsure - (a.over + a.unsure) || b.cases - a.cases);
}

function Kpi({ tone, name, value, sub, long }: { tone: string; name: string; value: string; sub: string; long?: boolean }) {
  return <div className={"kpi t-" + tone}><small>{name}</small><b className={long ? "long" : ""}>{value}</b><span>{sub}</span></div>;
}
function Stat({ name, value, sub }: { name: string; value: string; sub: string }) {
  return <div className="panel stat"><small>{name}</small><p><b>{value}</b> <span>{sub}</span></p></div>;
}

/** Horizontal stacked bars, one row per group. Each segment has a hover title; the total is written at the end. */
function Bars({ rows, value, label, parts, onPick, picked, empty }: {
  rows: Roll[]; value: (r: Roll) => number[]; label: (n: number) => string; parts: ("over" | "unsure" | "fine")[];
  onPick: (name: string) => void; picked: string; empty: string;
}) {
  if (!rows.length) return <p className="lead">{empty}</p>;
  const max = Math.max(...rows.map((r) => value(r).reduce((a, b) => a + b, 0)), 1);
  const names = { over: "Overpaid", unsure: "Not sure", fine: "Correct" };
  return (
    <div className="bars">
      <ul className="legend">{parts.map((p) => <li key={p}><i className={"key r-" + p} />{names[p]}</li>)}</ul>
      {rows.map((r) => {
        const v = value(r), sum = v.reduce((a, b) => a + b, 0);
        return (
          <button key={r.name} className="bar-row" aria-pressed={picked === r.name} onClick={() => onPick(r.name)}
            aria-label={`${r.name}: ${parts.map((p, i) => `${names[p]} ${label(v[i])}`).join(", ")}`}>
            <span className="bar-name">{r.name}</span>
            <span className="bar-track"><span className="bar-fill" style={{ width: `${(sum / max) * 100}%` }}>
              {v.map((n, i) => n > 0 && <span key={parts[i]} className={"seg r-" + parts[i]} style={{ flexGrow: n }} title={`${names[parts[i]]}: ${label(n)}`} />)}
            </span><span className="bar-total">{label(sum)}</span></span>
          </button>
        );
      })}
    </div>
  );
}

/** How the cases split by result, with the counts written on the legend. */
function Donut({ parts }: { parts: { id: string; name: string; cls: string; n: number }[] }) {
  const total = parts.reduce((t, p) => t + p.n, 0) || 1, r = 52, c = 2 * Math.PI * r;
  let at = 0;
  return (
    <figure className="donut">
      <svg viewBox="0 0 140 140" role="img" aria-label={parts.map((p) => `${p.name} ${p.n}`).join(", ")}>
        {parts.filter((p) => p.n).map((p) => {
          const len = (p.n / total) * c, seg = <circle key={p.id} className={"arc " + p.cls} cx="70" cy="70" r={r} strokeDasharray={`${Math.max(len - 2, 0)} ${c}`} strokeDashoffset={-at} />;
          at += len;
          return seg;
        })}
        <text x="70" y="68" className="donut-n">{parts.reduce((t, p) => t + p.n, 0)}</text><text x="70" y="86" className="donut-l">cases</text>
      </svg>
      <ul className="legend">{parts.map((p) => <li key={p.id}><i className={"key " + p.cls} />{p.name} <b>{p.n}</b></li>)}</ul>
    </figure>
  );
}

