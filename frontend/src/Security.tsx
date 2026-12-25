import { useState } from "react";
import { api, type Settings as Smtp } from "./api";
import { SignOut, useAccount } from "./Login";
import { Head } from "./Settings";
import { Icon } from "./ui";

type Result = { ok: boolean; text: string } | null;
const Line = ({ result }: { result: Result }) =>
  result && <p className={"result-line " + (result.ok ? "ok" : "bad")} role="status"><Icon name={result.ok ? "check" : "alert"} />{result.text}</p>;

/** Sign-in: change the admin password, or sign out. */
export function Security() {
  const who = useAccount();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [result, setResult] = useState<Result>(null);
  const problem = next && next.length < 8 ? "At least 8 characters" : again && again !== next ? "The two passwords are not the same" : "";
  if (!who?.password_set) return (
    <div className="panel">
      <Head icon="shield" title="Sign-in" lead="No password: the app opens directly for anyone who can reach this server. A password is optional; to add one, open the setup link the server printed in its log when it started." pill={["No password", "warn"]} />
    </div>
  );
  return (
    <form className="panel" onSubmit={(e) => {
      e.preventDefault();
      api.changePassword(current, next).then(() => { setCurrent(""); setNext(""); setAgain(""); setResult({ ok: true, text: "Password changed. Everyone else signed in must sign in again." }); },
        (err) => setResult({ ok: false, text: (err as Error).message }));
    }}>
      <Head icon="shield" title="Admin password" lead="Everyone signs in with this password. A sign-in lasts 12 hours." pill={["Signed in", "ok"]} />
      <div className="form-grid">
        <label className="field">Current password<input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} /><small> </small></label>
        <label className={"field" + (problem ? " bad" : "")}>New password<input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} /><small>{problem || "At least 8 characters"}</small></label>
        <label className="field">New password again<input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} /><small> </small></label>
      </div>
      <div className="danger-row"><button disabled={!current || !next || next !== again || !!problem}>Change password</button><SignOut /></div>
      <Line result={result} />
    </form>
  );
}

/** How many model calls one check may make, so a runaway check cannot use up the provider's quota. */
export function AiBudget({ saved, onSaved }: { saved: Smtp; onSaved: (s: Smtp) => void }) {
  const [budget, setBudget] = useState(saved.ai_budget);
  const [result, setResult] = useState<Result>(null);
  return (
    <form className="panel" onSubmit={(e) => {
      e.preventDefault();
      api.saveSettings({ ai_budget: budget }).then((s) => { onSaved(s); setResult({ ok: true, text: "AI budget saved." }); }, (err) => setResult({ ok: false, text: (err as Error).message }));
    }}>
      <Head icon="sparkles" title="AI budget per check" lead="The most model calls one check may make. When it is used up, no new AI work starts: the cases left go to a person and the check still finishes." />
      <div className="form-grid">
        <label className="field">Model calls<input type="number" min={0} step={1} value={budget} onChange={(e) => { setBudget(Math.max(0, Math.round(+e.target.value))); setResult(null); }} /><small>0 means no limit</small></label>
      </div>
      {budget !== saved.ai_budget && <div className="save-bar"><span>You have unsaved changes.</span><span className="actions"><button>Save</button></span></div>}
      <Line result={result} />
    </form>
  );
}
