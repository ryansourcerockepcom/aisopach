// Reads what someone types in the box ("Appoint Jane Doe as CFO from January 5") into resolutions with their blanks
// filled in. Plain rules, no AI: nothing leaves the computer, and what it cannot read is left blank to be typed.

import { isDate } from "./dates.ts";
import type { Decision } from "./model.ts";
import { type Kind, KINDS, kindOf, type Read, TITLES } from "./resolutionkinds.ts";

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const STATES = "Alabama|Alaska|Arizona|Arkansas|California|Colorado|Connecticut|Delaware|Florida|Georgia|Hawaii|Idaho|Illinois|Indiana|Iowa|Kansas|Kentucky|Louisiana|Maine|Maryland|Massachusetts|Michigan|Minnesota|Mississippi|Missouri|Montana|Nebraska|Nevada|New Hampshire|New Jersey|New Mexico|New York|North Carolina|North Dakota|Ohio|Oklahoma|Oregon|Pennsylvania|Rhode Island|South Carolina|South Dakota|Tennessee|Texas|Utah|Vermont|Virginia|Washington|West Virginia|Wisconsin|Wyoming";
// West Virginia before Virginia.
const STATE = new RegExp(`\\b(${STATES.split("|").sort((a, b) => b.length - a.length).join("|")})\\b`, "gi");
const pad = (n: number) => String(n).padStart(2, "0");

