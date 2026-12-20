// The disclosure shown with every report, export and evaluation on screen, and printed in full on every printout.

import { DISCLAIMER_PARAS, DISCLAIMER_SHORT, DISCLAIMER_TITLE } from "../disclaimers.ts";

/** On screen: the short notice with the full text a click away. Not printed (the print notice covers printouts). */
export function Disclaimer({ what }: { what?: string }) {
  return (
    <aside className="disclaimer noprint" role="note" aria-label="Important notice">
      <p>
        <b>Important:</b> {what ? `${what}: ` : ""}
        {DISCLAIMER_SHORT}
      </p>
      <details>
        <summary>Read the full notice</summary>
        {DISCLAIMER_PARAS.map((p) => (
          <p key={p}>{p}</p>
        ))}
      </details>
    </aside>
  );
}

/** The full notice at the end of every printed page set; hidden on screen. */
export function PrintDisclaimer() {
  return (
    <aside className="printdisclaimer" role="note" aria-label="Important notice">
      <h2>{DISCLAIMER_TITLE}</h2>
      {DISCLAIMER_PARAS.map((p) => (
        <p key={p}>{p}</p>
      ))}
    </aside>
  );
}
