import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Flow } from "./api";

/** One outline icon set: 24px grid, round 1.75 strokes. Shapes follow the open Lucide set (ISC licence). */
const ICONS: Record<string, string> = {
  dashboard: "M4 3h6a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM14 3h6a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM14 13h6a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-6a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1zM4 13h6a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1z",
  findings: "M11 4a7 7 0 1 0 0 14a7 7 0 0 0 0-14zM21 21l-4.3-4.3M11 8v3M11 14h.01",
  letters: "M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM22 6l-10 7L2 6",
  investigate: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10zM9 12l2 2 4-4",
  documents: "M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7zM14 2v4a2 2 0 0 0 2 2h4M10 9H8M16 13H8M16 17H8",
  aiops: "M10 3h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM4 15h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1zM16 15h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1zM12 9v3M6 15v-3h12v3",
  activity: "M3 12a9 9 0 1 0 9-9a9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5M12 7v5l4 2",
  settings: "M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2zM12 9a3 3 0 1 0 0 6a3 3 0 0 0 0-6z",
  folder: "M3 6.5a1.5 1.5 0 0 1 1.5-1.5h4.6l2 2.5h8.4a1.5 1.5 0 0 1 1.5 1.5v9a1.5 1.5 0 0 1-1.5 1.5h-15a1.5 1.5 0 0 1-1.5-1.5z",
  check: "M20 6L9 17l-5-5",
  upload: "M12 15V3M7 8l5-5 5 5M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4",
  download: "M12 3v12M7 10l5 5 5-5M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4",
  info: "M12 2a10 10 0 1 0 0 20a10 10 0 0 0 0-20zM12 16v-4M12 8h.01",
  card: "M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM2 10h20",
  checks: "M3 7l2 2 4-4M3 17l2 2 4-4M13 6h8M13 12h8M13 18h8",
  receipt: "M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1zM8 8h8M8 12h8M8 16h5",
  wallet: "M19 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0 0 4h14a2 2 0 0 1 2 2v4h-4a2 2 0 0 0 0 4h4v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5",
  building: "M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18zM6 12H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2M18 9h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2M10 6h4M10 10h4M10 14h4M10 18h4",
  sun: "M12 8a4 4 0 1 0 0 8a4 4 0 0 0 0-8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M6.3 17.7l-1.4 1.4M19.1 4.9l-1.4 1.4",
  moon: "M12 3a6 6 0 0 0 9 9a9 9 0 1 1-9-9z",
  monitor: "M4 3h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM8 21h8M12 16v5",
  palette: "M12 22a10 10 0 1 1 10-10c0 2.5-2 4-4.5 4H15a2 2 0 0 0-1.5 3.3A1.7 1.7 0 0 1 12 22zM7.5 10.5h.01M10.5 7h.01M15 7.5h.01M17 11h.01",
  server: "M5 3h14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM5 13h14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2zM7 7h.01M7 17h.01",
  users: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 3a4 4 0 1 0 0 8a4 4 0 0 0 0-8zM22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8",
  sparkles: "M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9zM19 3v4M21 5h-4M5 17v4M7 19H3",
  database: "M12 3c4.4 0 8 1.3 8 3s-3.6 3-8 3-8-1.3-8-3 3.6-3 8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3",
  send: "M22 2L11 13M22 2l-7 20-4-9-9-4z",
  alert: "M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01",
  shield: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z",
  key: "M15.5 2a6.5 6.5 0 0 0-6.2 8.4L2 17.7V22h4.3v-2.3h2.3v-2.3h2.3l1.3-1.3A6.5 6.5 0 1 0 15.5 2zM17 7h.01",
  x: "M18 6L6 18M6 6l12 12",
  trash: "M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6",
  search: "M11 4a7 7 0 1 0 0 14a7 7 0 0 0 0-14zM21 21l-4.3-4.3",
  list: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
  sheet: "M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7zM14 2v4a2 2 0 0 0 2 2h4M8 13h8M8 17h8M12 11v8",
  image: "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM9 8.5a1.5 1.5 0 1 0 0 .01M21 15l-5-5L5 21",
};
export const Icon = ({ name }: { name: string }) => <svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS[name] ?? ICONS.info} /></svg>;

/** The top of every main page: an icon, the title, one line on what the page is for, and its actions. */
export const PageHeader = ({ icon, title, lead, children }: { icon: string; title: string; lead?: ReactNode; children?: ReactNode }) => (
  <header className="page-head">
    <span className="page-icon"><Icon name={icon} /></span>
    <div><h1>{title}</h1>{lead && <p className="lead">{lead}</p>}</div>
    {children && <div className="page-actions">{children}</div>}
  </header>
);

