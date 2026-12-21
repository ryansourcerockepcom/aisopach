// Writes the projects that tests/parity.rs runs, with the figures the app gives for them, and the state tax table the
// app ships. Run it again whenever the app's economics change (applications/app/src/bookparity.test.ts says when):
//   node --experimental-strip-types --no-warnings book/fixtures/gen_parity.ts   (from services/lambdas)
import { writeFileSync } from "node:fs";
const P = await import(new URL("../../../../applications/app/src/bookparity.ts", import.meta.url).href);
for (const [name, text] of Object.entries(P.fixtures())) writeFileSync(new URL(name, import.meta.url), text as string);
console.log("parity.json and state_severance.json written");
