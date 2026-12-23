import { useEffect, useState } from "react";
import { api, type AuditRow } from "./api";

/** Who did what, and when. The last 100 entries. */
export function Activity() {
  const [rows, setRows] = useState<AuditRow[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => { api.audit().then(setRows, (e: Error) => setError(e.message)); }, []);
  return (
    <section>
      <h1>History</h1>
      <p className="lead">Every file added, check run and decision made is recorded. Times are in UTC.</p>
      {error && <p className="notice bad" role="alert">{error}</p>}
      <div className="scroll"><table className="grid">
        <thead><tr><th>Time</th><th>Who</th><th>What</th><th>Details</th></tr></thead>
        <tbody>{rows?.map((r, i) => <tr key={i}><td className="nowrap">{r.at}</td><td>{r.actor}</td><td className="nowrap">{r.action}</td><td className="detail">{r.detail}</td></tr>)}</tbody>
      </table></div>
    </section>
  );
}
