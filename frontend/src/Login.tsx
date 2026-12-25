import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { api, type WhoAmI } from "./api";
import { Icon } from "./ui";

const Account = createContext<WhoAmI | null>(null);
export const useAccount = () => useContext(Account);

/** The setup link from the server's log looks like #/setup?token=… */
const setupToken = () => new URLSearchParams(location.hash.split("?")[1] ?? "").get("token") ?? "";

/** Shows the app when the server lets us in. With no password the app opens directly; the setup screen shows only from the setup link. */
export function Gate({ children }: { children: ReactNode }) {
  const [who, setWho] = useState<WhoAmI | null>(null);
  const [error, setError] = useState("");
  useEffect(() => { api.whoami().then(setWho, (e) => setError((e as Error).message)); }, []);
  if (error) return <main><p className="notice bad" role="alert">{error}</p></main>;
  if (!who) return null;
  if (!who.password_set && setupToken()) return <main><Setup onDone={(w) => { location.hash = "/"; setWho(w); }} /></main>;
  if (who.signed_in) return <Account.Provider value={who}>{children}</Account.Provider>;
  return <main><SignIn onDone={setWho} /></main>;
}

function PasswordForm({ title, lead, button, confirm, onSubmit }: {
  title: string; lead: ReactNode; button: string; confirm?: boolean; onSubmit: (password: string) => Promise<void>;
}) {
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const problem = confirm && password.length < 8 ? "At least 8 characters" : confirm && again !== password ? "The two passwords are not the same" : "";
  return (
    <section className="blank">
      <h1><Icon name="shield" /> {title}</h1>
      <p>{lead}</p>
      <form className="form-grid" onSubmit={async (e) => {
        e.preventDefault();
        setWorking(true);
        try { await onSubmit(password); } catch (err) { setError((err as Error).message); } finally { setWorking(false); }
      }}>
        <label className="field">Password<input type="password" autoFocus value={password} autoComplete={confirm ? "new-password" : "current-password"} onChange={(e) => setPassword(e.target.value)} /></label>
        {confirm && <label className={"field" + (again && problem ? " bad" : "")}>The same again<input type="password" value={again} autoComplete="new-password" onChange={(e) => setAgain(e.target.value)} /><small>{again ? problem : " "}</small></label>}
        <button disabled={working || !password || !!problem}>{working ? "One moment…" : button}</button>
      </form>
      {error && <p className="notice bad" role="alert">{error}</p>}
    </section>
  );
}

function SignIn({ onDone }: { onDone: (w: WhoAmI) => void }) {
  return <PasswordForm title="Sign in to RevenueGuard" lead="Type the admin password." button="Sign in" onSubmit={async (p) => onDone(await api.login(p))} />;
}

function Setup({ onDone }: { onDone: (w: WhoAmI) => void }) {
  const token = setupToken();
  if (!token) return (
    <section className="blank">
      <h1><Icon name="shield" /> Set a password first</h1>
      <p>Anyone who can reach this server can use the app until it has a password. The server printed a setup link in its log when it started. Open that link to choose the password.</p>
    </section>
  );
  return <PasswordForm title="Choose the admin password" lead="Everyone who uses this app signs in with it. At least 8 characters." button="Set password and sign in" confirm
    onSubmit={async (p) => onDone(await api.setup(token, p))} />;
}

/** Signs out, if there is a password to sign in with again. */
export function SignOut() {
  const who = useAccount();
  if (!who?.signed_in || !who.password_set) return null;
  return <button className="quiet" onClick={() => api.logout().finally(() => location.reload())}><Icon name="key" />Sign out</button>;
}
