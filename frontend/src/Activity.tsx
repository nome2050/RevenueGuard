import { useEffect, useState } from "react";
import { api, type AuditRow } from "./api";
import { PageHeader } from "./ui";

/** The log stores JSON. Show it as words. */
function plain(detail: string) {
  try {
    const d = JSON.parse(detail);
    if (Array.isArray(d)) return d.map((x) => String(x).split(":").slice(0, 2).join(" ")).join(", ");
    return Object.entries(d).filter(([, v]) => !(Array.isArray(v) && !v.length))
      .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(", ") : v}`).join(". ");
  } catch {
    return detail;
  }
}

/** Who did what, and when. The last 100 entries. */
export function Activity() {
  const [rows, setRows] = useState<AuditRow[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => { api.audit().then(setRows, (e: Error) => setError(e.message)); }, []);
  return (
    <section>
      <PageHeader icon="activity" title="History" lead={<>Every file added, check run and decision made is recorded. Times are in UTC.</>} />
      {error && <p className="notice bad" role="alert">{error}</p>}
      <div className="scroll"><table className="grid">
        <thead><tr><th>Time</th><th>Who</th><th>What</th><th>Details</th></tr></thead>
        <tbody>{rows?.map((r, i) => <tr key={i}><td className="nowrap">{r.at}</td><td>{r.actor}</td><td className="nowrap">{r.action}</td><td className="detail">{plain(r.detail)}</td></tr>)}</tbody>
      </table></div>
    </section>
  );
}
