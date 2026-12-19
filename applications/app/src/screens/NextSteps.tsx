// Home's guide to the job in hand: pick the job, see its steps in order with what is done, and go straight
// to the next one with a single button.
import type { Issue } from "../checks.ts";
import type { Book } from "../workbench.ts";
import { type Job, JOBS, nextStep, steps, type Target, tick } from "../workflow.ts";

const JOB_KEY = "aisopach-forecast/job";

export function NextSteps({
  book,
  setBook,
  issues,
  onGo,
}: {
  book: Book;
  setBook: (f: (b: Book) => Book) => void;
  issues: Issue[];
  onGo: (t: Target) => void;
}) {
  // Each project keeps its own job; a project from before that takes the last job picked in this browser.
  const known = (j: string | null | undefined): j is Job => !!j && JOBS.some(([k]) => k === j);
  const fallback = localStorage.getItem(JOB_KEY);
  const job: Job = known(book.job) ? book.job : known(fallback) ? fallback : "yearend";
  const setJob = (j: Job) => {
    localStorage.setItem(JOB_KEY, j);
    setBook((b) => ({ ...b, job: j }));
  };
  const list = steps(job, book, issues);
  const next = nextStep(list);
  const done = list.filter((s) => s.done).length;
  return (
    <section className="panel workflow" aria-label="What are you working on?">
      <div className="report-head">
        <div>
          <h2>What are you working on?</h2>
          <p className="muted small">
            {done} of {list.length} steps done for {book.settings.asOf}
            {next ? "" : ". All done."}
          </p>
        </div>
        <fieldset className="seg" aria-label="Job">
          {JOBS.map(([k, label, hint]) => (
            <label key={k} className={job === k ? "on" : ""} title={hint}>
              <input type="radio" name="job" checked={job === k} onChange={() => setJob(k)} />
              {label}
            </label>
          ))}
        </fieldset>
      </div>
      <div className="meter" role="progressbar" aria-valuemin={0} aria-valuemax={list.length} aria-valuenow={done}>
        <i style={{ width: `${(done / list.length) * 100}%` }} />
      </div>
      <ol className="wsteps">
        {list.map((s, i) => {
          const isNext = s === next;
          return (
            <li key={s.key} className={s.done ? "done" : isNext ? "next" : ""}>
              <span className="mark" aria-hidden="true">
                {s.done ? "✓" : i + 1}
              </span>
              <div className="what">
                <b>{s.title}</b>
                <span className="muted small">{s.detail}</span>
              </div>
              <div className="do">
                {s.auto === null && (
                  <label className="check small">
                    <input type="checkbox" checked={s.done} onChange={(e) => setBook((b) => tick(b, job, s.key, e.target.checked))} />
                    Done
                  </label>
                )}
                <button type="button" className={isNext ? "primary" : ""} onClick={() => onGo(s.go)}>
                  {s.button}
                </button>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
