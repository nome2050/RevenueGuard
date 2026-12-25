import { STEPS, type Step } from "./story";

/** The four steps of the story. Done ones are ticked, the current one is marked, and any step you can reach is a link. */
export function StepBar({ at, reached, note }: { at: Step | null; reached: Step[]; note?: string }) {
  const now = STEPS.findIndex(([id]) => id === at);
  return (
    <ol className="stepbar" aria-label="Steps">
      {STEPS.map(([id, name], i) => {
        const current = id === at, done = i < now;
        const body = <><i aria-hidden="true">{done ? "✓" : i + 1}</i>{name}{current && note && <small>{note}</small>}</>;
        return (
          <li key={id} className={current ? "now" : done ? "done" : ""}>
            {reached.includes(id) && !current
              ? <a href={"#/" + id}>{body}</a>
              : <span aria-current={current ? "step" : undefined} aria-disabled={!current && !reached.includes(id) ? true : undefined}>{body}</span>}
          </li>
        );
      })}
    </ol>
  );
}