/** The date in a sentence, and the words that gave it. A day with no year is this year's, or next year's once it is well past. */
export function findDate(s: string, on: string): { date: string; words: string } | null {
  const iso = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(s);
  if (iso && isDate(iso[0])) return { date: iso[0], words: iso[0] };
  const us = /\b(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})\b/.exec(s);
  if (us) {
    const d = `${us[3]!.length === 2 ? `20${us[3]}` : us[3]}-${pad(Number(us[1]))}-${pad(Number(us[2]))}`;
    if (isDate(d)) return { date: d, words: us[0] };
  }
  const m = new RegExp(`\\b(${MONTHS.map((x) => `${x}|${x.slice(0, 3)}\\.?`).join("|")}|sept\\.?)\\s+(\\d{1,2})(?:st|nd|rd|th)?(?!\\d)(?:,?\\s+(\\d{4}))?`, "i").exec(s);
  if (m) {
    const at = MONTHS.findIndex((x) => x.startsWith(m[1]!.toLowerCase().slice(0, 3))) + 1;
    const y = Number(on.slice(0, 4));
    let d = `${m[3] ?? y}-${pad(at)}-${pad(Number(m[2]))}`;
    if (!m[3] && d < `${y - (on.slice(5) < "03" ? 1 : 0)}-${pad(Math.max(1, Number(on.slice(5, 7)) - 2))}-01`) d = `${y + 1}${d.slice(4)}`;
    if (isDate(d)) return { date: d, words: m[0] };
  }
  const near = /\b(today|immediately|right away)\b/i.exec(s);
  return near ? { date: on, words: near[0] } : null;
}
const times = (w: string | undefined) => ({ k: 1e3, thousand: 1e3, m: 1e6, mm: 1e6, million: 1e6, billion: 1e9 })[(w ?? "").toLowerCase()] ?? 1;
const NUM = "(\\d[\\d,]*(?:\\.\\d+)?|\\.\\d+)";
const figure = (n: string, w?: string) => String(Number((Number(n.replace(/,/g, "")) * times(w)).toPrecision(12)));
const PRICE = new RegExp(`\\$\\s?${NUM}\\s*(?:an? |per |for each |/ ?)(?:share|unit|member|one)|\\$\\s?${NUM}\\s*(?:each|apiece)|(?:strike(?: price)?(?: of)?|exercise price(?: of)?|priced? (?:of|at)) \\$?${NUM}`, "i");
const small = new Set(["a", "an", "the", "of", "to", "at", "with", "from", "for", "and", "as", "in", "on", "by", "our", "new", "effective", "starting", "start", "is", "be", "into", "under"]);
const words = (s: string) => s.trim().split(/\s+/).filter(Boolean);
/** Title Case for a name typed or dictated in small letters. */
const cased = (s: string) => (/[A-Z]/.test(s) ? s : words(s).map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" "));
const tidy = (s: string) => s.replace(/^[\s,:"“']+|[\s,.;:"”']+$/g, "").replace(/^(the|a|an|our)\s+/i, "");
/** Where the useful part of a phrase stops. */
const STOP = /\s+(?:effective|starting|beginning|as of|from (?=january|february|march|april|may|june|july|august|september|october|november|december|\d)|on (?=january|february|march|april|may|june|july|august|september|october|november|december|\d)|for (?=\$|up to|\d)|at (?=\$|\d)|up to|in place of|replacing|because|payable|so that|with (?=a |two|any|vesting|an? )|and (?=then|also))/i;
const cut = (s: string) => tidy(s.split(STOP)[0]!.split(/[;\n]|\.\s|, (?=(?:to|for|with|effective|as|who|at|and)\b)/)[0]!);
/** A run of capitalised words: "First Basin Bank, N.A.", "Luis Ortega". */
const CAPS = "((?:[A-Z][\\w&.'’-]*)(?:,? (?:(?:of|and|de|del|van|von|the|&) )?(?:[A-Z][\\w&.'’-]*|\\d+))*(?:,? (?:LLC|L\\.?P\\.?|Inc\\.?|Corp\\.?|Ltd\\.?|N\\.A\\.?))?)";
const JOBS = new RegExp(TITLES.map(([r]) => r.source).join("|"), "i");

interface From {
  s: string;
  on: string;
  known: string[];
}
const READ: Record<Read, (x: From) => string> = {
  all: ({ s }) => s.trim(),
  date: ({ s, on }) => findDate(s, on)?.date ?? "",
  title: ({ s }) => TITLES.flatMap(([r, t]) => { const m = r.exec(s); return m ? [{ at: m.index, t }] : []; }).sort((a, b) => a.at - b.at)[0]?.t ?? "",
  price: ({ s }) => { const m = PRICE.exec(s); const n = m && (m[1] ?? m[2] ?? m[3]); return n ? figure(n) : ""; },
  money: ({ s }) => {
    const rest = s.replace(PRICE, " ");
    const m = new RegExp(`\\$\\s?${NUM}\\s*(k|mm?|thousand|million|billion)?\\b`, "i").exec(rest) ?? new RegExp(`\\b${NUM}\\s*(k|thousand|million|billion)?\\s+dollars`, "i").exec(rest);
    return m ? figure(m[1]!, m[2]) : "";
  },
  qty: ({ s }) => {
    const m = new RegExp(`(?<!\\$\\s?)\\b${NUM}\\s*(k|m|thousand|million|billion)?\\s+(?:(?:new|more|additional|restricted|common|preferred|incentive|stock|class \\w|series \\w)\\s+)*(?:shares?|units|options|rsus?|warrants|interests)`, "i").exec(s) ?? new RegExp(`\\b(?:to|of)\\s+${NUM}\\s*(k|thousand|million|billion)?\\b(?!\\s*(?:%|percent|for|dollars|st|nd|rd|th))`, "i").exec(s.replace(/\$\s?[\d,.]+\s*(k|m|million)?/gi, " "));
    return m ? figure(m[1]!, m[2]) : "";
  },
  percent: ({ s }) => { const m = /\b(\d+(?:\.\d+)?)\s*(?:%|percent)/i.exec(s); return m ? `${m[1]}%` : ""; },
  ratio: ({ s }) => { const m = /\b(\d+|one|two|three|four|five|ten|twenty)[ -](?:for|to)[ -](\d+|one|two|three|four|five|ten|twenty)\b/i.exec(s); return m ? `${m[1]} for ${m[2]}` : ""; },
  state: ({ s }) => { const all = [...s.matchAll(STATE)].map((m) => m[0]); const t = all.at(-1); return t ? cased(t) : ""; },
  newname: ({ s, on }) => {
    const t = s.replace(findDate(s, on)?.words ?? "\0", " ").replace(/\s+(effective|starting|as of|on)\s*[.,]?\s*$/i, "");
    const m = /["“]([^"”]+)["”]/.exec(t) ?? /\b(?:named|called|name (?:of|to|is)|under the name|doing business as|dba|d\.b\.a\.|as|rename (?:it|us|the company|the corporation)?\s*(?:to|as)?|to)\s+(.+)$/i.exec(t);
    return m ? cased(tidy(m[1]!.split(/\s+(?:effective|starting|as of|in (?=[A-Z][a-z]+\s*$)|to hold|for the|because)\b/i)[0]!).replace(/\b(Inc|Corp|Ltd|Co|L\.P|N\.A)$/, "$1.")) : "";
  },
  address: ({ s }) => { const m = /\b(\d+\s+(?:[A-Za-z0-9.'#-]+\s+){0,5}(?:street|st|avenue|ave|road|rd|drive|dr|lane|ln|boulevard|blvd|way|court|ct|parkway|pkwy|highway|hwy|plaza|loop|place|trail|broadway)\b\.?(?:,?\s*(?:suite|ste|unit|floor|apt|#)\.?\s*[\w-]+)?)/i.exec(s); return m ? cased(m[1]!) : ""; },
  bank: ({ s, known }) => {
    const m = new RegExp(`(?:[Aa]t|[Ww]ith|[Ff]rom|[Tt]o)\\s+(?:the\\s+)?${CAPS}`).exec(s) ?? /\b(?:at|with|from)\s+((?:[a-z]+\s+){1,4}(?:bank|credit union))\b/i.exec(s);
    const t = m ? cased(cut(m[1]!)) : "";
    return known.includes(t) && !/bank|credit|capital|lend/i.test(t) ? "" : t;
  },
  person: ({ s, known }) => {
    const k = known.filter((n) => s.toLowerCase().includes(n.toLowerCase())).sort((a, b) => s.toLowerCase().indexOf(a.toLowerCase()) - s.toLowerCase().indexOf(b.toLowerCase()))[0];
    if (k) return k;
    const verb = /\b(?:appoint|elect|name|promote|hire|add|remove|fire|make|install|nominate|replace|accept (?:the )?resignation of|resignation of|dismiss|terminate|let|allow|grant|award|pay|raise for|give)\s+(.+?)(?:'s|’s)?\s+(?:as|to|from|is|be|for|\$?\d|on|with|a\b|an\b|the\b|our\b|who)/i.exec(s)?.[1];
    if (verb && words(verb).length <= 4 && words(verb).length >= 2 && !words(verb).some((w) => small.has(w.toLowerCase())) && !JOBS.test(verb)) return cased(tidy(verb));
    const run = [...s.matchAll(/\b([A-Z][a-z'’-]+(?: [A-Z]\.)?(?: (?:de|del|van|von|la))?(?: [A-Z][a-zA-Z'’-]+)+)\b/g)].map((m) => words(m[1]!).filter((w, i) => i || !/^(Appoint|Elect|Name|Promote|Hire|Add|Remove|Fire|Make|Accept|Grant|Award|Pay|Replace|Approve|Set|Let|Allow|Open|Borrow|Give|Issue|Sell)$/.test(w)).join(" "));
    return run.find((r) => words(r).length >= 2 && !JOBS.test(r) && !/\b(Bank|Company|Inc|LLC|Street|Avenue|Common|Series|Preferred)\b/.test(r) && !new RegExp(STATE.source, "i").test(r)) ?? "";
  },
  party: ({ s, known }) => {
    const m = new RegExp(`\\b(?:to|with|from|by)\\s+(?:the\\s+)?${CAPS}`).exec(s);
    if (m && !MONTHS.includes(m[1]!.split(" ")[0]!.toLowerCase())) return cut(m[1]!);
    return known.find((n) => s.toLowerCase().includes(n.toLowerCase())) ?? "";
  },
};

/** How well a sentence fits each kind, best first. The clearest name for a thing counts most. */
export function match(s: string): { kind: Kind; score: number }[] {
  const hits = KINDS.flatMap((kind, i) => {
    let best = 0;
    kind.find.forEach((r, n) => {
      const m = r.exec(s);
      // Earlier in the sentence and more of it matched: a surer fit.
      if (m) best = Math.max(best, (n ? 6 : 10) + Math.min(3, m[0].length / 14) + Math.max(0, 1 - m.index / 60));
    });
    return best ? [{ kind, score: best - i / 1000 }] : [];
  });
  const has = (id: string) => hits.some((h) => h.kind.id === id);
  const down = (id: string, by: number) => hits.forEach((h) => { if (h.kind.id === id) h.score -= by; });
  // Words shared by two kinds: the narrower one wins.
  if (has("removeofficer") && /\b(remov|resign|terminat|fire|dismiss|step\w* down)/i.test(s)) down("officer", 8);
  if (has("removedirector") && /\b(remov|resign|dismiss|oust)/i.test(s)) { down("director", 8); down("removeofficer", 4); }
  if (has("newclass") && !has("split")) down("issue", 3);
  if (has("insiderloan")) down("borrow", 5);
  if (has("bank") || has("banksigners") || has("borrow")) down("contract", 6);
  if (has("acreage")) down("buy", 5);
  if (has("farmout")) { down("sell", 5); down("acreage", 5); }
  if (has("saleall")) down("sell", 6);
  if (has("agent")) down("office", 8);
  if (has("hire") && has("officer")) down("hire", 5);
  if (has("lease") && has("acreage")) down("lease", 3);
  if (has("grant") || has("plan") || has("newclass") || has("transfer") || has("raise")) { down("issue", 4); down("sell", 6); }
  if (has("issue")) down("sell", 6);
  if (has("subsidiary")) down("organize", 6);
  if (has("name")) down("charter", 5);
  if (has("dba")) down("name", 5);
  if (has("related") || has("bylaws") || has("agent")) down("contract", 6);
  for (const h of hits) if (h.kind.id === "drill" && !/\b(afe|drill\w*|recomplet\w*|work ?over|frac)\b/i.test(s)) h.score -= 5;
  return hits.sort((a, b) => b.score - a.score);
}
export function fieldsFrom(kind: Kind, s: string, on: string, known: string[] = []): Record<string, string> {
  const out: Record<string, string> = {};
  for (const a of kind.asks) {
    if (a.type === "pick") {
      const t = s.toLowerCase();
      out[a.id] = a.options!.find((x) => t.includes(x.toLowerCase())) ?? (a.id === "way" && kind.id === "insiderloan" ? (/\bloan (to|for)\b(?! the company| us)|\blend\b/i.test(s) ? "From the company" : "To the company") : a.id === "how" && /\b(remov|fire|terminat|dismiss)/i.test(s) ? "Removed" : a.options![0]!);
    } else if (a.read) out[a.id] = READ[a.read]({ s, on, known });
  }
  if (kind.id === "grant" || kind.id === "issue") out.cls ??= /\bpreferred\b/i.test(s) ? "Preferred" : /\bcommon\b/i.test(s) ? "Common" : "";
  if (kind.id === "office" && out.street) {
    const m = /,\s*([A-Za-z .'-]+?),?\s+([A-Z]{2})\.?(?:\s+(\d{5}(?:-\d{4})?))?\b/.exec(s);
    if (m) Object.assign(out, { city: m[1], st: m[2], zip: m[3] ?? "" });
  }
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v));
}
const VERBS = "appoint|elect|name|change|open|add|remove|approve|adopt|issue|grant|borrow|move|amend|register|declare|accept|hire|sell|buy|form|dissolve|authorize|set|pay|ratify|renew|sign|call|drill|split|merge|convert|withdraw|create|increase|raise|rename";
const BREAK = new RegExp(`\\s*(?:;|\\n+|\\.\\s+(?=[A-Z])|,?\\s+(?:and then|and also|and|then|also|plus)\\s+(?=(?:${VERBS})\\b)|,\\s+(?=(?:${VERBS})\\b))\\s*`, "gi");
/** Everything asked for in the box. "and" splits a sentence only where a new decision starts. */
export function readBox(said: string, on: string, known: string[] = []): { items: Decision[]; date: string; also: Kind[] } {
  const text = said.trim();
  if (!text) return { items: [], date: on, also: [] };
  const parts = text.split(BREAK).map((x) => x.trim()).filter(Boolean);
  const each = parts.map((p) => ({ p, best: match(p)[0] }));
  const apart = each.length > 1 && each.every((x) => x.best) && new Set(each.map((x) => x.best!.kind.id + x.p)).size > 1;
  const ranked = match(text);
  const items = apart ? each.map(({ p, best }) => ({ kind: best!.kind.id, fields: fieldsFrom(best!.kind, p, on, known) })) : [{ kind: ranked[0]?.kind.id ?? "custom", fields: fieldsFrom(ranked[0]?.kind ?? kindOf("custom"), text, on, known) }];
  // "Open an account and add X as a signer" is one decision: the signer belongs to the new account.
  const bank = items.findIndex((i) => i.kind === "bank" && !i.fields.signers);
  const who = items.findIndex((i) => i.kind === "banksigners" && i.fields.add && !i.fields.bank && !i.fields.drop);
  if (bank >= 0 && who >= 0) {
    items[bank]!.fields.signers = items[who]!.fields.add!;
    items.splice(who, 1);
  }
  // A date that belongs to a field (a meeting, a pay date) is not the day the resolution takes effect.
  const used = items.some((i) => kindOf(i.kind).asks.some((a) => a.read === "date"));
  return { items, date: (!used && findDate(text, on)?.date) || on, also: apart ? [] : ranked.slice(1, 4).map((r) => r.kind) };
}