/** How the app looks: light, dark or as the computer is set, and one of three accent colours. Kept in this browser. */
export type Theme = { mode: "light" | "dark" | "system"; accent: "blue" | "teal" | "violet" };
export const ACCENTS: [Theme["accent"], string][] = [["blue", "Blue"], ["teal", "Teal"], ["violet", "Violet"]];
export function useTheme(): [Theme, (t: Theme) => void] {
  const [theme, setTheme] = useState<Theme>(() => ({ mode: "system", accent: "blue", ...JSON.parse(localStorage.getItem("rg-theme") || "{}") }));
  useEffect(() => {
    const dark = matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      document.documentElement.dataset.theme = theme.mode === "system" ? (dark.matches ? "dark" : "light") : theme.mode;
      document.documentElement.dataset.accent = theme.accent;
    };
    apply();
    localStorage.setItem("rg-theme", JSON.stringify(theme));
    dark.addEventListener("change", apply);
    return () => dark.removeEventListener("change", apply);
  }, [theme]);
  return [theme, setTheme];
}

/** The AI icon. It moves fast only while a model is really at work, never for fixed code or the offline rules. */
export const Core = ({ working, small, x, y }: { working: boolean; small?: boolean; x?: number; y?: number }) => (
  // Inside a diagram (x and y given) the size must be set here: CSS width does not size a nested svg, and it would fill the diagram
  <svg x={x} y={y} width={x === undefined ? undefined : 26} height={x === undefined ? undefined : 26} className={"core" + (working ? " working" : "") + (small ? " small" : "")} viewBox="0 0 64 64" aria-hidden="true">
    <circle className="halo" cx="32" cy="32" r="13" /><path className="heart" d="M32 16C33.6 27 37 30.4 48 32C37 33.6 33.6 37 32 48C30.4 37 27 33.6 16 32C27 30.4 30.4 27 32 16z" />
    <circle className="ring one" cx="32" cy="32" r="19" /><circle className="ring two" cx="32" cy="32" r="27" />
  </svg>
);

export type Note = { text: string; undo?: () => void };
/** Says what just happened, with a way back. */
export function Toast({ note, onClose }: { note: Note; onClose: () => void }) {
  useEffect(() => { const t = setTimeout(onClose, 7000); return () => clearTimeout(t); }, [note]);
  return (
    <div className="toast" role="status">
      <span>{note.text}</span>
      {note.undo && <button onClick={() => { note.undo!(); onClose(); }}>Undo</button>}
      <button aria-label="Dismiss" onClick={onClose}>×</button>
    </div>
  );
}

export const FLOWS: [Flow, string, string][] = [
  ["contract", "Invoice and contract", "Compares prices, fees and discounts with the contract, looks for duplicates, and checks the sums. The agents investigate what seems wrong."],
  ["invoice", "Invoice only", "Reconciles each invoice with itself: every line, the total, and the tax rate printed on it. No contract needed, and it uses no AI quota."],
];
type Command = { name: string; hint: string; path: string };
/** Jump to any screen, invoice or file by typing. Opened with Ctrl+K. */
export function Search({ commands, onClose }: { commands: Command[]; onClose: () => void }) {
  const [text, setText] = useState("");
  const [at, setAt] = useState(0);
  const box = useRef<HTMLDialogElement>(null);
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const found = commands.filter((c) => words.every((w) => (c.name + " " + c.hint).toLowerCase().includes(w))).slice(0, 9);
  useEffect(() => { box.current?.showModal(); }, []);
  const open = (c?: Command) => { if (c) { location.hash = "/" + c.path; onClose(); } };
  return (
    <dialog ref={box} className="search" aria-label="Search" onClose={onClose} onClick={(e) => e.target === box.current && onClose()}>
      <input autoFocus aria-label="Search invoices, suppliers, files and screens" placeholder="Type an invoice, supplier, file or screen" value={text}
        onChange={(e) => { setText(e.target.value); setAt(0); }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setAt(Math.min(at + 1, found.length - 1)); }
          if (e.key === "ArrowUp") { e.preventDefault(); setAt(Math.max(at - 1, 0)); }
          if (e.key === "Enter") open(found[at]);
        }} />
      <ul>
        {found.map((c, i) => (
          <li key={c.path}><button className={i === at ? "on" : ""} onMouseMove={() => setAt(i)} onClick={() => open(c)}><span>{c.name}</span><small>{c.hint}</small></button></li>
        ))}
        {!found.length && <li className="none">Nothing matches.</li>}
      </ul>
    </dialog>
  );
}
