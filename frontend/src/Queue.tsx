import { modelName, type Job, type Queue } from "./api";
import { progress } from "./story";
import { Core, FLOWS } from "./ui";

const nameOf = (j: Job) => FLOWS.find(([id]) => id === j.flow)![1];
/** Why it runs: the question a person asked, or the automatic job that started it. */
const reasonOf = (j: Job) => (j.by ? `Started automatically: ${j.by}` : j.question);

/** The running check with its progress, and the checks waiting behind it. Shown on every page while there is one. */
export function QueuePanel({ queue, model, onStop, watch }: { queue: Queue; model: string; onStop: (id: number) => void; watch: boolean }) {
  const { current: now, waiting } = queue;
  if (!now && !waiting.length) return null;
  const done = now ? progress(now.events) : 0, stopping = now?.state === "stopping";
  const latest = now?.events.filter((e) => (e.text || e.why) && e.kind !== "done").at(-1);
  return (
    <section className="jobs" aria-label="Checks">
      {now && (
        <div className="running">
          <div className="row">
            <b>{!!model && now.flow === "contract" && !stopping && <Core small working />}{stopping ? "Stopping" : "Checking"}: {nameOf(now)}</b>
            <span className="percent">{done}%<small>{now.seconds}s</small></span>
            {watch && <a href="#/check">Watch it work</a>}
            <button className="quiet" disabled={stopping} onClick={() => onStop(now.id)}>{stopping ? "Stopping…" : "Stop"}</button>
          </div>
          <progress value={done} max={100} aria-label={`Progress of the check: ${nameOf(now)}`} />
          <p>{stopping ? `Waiting for the last answer${model ? ` from ${modelName(model)}` : ""}. Nothing from this check is saved.`
            : latest ? <>{latest.case && <b>{latest.case}: </b>}{latest.text || latest.why}</> : "Planning the check."}</p>
        </div>
      )}
      {waiting.length > 0 && (<>
        <h2>Waiting ({waiting.length})</h2>
        <ol>{waiting.map((j) => (
          <li key={j.id}><span><b>{nameOf(j)}</b><small>{reasonOf(j)}</small></span>
            <button className="quiet" aria-label={`Remove from the queue: ${nameOf(j)}, ${reasonOf(j)}`} onClick={() => onStop(j.id)}>Remove</button></li>
        ))}</ol>
      </>)}
    </section>
  );
}
