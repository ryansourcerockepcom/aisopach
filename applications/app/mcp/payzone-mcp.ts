// PayZone in your own Claude: a small MCP server (stdio, no dependencies) that Claude Desktop or Claude Code runs on
// your computer. Claude reads the data room under your own Claude plan; this server gives it the PayZone method, does
// every number with the same valuation the app uses, and writes the dashboard file, the memo and the workbook.
// Built to public/downloads/payzone-mcp.mjs by `npm run build:mcp`. Needs Node 24 or later.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { DISCLAIMER_SHORT } from "../src/disclaimers.ts";
import { evaluate, K2_EXAMPLE, problems, type EvalInputs } from "../src/payzone.ts";
import { evalFile, fileStem, lede, memoHtml, usd, workbookSheets } from "../src/payzoneoutputs.ts";
import TYPES_SRC from "../src/payzone.ts?raw";
import { xlsx } from "../src/xlsx.ts";

const VERSION = "1.0.0";

/** The input types, as the valuation reads them: everything before the run options. */
const TYPES = TYPES_SRC.slice(TYPES_SRC.indexOf("export type ScenarioName"), TYPES_SRC.indexOf("export interface RunOpts"));

const METHOD = `# The PayZone method (as in the K2 Lot 169085 and Reed Lot 157129 evaluations)

You are preparing a bid evaluation of an oil and gas interest from the seller's data room. You do the reading and the
judgement; the payzone_value tool does every number. Never compute present values yourself.

1. Inventory the data room: list every file and what it is. Read every page (check stubs, revenue statements,
   division orders, assignments, leases, unit designations, production exports, offset data).
2. Settle the interest: what is sold, its owner decimal per well (from the division order or the stubs), and the
   effective date. Put the wells in "wells".
3. Calibrate the net-back to the stubs: gas $/mcf received vs Henry Hub for that month gives btu and gasDiff;
   deductions per mcf go in gasDed (negative); taxes as fractions; NGL as gallons per mcf and a fraction of WTI;
   oil realisation as a fraction of WTI. Record each check in "checks" (net = this lot's lines only).
4. History: monthly 8/8ths oil and gas for the unit from the data room or public records, in "history".
5. Decline cases: Low, Base, High. qi = 8/8ths monthly volume at the effective month; de = first-year effective
   decline (0.25 = 25%); b; dmin = terminal annual decline. Say why for each case.
6. Prices: the futures strip (CME settlements by month for Henry Hub and WTI) as of the valuation date, in "strip",
   with "stripSource". If you cannot get the strip, ask the user for it or for flat prices.
7. Economic limit ("floor"): the 8/8ths net revenue per month below which the wells would be shut in (a proxy for LOE).
8. Leave "bid" out to use the default range (Base PV25 to PV15, walk away at Base PV10), or set it with a reason.
9. Write the narrative: bottom line, what is sold, history, pricing, risks, upside, what to ask the seller, method,
   sources. Plain words, specific numbers, no hedging filler.
10. Call payzone_value with the inputs. Read the result, fix anything that looks wrong, and call it again.
11. Call payzone_save with the inputs and the data room folder. Tell the user the files it wrote, and that the
    .payzone.json file opens in AIsopach > PayZone > "Open a file" as the full live dashboard.

Every output carries this notice and you must repeat it to the user with the result: ${DISCLAIMER_SHORT}

## The inputs (TypeScript types; send them as JSON, version 1)

${TYPES}
## A complete example (K2, Lot 169085)

${JSON.stringify(K2_EXAMPLE)}
`;

const INPUTS_SCHEMA = {
  type: "object",
  description: "The EvalInputs JSON described by payzone_method.",
  additionalProperties: true,
};

const TOOLS = [
  {
    name: "payzone_method",
    description: "The PayZone evaluation method, the exact input format and a complete example. Call this first, before reading the data room.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "payzone_value",
    description: "Value an interest from its evaluation inputs: Low/Base/High present values at 0-40%, the bid range, the tornado and the price cases. Returns a summary and any problems with the inputs.",
    inputSchema: { type: "object", properties: { inputs: INPUTS_SCHEMA }, required: ["inputs"], additionalProperties: false },
  },
  {
    name: "payzone_save",
    description: "Write the evaluation file (.payzone.json, opens as the live dashboard in AIsopach PayZone), the memo (.html) and the workbook (.xlsx) into a folder.",
    inputSchema: {
      type: "object",
      properties: { inputs: INPUTS_SCHEMA, folder: { type: "string", description: "Folder to write into, e.g. the data room's own folder." } },
      required: ["inputs", "folder"],
      additionalProperties: false,
    },
  },
];

const PROMPTS = [
  {
    name: "evaluate_data_room",
    description: "Evaluate the data room in a folder for a bid, the PayZone way.",
    arguments: [{ name: "folder", description: "The data room folder", required: true }],
  },
];

