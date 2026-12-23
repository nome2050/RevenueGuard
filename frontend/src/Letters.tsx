import { useEffect, useState } from "react";
import { cash, type Letter } from "./api";

export function Letters({ letters }: { letters: Letter[] }) {
  const [supplier, setSupplier] = useState(letters[0].supplier);
  const letter = letters.find((l) => l.supplier === supplier) ?? letters[0];
  const [text, setText] = useState(letter.body);
  const [copied, setCopied] = useState(false);
  useEffect(() => { setText(letter.body); setCopied(false); }, [letter.supplier, letter.body]);

  const download = () => {
    const url = URL.createObjectURL(new Blob([`${letter.subject}\n\n${text}`], { type: "text/plain;charset=utf-8" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: `recovery ${letter.supplier}.txt` });
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <section className="letters">
      <h1>Letters to suppliers</h1>
      <p className="lead">Drafted from the errors you chose to claim back. Read and edit each one, then copy or download it. The app never sends anything.</p>
      <div className="tabs" role="group" aria-label="Supplier">
        {letters.map((l) => (
          <button key={l.supplier} className="quiet" aria-pressed={l.supplier === letter.supplier} onClick={() => setSupplier(l.supplier)}>
            {l.supplier} <span className="num">{cash(l.total)}</span>
          </button>
        ))}
      </div>
      <p key={letter.subject} className="subject" dir="auto">{letter.subject}</p>
      <textarea key={letter.supplier} aria-label={`Letter to ${letter.supplier}`} dir={letter.lang === "ar" ? "rtl" : "ltr"} value={text} onChange={(e) => setText(e.target.value)} />
      <div className="actions">
        <button onClick={() => navigator.clipboard.writeText(`${letter.subject}\n\n${text}`).then(() => setCopied(true))}>{copied ? "Copied" : "Copy letter"}</button>
        <button className="quiet" onClick={download}>Download letter</button>
      </div>
    </section>
  );
}
