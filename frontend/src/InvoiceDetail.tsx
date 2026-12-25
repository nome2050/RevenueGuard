import { useEffect, useState, type ReactNode } from "react";
import { api, money, type Check, type InvoiceView } from "./api";

const RESULT: Record<Check["status"], [string, string]> = {
  fail: ["✗", "Failed"], review: ["?", "Not sure"], explained: ["✓", "Explained"], skipped: ["⏲", "Skipped"], pass: ["✓", "Passed"],
};
const ORDER: Check["status"][] = ["fail", "review", "explained", "skipped", "pass"];

/** Beside the document, one tab at a time: why it is a case (the children), then every check, line, payment and detail of the invoice. */
export function InvoiceDetail({ no, version, children }: { no: string; version: string; children: ReactNode }) {
  const [v, setV] = useState<InvoiceView | null>(null);
  const [error, setError] = useState("");
  const [tab, setTab] = useState("Why");
  useEffect(() => { api.invoice(no).then(setV, (e) => setError((e as Error).message)); }, [no, version]);
  const bad = v?.checks.filter((c) => c.status === "fail" || c.status === "review").length;
  const tabs = ["Why", "Checks", "Lines", ...(v?.payments.length ? ["Payments"] : []), "Details"];
  return (
    <div className="case-side">
      <div className="tabs" role="group" aria-label="About this case">{tabs.map((t) =>
        <button key={t} className="quiet" aria-pressed={t === tab} onClick={() => setTab(t)}>{t}{t === "Checks" && !!bad && <small className="count">{bad}</small>}</button>)}</div>
      <div className="case-panel" key={tab} tabIndex={0} aria-label={tab}>
        {tab === "Why" ? children : error ? <p className="notice bad">{error}</p> : !v ? <p className="lead">Opening the invoice.</p> : <Tab v={v} tab={tab} />}
      </div>
    </div>
  );
}

function Tab({ v, tab }: { v: InvoiceView; tab: string }) {
  const { invoice: i, details: d } = v, cur = i.currency || "";
  const amount = (n: number | null | undefined) => (n == null ? "--" : `${cur} ${money(n)}`.trim());
  const net = v.lines.reduce((t, l) => t + l.amount, 0);
  const paid = v.payments.filter((p) => p.type === "payment").reduce((t, p) => t + p.amount, 0);
  const refunded = v.payments.filter((p) => p.type === "refund").reduce((t, p) => t + p.amount, 0);
  const n = (s: Check["status"]) => v.checks.filter((c) => c.status === s).length;
  const lineCheck = (no: number) => v.checks.find((c) => c.check.startsWith(`Line ${no}:`));
  const field = (name: string, value?: string | null) => <div><dt>{name}</dt><dd>{value || <span className="missing">not extracted</span>}</dd></div>;

  return (
    <div className="invoice-detail">
      {tab === "Details" && <>
        <div className="panel"><h3>Company information</h3><dl className="fields">
          {field("Supplier", i.supplier)}{field("Supplier address", d.supplier_address)}{field("Supplier VAT number", d.supplier_vat)}
          {field("Billed to", d.buyer)}{field("Customer address", d.buyer_address)}{field("Customer VAT number", d.buyer_vat)}
          {field("Account number", d.account_no)}{field("Customer reference", d.reference)}{field("Purchase order", i.po_number)}
          {field("Contract on file", v.contracts.join(", "))}{field("Supplier email", v.email)}{i.note && field("Note", i.note)}
        </dl></div>
        <div className="panel"><h3>Billing details</h3><dl className="fields">
          {field("Invoice number", i.invoice_no)}{field("Invoice issue date", i.invoice_date)}{field("Date of supply", d.supply_date)}{field("Payment due date", d.due_date)}
          {field("Currency", cur)}{field("Lines before tax", amount(net))}{field(`Tax${i.tax_rate != null ? ` (${i.tax_rate}%)` : ""}`, amount(i.tax))}
          {field("Total amount due", amount(i.total))}{field("Paid", v.payments.length ? amount(paid) : "")}{refunded > 0 && field("Refunded", amount(refunded))}
          {field("Balance", v.payments.length ? amount(i.total - paid + refunded) : "")}
        </dl></div>
      </>}

      {tab === "Checks" && <div className="panel">
        <h3>Validation checks <span className="lead">— {n("pass") + n("explained")} passed, {n("fail")} failed{n("review") ? `, ${n("review")} to judge` : ""}, {n("skipped")} skipped</span></h3>
        <div className="scroll"><table className="grid checks">
          <thead><tr><th>Check</th><th>Status</th><th className="num">Expected</th><th className="num">Actual</th></tr></thead>
          <tbody>{[...v.checks].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status)).map((c, k) => (
            <tr key={k} className={"s-" + c.status}><td>{c.check}{c.detail && <small>{c.detail}</small>}{!!c.difference && <small>Difference: {money(c.difference)}</small>}</td>
              <td className="nowrap"><span className={"check-state s-" + c.status}>{RESULT[c.status][0]} {RESULT[c.status][1]}</span></td>
              <td className="num">{c.expected == null ? "--" : money(c.expected)}</td><td className="num">{c.actual == null ? "--" : money(c.actual)}</td></tr>
          ))}</tbody>
        </table></div>
      </div>}

      {tab === "Lines" && <div className="panel">
        <h3>Line items</h3>
        <div className="scroll"><table className="grid">
          <thead><tr><th>#</th><th>Code</th><th>Description</th><th className="num">Quantity</th><th className="num">Unit price</th><th className="num">Charge{cur && ` (${cur})`}</th><th /></tr></thead>
          <tbody>{v.lines.map((l) => { const c = lineCheck(l.line_no); return (
            <tr key={l.line_no}><td>{l.line_no}</td><td className="nowrap">{l.code}</td><td dir="auto">{l.description}</td><td className="num">{l.quantity.toLocaleString("en-US")}</td>
              <td className="num">{money(l.unit_price)}</td><td className="num">{money(l.amount)}</td>
              <td>{c && <span className={"check-state s-" + c.status}>{c.status === "pass" ? "✓ adds up" : `✗ should be ${money(c.expected!)}`}</span>}</td></tr>); })}</tbody>
          <tfoot>
            <tr><td colSpan={5}>{v.lines.length} line item(s) · lines before tax</td><td className="num">{money(net)}</td><td /></tr>
            <tr><td colSpan={5}>Tax{i.tax_rate != null && ` (${i.tax_rate}%)`}</td><td className="num">{money(i.tax)}</td><td /></tr>
            <tr><td colSpan={5}>Total printed on the invoice</td><td className="num">{money(i.total)}</td>
              <td>{Math.abs(net + i.tax - i.total) < 0.02 ? <span className="check-state s-pass">✓ matches</span> : <span className="check-state s-fail">✗ lines give {money(net + i.tax)}</span>}</td></tr>
          </tfoot>
        </table></div>
      </div>}

      {tab === "Payments" && <div className="panel">
        <h3>Payments</h3>
        <div className="scroll"><table className="grid">
          <thead><tr><th>Date</th><th>Payment</th><th>Type</th><th className="num">Amount</th><th>Memo</th></tr></thead>
          <tbody>{v.payments.map((p, k) => <tr key={k}><td className="nowrap">{p.payment_date}</td><td>{p.payment_id}</td><td>{p.type === "refund" ? "Refund" : "Payment"}</td><td className="num">{money(p.amount)}</td><td>{p.memo}</td></tr>)}</tbody>
        </table></div>
      </div>}
    </div>
  );
}