function summary(inputs: EvalInputs): string {
  const ev = evaluate(inputs);
  const lines = [`# ${inputs.title}`, "", lede(ev), ""];
  lines.push("| Scenario | Yr 1 cash | Life cash | Life (mo) | PV10 | PV15 | PV20 | PV25 |", "|---|---|---|---|---|---|---|---|");
  for (const s of ev.scenarios)
    lines.push(`| ${s.scenario} | ${usd(s.yr1)} | ${usd(s.life)} | ${s.lifeMonths} | ${usd(s.pv[0.1] ?? 0)} | ${usd(s.pv[0.15] ?? 0)} | ${usd(s.pv[0.2] ?? 0)} | ${usd(s.pv[0.25] ?? 0)} |`);
  lines.push("", `Indicated bid range ${usd(ev.bid.low)} to ${usd(ev.bid.high)}, walk away above ${usd(ev.bid.walkAway)}${ev.bid.computed ? " (default: Base PV25 to PV15, walk away at Base PV10)" : ""}.`);
  lines.push("", "Tornado on Base PV10 (low / high):");
  for (const t of ev.tornado.slice(0, 6)) lines.push(`- ${t.name}: ${usd(t.lo)} / ${usd(t.hi)} (swing ${usd(t.swing)})`);
  lines.push("", "Price cases (Base volumes), PV10:");
  for (const p of ev.priceCases) lines.push(`- ${p.name}: ${usd(p.pv10)}, life ${p.life} months`);
  if (ev.trailingAnnual) lines.push("", `Recent checks annualised: ${usd(ev.trailingAnnual)}.`);
  lines.push("", `Notice: ${DISCLAIMER_SHORT}`);
  return lines.join("\n");
}

function asInputs(raw: unknown): { inputs: EvalInputs } | { problem: string } {
  let v = raw;
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      return { problem: "The inputs are not valid JSON." };
    }
  }
  const bad = problems(v as Partial<EvalInputs>);
  if (bad.length) return { problem: `Fix these and call again: ${bad.join(" ")}` };
  return { inputs: { horizon: 300, ...(v as EvalInputs), version: 1 } };
}

type Content = { content: { type: "text"; text: string }[]; isError?: boolean };
const text = (t: string, isError = false): Content => ({ content: [{ type: "text", text: t }], ...(isError ? { isError } : {}) });

export function callTool(name: string, args: Record<string, unknown>): Content {
  if (name === "payzone_method") return text(METHOD);
  if (name === "payzone_value" || name === "payzone_save") {
    const r = asInputs(args.inputs);
    if ("problem" in r) return text(r.problem, true);
    if (name === "payzone_value") return text(summary(r.inputs));
    const folder = typeof args.folder === "string" && args.folder ? resolve(args.folder) : "";
    if (!folder) return text("Give the folder to write into.", true);
    const ev = evaluate(r.inputs);
    const stem = fileStem(r.inputs.title);
    mkdirSync(folder, { recursive: true });
    const out = [
      [join(folder, `${stem}.payzone.json`), evalFile(r.inputs)],
      [join(folder, `${stem}_Evaluation.html`), memoHtml(ev, new Date().toISOString().slice(0, 10))],
      [join(folder, `${stem}_Valuation.xlsx`), xlsx(workbookSheets(ev))],
    ] as const;
    for (const [p, body] of out) writeFileSync(p, body);
    return text(
      `Wrote:\n${out.map(([p]) => `- ${p}`).join("\n")}\n\nOpen the .payzone.json file in AIsopach > PayZone > "Open a file" for the live dashboard.\n\nNotice: ${DISCLAIMER_SHORT}`,
    );
  }
  return text(`No tool named ${name}.`, true);
}

type Msg = { jsonrpc: "2.0"; id?: number | string; method?: string; params?: Record<string, unknown> };

export function handle(msg: Msg): object | null {
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id: msg.id, result });
  const fail = (code: number, message: string) => ({ jsonrpc: "2.0", id: msg.id, error: { code, message } });
  const p = msg.params ?? {};
  switch (msg.method) {
    case "initialize":
      return reply({
        protocolVersion: typeof p.protocolVersion === "string" ? p.protocolVersion : "2025-06-18",
        capabilities: { tools: {}, prompts: {} },
        serverInfo: { name: "payzone", title: "AIsopach PayZone", version: VERSION },
        instructions: "Call payzone_method before evaluating a data room. All numbers come from payzone_value; never compute present values yourself.",
      });
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: TOOLS });
    case "tools/call": {
      try {
        return reply(callTool(String(p.name), (p.arguments as Record<string, unknown>) ?? {}));
      } catch (e) {
        return reply(text(`PayZone failed: ${e instanceof Error ? e.message : String(e)}`, true));
      }
    }
    case "prompts/list":
      return reply({ prompts: PROMPTS });
    case "prompts/get": {
      const folder = String((p.arguments as Record<string, unknown> | undefined)?.folder ?? "this folder");
      return reply({
        description: PROMPTS[0]!.description,
        messages: [{ role: "user", content: { type: "text", text: `Use PayZone to evaluate the data room in ${folder} for a bid. Call payzone_method first, then follow it, and save the results into ${folder}.` } }],
      });
    }
    default:
      if (msg.id === undefined) return null; // a notification
      return fail(-32601, `Method not found: ${msg.method}`);
  }
}

if (Number(process.versions.node.split(".")[0]) < 24) {
  process.stderr.write(`PayZone needs Node.js 24 or later; this is ${process.version}.\n`);
}

if (process.argv[1] && /payzone-mcp\.(m?js|ts)$/.test(process.argv[1]) && !process.env.PAYZONE_MCP_NO_MAIN) {
  const rl = createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    let msg: Msg;
    try {
      msg = JSON.parse(line);
    } catch {
      process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })}\n`);
      return;
    }
    const out = handle(msg);
    if (out) process.stdout.write(`${JSON.stringify(out)}\n`);
  });
}
