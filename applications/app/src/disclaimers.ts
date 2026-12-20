// The disclosures printed on everything AIsopach generates: reports, exports (PDF, Excel, CSV, graphs), printed
// pages, deal and bid evaluations, bank packs and AI evaluations. One wording, kept here, so every output says the
// same thing. Change the text here; public/terms.html section 6 repeats these paragraphs, so update it to match.

/** Heading for the full notice. */
export const DISCLAIMER_TITLE = "Important notice: information and analysis only";

/** One sentence for page footers, sheet headers and small print. */
export const DISCLAIMER_SHORT =
  "For information and analysis purposes only. Not investment, financial, legal, tax or engineering advice. All results must be independently verified by qualified third parties. AIsopach accepts no responsibility for any valuation, bid or decision based on this material.";

/** The shortest form, for graphs and other tight spaces. */
export const DISCLAIMER_BRIEF =
  "Information and analysis only. Must be verified by qualified third parties. AIsopach accepts no responsibility for any valuation or decision based on it.";

/** The full notice, one paragraph per entry. */
export const DISCLAIMER_PARAS: readonly string[] = [
  "This material was generated with AIsopach software, in part with artificial intelligence, from data and assumptions supplied by the user or by third parties. It is provided for information and analysis purposes only.",
  "It is not a reserves report, a reserves audit, an engineering or geological opinion, a fairness opinion, an appraisal, or investment, financial, legal, tax or accounting advice. It is not certified by a qualified reserves evaluator or auditor, and it is not a recommendation to buy, sell, bid on or finance any property, interest or security.",
  "Every forecast, reserves volume, category, price, cost, tax, royalty, cash flow, present value, valuation, bid range, walk-away price and other result in this material may be incomplete or wrong. Each one must be independently checked and verified by qualified third parties (such as an independent petroleum engineer, reserves evaluator, geologist, landman, accountant or attorney) before anyone relies on it, files it, or shares it with buyers, sellers, lenders, investors or regulators.",
  "AIsopach, its owners, officers, employees and affiliates accept no responsibility or liability for any valuation, for any price paid or bid, for over-bidding or under-bidding on any property, for any acquisition, divestiture, loan, investment or other decision, or for any loss or damage of any kind arising from the use of, or reliance on, this material. Anyone who uses it does so entirely at their own risk.",
  "The material is provided \"as is\", without warranty of any kind, to the fullest extent permitted by law, and is subject to the AIsopach Terms of Use.",
];

/** The full notice as plain text, paragraphs separated by blank lines. */
export const DISCLAIMER_FULL = DISCLAIMER_PARAS.join("\n\n");

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** The full notice as an HTML block, for standalone HTML pages and printouts. */
export function disclaimerHtml(): string {
  return `<section class="aisopach-disclaimer" role="note"><h2>${esc(DISCLAIMER_TITLE)}</h2>${DISCLAIMER_PARAS.map((p) => `<p>${esc(p)}</p>`).join("")}</section>`;
}

/** The full notice as CSV lines, appended under a CSV export after a blank line. */
export function disclaimerCsvLines(): string {
  const cell = (s: string) => `"${s.replace(/"/g, '""')}"`;
  return [cell(DISCLAIMER_TITLE), ...DISCLAIMER_PARAS.map(cell)].join("\n");
}
