import { useEffect, useRef, useState } from "react";
import { api, cash, fileUrl, go, type FileView, type Mark } from "./api";

const letter = (n: number) => (n > 25 ? String.fromCharCode(64 + Math.floor(n / 26)) : "") + String.fromCharCode(65 + (n % 26));
const words = (m: Mark) => (m.verdict === "dismissed" ? "Looked wrong, but is correct" : `${m.verdict === "confirmed" ? "Overpaid" : "Not sure"}, ${cash(m.amount, m.currency)}`);

/** Shows a PDF, scan, spreadsheet or text file with the errors marked on it. `focus` picks out one finding. */
export function Viewer({ name, focus }: { name: string; focus?: string }) {
  const [view, setView] = useState<FileView | null>(null);
  const [error, setError] = useState("");
  const [zoom, setZoom] = useState(100);
  const [asked, setAsked] = useState<string | undefined>(focus);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    setView(null);
    setError("");
    api.view(name).then((v) => live && setView(v), (e: Error) => live && setError(e.message));
    return () => { live = false; };
  }, [name]);
  useEffect(() => setAsked(focus), [focus, name]);
  // With a finding open, show only its marks. Otherwise show every error in the file.
  const marks = view?.marks.filter((m) => (focus ? m.finding === focus : m.verdict !== "dismissed")) ?? [];
  const show = () => {
    const at = box.current?.querySelector<HTMLElement>("[data-first]");
    if (at && box.current) box.current.scrollTop += at.getBoundingClientRect().top - box.current.getBoundingClientRect().top - box.current.clientHeight / 3;
  };
  useEffect(() => { if (view && view.type !== "pages") show(); }, [view, focus]);
  const chosen = marks.find((m) => m.finding === asked);
  const cls = (m: Mark) => `mark ${m.verdict}` + (m === chosen ? " on" : "");

  return (
    <div className="viewer">
      <div className="tools">
        <b>{name}</b>
        <span>{!view ? "" : marks.length ? `${marks.length} marked` : "Nothing marked"}</span>
        {view?.type === "pages" && <>
          <button className="quiet" aria-label="Zoom out" disabled={zoom <= 60} onClick={() => setZoom(zoom - 20)}>−</button>
          <button className="quiet" aria-label="Zoom in" disabled={zoom >= 200} onClick={() => setZoom(zoom + 20)}>+</button></>}
        <a href={fileUrl(name, "original")} download>Download original</a>
      </div>
      {error && <p className="notice bad" role="alert">{error}</p>}
      {view?.type === "pages" && view.scan && <p className="scan-note">{view.located
        ? "Scanned page, read by the vision model and straightened. Compare the figures with the picture before you claim."
        : "Scanned page, read by the vision model. The rows could not be located safely, so the error is not marked on the picture."}</p>}
      <div className="canvas" ref={box} tabIndex={0} aria-label={`Contents of ${name}`}>
        {!view && !error && <p className="lead">Opening the file.</p>}
        {view?.type === "pages" && Array.from({ length: view.pages }, (_, n) => (
          <div className="page" key={n} style={{ width: `${zoom}%` }}>
            <img src={fileUrl(name, `pages/${n}.png`)} alt={`Page ${n + 1} of ${name}`} onLoad={() => marks[0]?.page === n && show()} />
            {marks.filter((m) => m.page === n && m.box).map((m, i) => {
              const [l, t, r, b] = m.box!;
              return <button key={m.finding + i} data-first={m === marks[0] || undefined} className={cls(m)} title={`${m.label}. ${words(m)}`} aria-label={`${words(m)}: ${m.label}`}
                style={{ left: `${l * 100 - .6}%`, top: `calc(${t * 100}% - 5px)`, width: `${(r - l) * 100 + 1.2}%`, height: `calc(${(b - t) * 100}% + 10px)` }} onClick={() => setAsked(m.finding)} />;
            })}
          </div>
        ))}
        {view?.type === "sheet" && (
          <table className="sheet">
            <thead><tr><th />{(view.rows[0] ? Array.from({ length: Math.max(...view.rows.map((r) => r.length)) }) : []).map((_, i) => <th key={i}>{letter(i)}</th>)}</tr></thead>
            <tbody>{view.rows.map((r, i) => {
              const m = marks.find((x) => x.row === i);
              return <tr key={i} className={m && cls(m)} data-first={(m && m === marks[0]) || undefined} title={m && `${m.label}. ${words(m)}`} onClick={m && (() => setAsked(m.finding))}>
                <th scope="row">{i + 1}</th>{r.map((c, j) => <td key={j} className={c && !isNaN(+c) ? "num" : ""}>{c}</td>)}</tr>;
            })}</tbody>
          </table>
        )}
        {view?.type === "text" && <div className="text" dir="auto">{view.lines.map((ln, i) => {
          const m = marks.find((x) => x.row === i);
          return <p key={i} dir="auto" className={m && cls(m)} data-first={(m && m === marks[0]) || undefined} onClick={m && (() => setAsked(m.finding))}>{ln || "\u00a0"}</p>;
        })}</div>}
      </div>
      {!focus && chosen && (
        <div className="chosen" role="status"><span><b>{chosen.invoice_no}: {words(chosen)}</b> {chosen.label}</span>
          <button onClick={() => go("findings/" + encodeURIComponent(chosen.finding))}>Review this</button></div>
      )}
    </div>
  );
}
