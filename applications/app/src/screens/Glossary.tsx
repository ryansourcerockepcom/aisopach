import { GLOSSARY } from "../help.tsx";

/** Every term the app uses, in plain words, on one page. The same text shows when hovering a dotted term. */
export function GlossaryScreen() {
  const terms = Object.entries(GLOSSARY).sort(([a], [b]) => a.localeCompare(b));
  return (
    <>
      <section className="head">
        <div>
          <p className="eyebrow">Words explained</p>
          <h1>What the terms mean</h1>
        </div>
        <p className="muted">Anywhere in the app, a word with a dotted underline shows its meaning when you point at it.</p>
      </section>
      <section className="panel">
        <dl className="glossary">
          {terms.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      </section>
    </>
  );
}
