import { useEffect, useState } from "react";
import { api, type Automation as Saved } from "./api";
import { Icon } from "./ui";

/** Checks that start on their own. Each check uses AI calls, so all of them are off until a person turns them on. */
export function Automation() {
  const [saved, setSaved] = useState<Saved | null>(null);
  const [a, setA] = useState<Saved | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [working, setWorking] = useState(false);
  useEffect(() => { api.automation().then((s) => { setSaved(s); setA(s); }, (e) => setResult({ ok: false, text: (e as Error).message })); }, []);
  if (!saved || !a) return result && <p className="result-line bad" role="alert"><Icon name="alert" />{result.text}</p>;
  const set = (k: keyof Saved, v: boolean | number | string) => { setA({ ...a, [k]: v }); setResult(null); };
  const dirty = (Object.keys(a) as (keyof Saved)[]).some((k) => a[k] !== saved[k]);
  const badMinutes = !Number.isInteger(a.replies_every_minutes) || a.replies_every_minutes < 0 || a.replies_every_minutes > 1440;
  const save = async () => {
    setWorking(true);
    try { const n = await api.saveAutomation(a); setSaved(n); setA(n); setResult({ ok: true, text: "Automation saved." }); }
    catch (e) { setResult({ ok: false, text: (e as Error).message }); } finally { setWorking(false); }
  };
  const on = a.check_after_upload || !!a.replies_every_minutes || !!a.daily_check_at;
  return (
    <form className="panel" onSubmit={(e) => { e.preventDefault(); if (!badMinutes) save(); }}>
      <div className="section-head"><div><h2><Icon name="activity" />Checks on their own</h2>
        <p className="lead">Run while nobody is using the app. A check never starts while a person is loading files or checking, and its results appear like any other. Each full check uses AI calls, which your AI provider may charge for.</p></div>
        <span className={"status-pill " + (on ? "ok" : "off")}>{on ? "On" : "Off"}</span></div>
      <div className="form-grid">
        <label className="field wide"><span><input type="checkbox" checked={a.check_after_upload} onChange={(e) => set("check_after_upload", e.target.checked)} /> Check after every upload</span>
          <small>A full check starts in the background when an upload adds invoices and has no problems. One check per upload.</small></label>
        <label className={"field" + (badMinutes ? " bad" : "")}>Look for supplier replies every (minutes)
          <input type="number" min={0} max={1440} value={a.replies_every_minutes} onChange={(e) => set("replies_every_minutes", +e.target.value)} />
          <small>{badMinutes ? "Between 0 and 1440" : "0 is off. Reads the mailbox for answers to your claims."}</small></label>
        <label className="field">Full check every day at
          <input type="time" value={a.daily_check_at} onChange={(e) => set("daily_check_at", e.target.value)} />
          <small>The server's time. Empty is off. Once a day, and only when invoices are loaded.</small></label>
      </div>
      {result && <p className={"result-line " + (result.ok ? "ok" : "bad")} role="status"><Icon name={result.ok ? "check" : "alert"} />{result.text}</p>}
      {dirty && <div className="save-bar"><span>You have unsaved changes.</span><span className="actions">
        <button type="button" className="quiet" onClick={() => setA(saved)}>Discard</button>
        <button disabled={badMinutes || working}>{working ? "Saving…" : "Save changes"}</button></span></div>}
    </form>
  );
}
