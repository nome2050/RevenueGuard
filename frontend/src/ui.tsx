import { useEffect, useRef, useState } from "react";
import type { Flow } from "./api";

export const ICONS: Record<string, string> = {
  dashboard: "M4 4h7v7H4zM13 4h7v4h-7zM13 11h7v9h-7zM4 13h7v7H4z",
  findings: "M10 4a6 6 0 1 0 0 12a6 6 0 0 0 0-12zM14.5 14.5L20 20",
  letters: "M4 6h16v12H4zM4 7l8 6 8-6",
  investigate: "M8 5l11 7-11 7z",
  documents: "M7 3h7l4 4v14H7zM14 3v4h4M10 12h5M10 16h5",
  aiops: "M5 4a2 2 0 1 0 0 4a2 2 0 0 0 0-4zM5 16a2 2 0 1 0 0 4a2 2 0 0 0 0-4zM19 10a2 2 0 1 0 0 4a2 2 0 0 0 0-4zM7 7l10 4M7 17l10-4",
  activity: "M12 4a8 8 0 1 0 0 16a8 8 0 0 0 0-16zM12 8v4l3 2",
  folder: "M3 6.5a1.5 1.5 0 0 1 1.5-1.5h4.6l2 2.5h8.4a1.5 1.5 0 0 1 1.5 1.5v9a1.5 1.5 0 0 1-1.5 1.5h-15a1.5 1.5 0 0 1-1.5-1.5z",
  check: "M5 12l4.5 4.5L19 7",
  upload: "M12 16V5M7 10l5-5 5 5M5 19h14",
};
export const Icon = ({ name }: { name: string }) => <svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS[name]} /></svg>;

/** The AI icon. It moves fast only while a model is really at work, never for fixed code or the offline rules. */
export const Core = ({ working, small, x, y }: { working: boolean; small?: boolean; x?: number; y?: number }) => (
  <svg x={x} y={y} className={"core" + (working ? " working" : "") + (small ? " small" : "")} viewBox="0 0 64 64" aria-hidden="true">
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
/** Asks which check to run before the files are chosen. */
export function ChooseFlow({ onChoose, onClose }: { onChoose: (flow: Flow) => void; onClose: () => void }) {
  const box = useRef<HTMLDialogElement>(null);
  useEffect(() => { box.current?.showModal(); }, []);
  return (
    <dialog ref={box} className="search choose" aria-labelledby="choose-title" onClose={onClose} onClick={(e) => e.target === box.current && onClose()}>
      <h2 id="choose-title">What do you want to check?</h2>
      <p>Choose one, then select your files.</p>
      {FLOWS.map(([id, name, text]) => <button key={id} className="flow" onClick={() => { onChoose(id); onClose(); }}><b>{name}</b><small>{text}</small></button>)}
    </dialog>
  );
}

export type Command = { name: string; hint: string; path: string };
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
