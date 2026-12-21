import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
// src/disclaimers.ts
/** Heading for the full notice. */
var DISCLAIMER_TITLE = "Important notice: information and analysis only";
/** One sentence for page footers, sheet headers and small print. */
var DISCLAIMER_SHORT = "For information and analysis purposes only. Not investment, financial, legal, tax or engineering advice. All results must be independently verified by qualified third parties. AIsopach accepts no responsibility for any valuation, bid or decision based on this material.";
/** The full notice, one paragraph per entry. */
var DISCLAIMER_PARAS = [
	"This material was generated with AIsopach software, in part with artificial intelligence, from data and assumptions supplied by the user or by third parties. It is provided for information and analysis purposes only.",
	"It is not a reserves report, a reserves audit, an engineering or geological opinion, a fairness opinion, an appraisal, or investment, financial, legal, tax or accounting advice. It is not certified by a qualified reserves evaluator or auditor, and it is not a recommendation to buy, sell, bid on or finance any property, interest or security.",
	"Every forecast, reserves volume, category, price, cost, tax, royalty, cash flow, present value, valuation, bid range, walk-away price and other result in this material may be incomplete or wrong. Each one must be independently checked and verified by qualified third parties (such as an independent petroleum engineer, reserves evaluator, geologist, landman, accountant or attorney) before anyone relies on it, files it, or shares it with buyers, sellers, lenders, investors or regulators.",
	"AIsopach, its owners, officers, employees and affiliates accept no responsibility or liability for any valuation, for any price paid or bid, for over-bidding or under-bidding on any property, for any acquisition, divestiture, loan, investment or other decision, or for any loss or damage of any kind arising from the use of, or reliance on, this material. Anyone who uses it does so entirely at their own risk.",
	"The material is provided \"as is\", without warranty of any kind, to the fullest extent permitted by law, and is subject to the AIsopach Terms of Use."
];
DISCLAIMER_PARAS.join("\n\n");
var esc$2 = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
/** The full notice as an HTML block, for standalone HTML pages and printouts. */
function disclaimerHtml() {
	return `<section class="aisopach-disclaimer" role="note"><h2>${esc$2(DISCLAIMER_TITLE)}</h2>${DISCLAIMER_PARAS.map((p) => `<p>${esc$2(p)}</p>`).join("")}</section>`;
}
// src/payzone.ts
var SCENARIOS = [
	"Low",
	"Base",
	"High"
];
var RATES = [
	0,
	.08,
	.1,
	.12,
	.15,
	.18,
	.2,
	.25,
	.3,
	.4
];
var MULTS = [
	.7,
	.8,
	.9,
	1,
	1.1,
	1.2,
	1.3
];
var FLAT_HH = [
	2.5,
	3,
	3.5,
	4,
	4.5
];
var FLAT_WTI = [
	50,
	60,
	70,
	80,
	90
];
var mi = (m) => {
	const [y = 0, mo = 1] = m.split("-").map(Number);
	return y * 12 + (mo - 1);
};
var mm = (i) => `${Math.floor(i / 12)}-${String(i % 12 + 1).padStart(2, "0")}`;
var addMonths = (m, n) => mm(mi(m) + n);
var dayNum = (d) => {
	const [y = 0, mo = 1, da = 1] = d.split("-").map(Number);
	return Date.UTC(y, mo - 1, da) / 864e5;
};
/** Monthly volumes: Arps hyperbolic from qi until its instantaneous decline reaches the terminal rate, then exponential. */
function arps(d, n) {
	const out = [];
	const { qi, de, b, dmin } = d;
	if (!(qi > 0)) return new Array(n).fill(0);
	const Dn = b > 0 ? ((1 - de) ** -b - 1) / b : -Math.log(1 - de);
	const term = -Math.log(1 - dmin);
	for (let m = 0; m < n; m++) {
		const t = m / 12;
		const q = b > 0 ? qi / (1 + b * Dn * t) ** (1 / b) : qi * Math.exp(-Dn * t);
		if ((b > 0 ? Dn / (1 + b * Dn * t) : Dn) <= term) break;
		out.push(q);
	}
	let q = out.length ? out[out.length - 1] : qi;
	const k = out.length;
	const dm = term / 12;
	for (let m = k; m < n; m++) {
		q *= Math.exp(-dm);
		out.push(q);
	}
	return out;
}
var r3 = (x) => Math.round(x * 1e3) / 1e3;
var r2 = (x) => Math.round(x * 100) / 100;
/** The strip's flat tail: the last 12 months' average, as the K2 model rounds it. */
function tailOf(strip) {
	const last = strip.slice(-12);
	if (!last.length) return {
		hh: 3.5,
		wti: 65
	};
	return {
		hh: r3(last.reduce((s, p) => s + p.hh, 0) / last.length),
		wti: r2(last.reduce((s, p) => s + p.wti, 0) / last.length)
	};
}
function buildModel(inputs) {
	const n = inputs.horizon ?? 300;
	const months = Array.from({ length: n }, (_, i) => addMonths(inputs.effectiveMonth, i));
	const strip = [...inputs.strip].sort((a, b) => a.month.localeCompare(b.month));
	const tail = inputs.tail ?? tailOf(strip);
	const at = new Map(strip.map((p) => [p.month, p]));
	const hh = [];
	const wti = [];
	for (const m of months) {
		const p = at.get(m) ?? (strip[0] && m < strip[0].month ? strip[0] : void 0);
		hh.push(p ? p.hh : tail.hh);
		wti.push(p ? p.wti : tail.wti);
	}
	const vols = {};
	for (const k of SCENARIOS) {
		const s = inputs.scenarios[k];
		vols[k] = {
			gas: arps(s.gas, n),
			oil: arps(s.oil, n)
		};
	}
	const val = dayNum(inputs.valuationDate);
	const run = (o = {}) => {
		const nb = {
			...inputs.netback,
			...o.netback
		};
		const v = vols[o.scenario ?? "Base"];
		const lag = o.lag ?? inputs.lagMonths;
		const floor = o.floor ?? inputs.floor;
		const dec = inputs.decimal;
		const cash = [];
		const gasCash = [];
		const nglCash = [];
		const oilCash = [];
		const rev8s = [];
		const pv = Object.fromEntries(RATES.map((r) => [r, 0]));
		let alive = true;
		let life = 0;
		let netGas = 0;
		let netOil = 0;
		const nglPerGal = nb.nglPctWti / 42;
		for (let i = 0; i < n; i++) {
			const H = o.hh ?? hh[i] * (o.gm ?? 1);
			const W = o.wti ?? wti[i] * (o.om ?? 1);
			const g = v.gas[i] * (o.vg ?? 1);
			const oil = v.oil[i] * (o.vo ?? 1);
			const ngl = g * nb.nglYield;
			const gasNet = ((H + nb.gasDiff) * nb.btu + nb.gasDed) * (1 - nb.gasTax);
			const nglNet = W * nglPerGal * (1 - nb.nglProc) * (1 - nb.nglTax);
			const oilNet = W * nb.oilPct * (1 - nb.oilDed) * (1 - nb.oilTax);
			const rev8 = g * gasNet + ngl * nglNet + oil * oilNet;
			rev8s.push(rev8);
			if (alive && rev8 < floor) alive = false;
			if (!alive) {
				cash.push(0);
				gasCash.push(0);
				nglCash.push(0);
				oilCash.push(0);
				continue;
			}
			life++;
			netGas += g * dec;
			netOil += oil * dec;
			const rc = o.recover;
			const gOwn = rc?.gasDed ? (H + nb.gasDiff) * nb.btu * (1 - nb.gasTax) : gasNet;
			const nOwn = rc?.nglProc ? W * nglPerGal * (1 - nb.nglTax) : nglNet;
			const oOwn = rc?.oilDed ? W * nb.oilPct * (1 - nb.oilTax) : oilNet;
			const gc = g * gOwn * dec;
			const nc = ngl * nOwn * dec;
			const oc = oil * oOwn * dec;
			gasCash.push(gc);
			nglCash.push(nc);
			oilCash.push(oc);
			const c = gc + nc + oc;
			cash.push(c);
			const t = (dayNum(`${addMonths(months[i], lag)}-01`) + 15 - val) / 365.25;
			for (const r of RATES) pv[r] = (pv[r] ?? 0) + c / (1 + r) ** t;
		}
		return {
			months,
			cash,
			pv,
			lifeMonths: life,
			netGas,
			netOil,
			gasCash,
			nglCash,
			oilCash,
			rev8: rev8s
		};
	};
	return {
		inputs,
		months,
		hh,
		wti,
		vols,
		run,
		pv: (o = {}, rate = .1) => run(o).pv[rate] ?? 0
	};
}
var sum = (a, from = 0, to = a.length) => a.slice(from, to).reduce((s, x) => s + x, 0);
/** Two significant figures, toward the given direction. */
function roundSig(x, dir = "near") {
	if (!(x > 0)) return 0;
	const p = 10 ** (Math.floor(Math.log10(x)) - 1);
	return (dir === "down" ? Math.floor : dir === "up" ? Math.ceil : Math.round)(x / p) * p;
}
/** The default tornado: each input moved between a low and a high case, as on K2 and Reed. */
function defaultSensitivities(inp) {
	const nb = inp.netback;
	const out = [
		{
			name: "Decline curve (Low / High)",
			lo: { scenario: "Low" },
			hi: { scenario: "High" }
		},
		{
			name: "Gas price ±20%",
			lo: { gm: .8 },
			hi: { gm: 1.2 }
		},
		{
			name: "Oil & NGL price ±20%",
			lo: { om: .8 },
			hi: { om: 1.2 }
		},
		{
			name: "Gas volumes ±20%",
			lo: { vg: .8 },
			hi: { vg: 1.2 }
		},
		{
			name: "Oil volumes ±20%",
			lo: { vo: .8 },
			hi: { vo: 1.2 }
		},
		{
			name: `Gas differential ${money2(nb.gasDiff - .35)} / ${money2(nb.gasDiff + .35)}`,
			lo: { netback: { gasDiff: nb.gasDiff - .35 } },
			hi: { netback: { gasDiff: nb.gasDiff + .35 } }
		},
		{
			name: `Gas deductions ${money2(nb.gasDed * 1.25)} / ${money2(nb.gasDed * .75)} per mcf`,
			lo: { netback: { gasDed: nb.gasDed * 1.25 } },
			hi: { netback: { gasDed: nb.gasDed * .75 } }
		},
		{
			name: `Economic limit ${money0(inp.floor * 1.5)} / ${money0(inp.floor * .625)} a month`,
			lo: { floor: inp.floor * 1.5 },
			hi: { floor: inp.floor * .625 }
		},
		{
			name: `Payment lag ${inp.lagMonths + 1} / ${Math.max(0, inp.lagMonths - 1)} months`,
			lo: { lag: inp.lagMonths + 1 },
			hi: { lag: Math.max(0, inp.lagMonths - 1) }
		}
	];
	if (nb.nglYield > 0) out.push({
		name: `NGL yield ${(nb.nglYield * .85).toFixed(2)} / ${(nb.nglYield * 1.15).toFixed(2)} gal/mcf`,
		lo: { netback: { nglYield: nb.nglYield * .85 } },
		hi: { netback: { nglYield: nb.nglYield * 1.15 } }
	}, {
		name: `NGL price ${Math.round((nb.nglPctWti - .05) * 100)}% / ${Math.round((nb.nglPctWti + .05) * 100)}% of WTI`,
		lo: { netback: { nglPctWti: nb.nglPctWti - .05 } },
		hi: { netback: { nglPctWti: nb.nglPctWti + .05 } }
	});
	out.push({
		name: `Oil realisation ${Math.round((nb.oilPct - .04) * 100)}% / ${Math.round((nb.oilPct + .03) * 100)}% of WTI`,
		lo: { netback: { oilPct: nb.oilPct - .04 } },
		hi: { netback: { oilPct: nb.oilPct + .03 } }
	});
	if (inp.costFree) out.push({
		name: "Post-production costs: as billed / recovered",
		lo: {},
		hi: { recover: {
			gasDed: true,
			nglProc: true,
			oilDed: true
		} }
	});
	return out;
}
var money0 = (x) => `$${Math.round(x).toLocaleString("en-US")}`;
var money2 = (x) => `${x < 0 ? "-" : ""}$${Math.abs(x).toFixed(2)}`;
function evaluate(inputs) {
	const m = buildModel(inputs);
	const scenarios = SCENARIOS.map((k) => {
		const r = m.run({ scenario: k });
		const years = Math.ceil(r.cash.length / 12);
		return {
			scenario: k,
			gasQi: inputs.scenarios[k].gas.qi,
			oilQi: inputs.scenarios[k].oil.qi,
			yr1: sum(r.cash, 0, 12),
			yr2: sum(r.cash, 12, 24),
			yr3: sum(r.cash, 24, 36),
			life: sum(r.cash),
			lifeMonths: r.lifeMonths,
			netGas: r.netGas,
			netOil: r.netOil,
			pv: r.pv,
			annual: Array.from({ length: years }, (_, y) => sum(r.cash, y * 12, y * 12 + 12))
		};
	});
	const base = m.run();
	const base10 = base.pv[.1];
	const priceGrid = {};
	for (const rate of [.1, .15]) priceGrid[rate] = MULTS.map((om) => MULTS.map((gm) => m.run({
		om,
		gm
	}).pv[rate]));
	const volGrid = MULTS.map((v) => MULTS.map((p) => m.pv({
		vg: v,
		vo: v,
		gm: p,
		om: p
	})));
	const flatGrid = FLAT_WTI.map((w) => FLAT_HH.map((h) => m.pv({
		hh: h,
		wti: w
	})));
	const scenPrice = {};
	for (const k of SCENARIOS) {
		const runs = MULTS.map((p) => m.run({
			scenario: k,
			gm: p,
			om: p
		}).pv);
		scenPrice[k] = Object.fromEntries([
			.1,
			.15,
			.2
		].map((rate) => [rate, runs.map((pv) => pv[rate])]));
	}
	const pc = (name, o) => {
		const r = m.run(o);
		return {
			name,
			pv10: r.pv[.1],
			pv15: r.pv[.15],
			pv20: r.pv[.2],
			life: r.lifeMonths
		};
	};
	const priceCases = [
		pc("Strip", {}),
		pc("Strip, gas -20%", { gm: .8 }),
		pc("Strip, oil & NGL -20%", { om: .8 }),
		pc("Flat $3.00 / $60", {
			hh: 3,
			wti: 60
		}),
		pc("Flat $4.00 / $75", {
			hh: 4,
			wti: 75
		}),
		pc(`Strip, economic limit ${money0(inputs.floor * 1.5)}/mo`, { floor: inputs.floor * 1.5 }),
		pc(`Strip, economic limit ${money0(inputs.floor * .625)}/mo`, { floor: inputs.floor * .625 })
	];
	const tornado = (inputs.sensitivities?.length ? inputs.sensitivities : defaultSensitivities(inputs)).map((s) => {
		const lo = m.pv({ ...s.lo });
		const hi = m.pv({ ...s.hi });
		return {
			name: s.name,
			lo,
			hi,
			swing: Math.abs(hi - lo)
		};
	}).sort((a, b) => b.swing - a.swing);
	const upside = [];
	if (inputs.costFree) for (const k of SCENARIOS) for (const [name, recover] of [
		["As billed", void 0],
		["Gas deductions recovered", { gasDed: true }],
		["Cost-free override (all post-production costs)", {
			gasDed: true,
			nglProc: true,
			oilDed: true
		}]
	]) {
		const r = m.run({
			scenario: k,
			recover
		});
		upside.push({
			scenario: k,
			name,
			yr1: sum(r.cash, 0, 12),
			life: sum(r.cash),
			lifeMonths: r.lifeMonths,
			pv10: r.pv[.1],
			pv15: r.pv[.15],
			pv20: r.pv[.2]
		});
	}
	const mixYr1 = {
		gas: sum(base.gasCash, 0, 12),
		ngl: sum(base.nglCash, 0, 12),
		oil: sum(base.oilCash, 0, 12)
	};
	const trailingAnnual = inputs.trailingAnnual ?? trailingOf(inputs.checks);
	const b = scenarios[1].pv;
	return {
		inputs,
		scenarios,
		base10,
		priceGrid,
		volGrid,
		flatGrid,
		scenPrice,
		priceCases,
		tornado,
		upside,
		mixYr1,
		trailingAnnual,
		bid: inputs.bid ? {
			...inputs.bid,
			computed: false
		} : {
			low: roundSig(b[.25], "down"),
			high: roundSig(b[.15], "down"),
			walkAway: roundSig(b[.1], "near"),
			computed: true
		},
		forecast: m.months.map((month, i) => ({
			month,
			gas: Object.fromEntries(SCENARIOS.map((k) => [k, m.vols[k].gas[i]])),
			oil: Object.fromEntries(SCENARIOS.map((k) => [k, m.vols[k].oil[i]]))
		}))
	};
}
/** Recent checks, annualised: the average of the last (up to) six times twelve. */
function trailingOf(checks) {
	if (!checks?.length) return null;
	const last = [...checks].sort((a, b) => a.date.localeCompare(b.date)).slice(-6);
	return last.reduce((s, c) => s + c.net, 0) / last.length * 12;
}
var num = (x) => typeof x === "number" && Number.isFinite(x);
/** What is wrong with a set of inputs, in plain words; empty when it can run. */
function problems(inp) {
	const out = [];
	if (!inp || typeof inp !== "object") return ["No inputs."];
	if (!inp.title) out.push("Give the lot a title.");
	if (!/^\d{4}-\d{2}-\d{2}$/.test(inp.valuationDate ?? "")) out.push("Valuation date must be YYYY-MM-DD.");
	if (!/^\d{4}-\d{2}$/.test(inp.effectiveMonth ?? "")) out.push("Effective month must be YYYY-MM.");
	if (!num(inp.decimal) || !(inp.decimal > 0) || inp.decimal > 1) out.push("The owner decimal must be between 0 and 1.");
	if (!num(inp.lagMonths) || inp.lagMonths < 0 || inp.lagMonths > 12) out.push("Payment lag must be 0 to 12 months.");
	if (!num(inp.floor) || inp.floor < 0) out.push("The economic limit must be a dollar amount a month (0 for none).");
	const nb = inp.netback;
	if (!nb) out.push("Net-back is missing.");
	else for (const k of [
		"btu",
		"gasDiff",
		"gasDed",
		"gasTax",
		"nglYield",
		"nglPctWti",
		"nglProc",
		"nglTax",
		"oilPct",
		"oilDed",
		"oilTax"
	]) if (!num(nb[k])) out.push(`Net-back ${k} is not a number.`);
	if (!inp.strip?.length && !inp.tail) out.push("Add a price deck: a strip, or flat prices.");
	for (const p of inp.strip ?? []) if (!/^\d{4}-\d{2}$/.test(p.month) || !num(p.hh) || !num(p.wti)) {
		out.push("Every strip month needs YYYY-MM, hh and wti.");
		break;
	}
	for (const k of SCENARIOS) {
		const s = inp.scenarios?.[k];
		if (!s) {
			out.push(`The ${k} case is missing.`);
			continue;
		}
		for (const st of ["gas", "oil"]) {
			const d = s[st];
			if (!d || !num(d.qi) || !num(d.de) || !num(d.b) || !num(d.dmin)) out.push(`${k} ${st} needs qi, de, b and dmin.`);
			else if (d.qi < 0 || d.de < 0 || d.de >= 1 || d.dmin < 0 || d.dmin >= 1 || d.b < 0 || d.b > 2.5) out.push(`${k} ${st}: qi ≥ 0, declines between 0 and 1, b between 0 and 2.5.`);
		}
	}
	return out;
}
/** The K2 wellbore override, Howard County, TX: the reference evaluation PayZone was built from. */
var K2_EXAMPLE = {
	version: 1,
	title: "Lot 169085 — K2 25B 1HF & K2 25D 2HD wellbore override, Howard County TX",
	interestType: "Wellbore-only override (NRI)",
	county: "Howard",
	state: "TX",
	operator: "Ovintiv",
	valuationDate: "2026-12-17",
	effectiveMonth: "2026-12",
	lagMonths: 2,
	horizon: 300,
	decimal: .00038026969240000005,
	netback: {
		btu: 1.229,
		gasDiff: -1.04,
		gasDed: -1.25,
		gasTax: .06,
		nglYield: 6.36,
		nglPctWti: .292,
		nglProc: .162,
		nglTax: .066,
		oilPct: 1.017,
		oilDed: .014,
		oilTax: .047
	},
	strip: [
		[
			"2027-01",
			3.897,
			78.34
		],
		[
			"2027-02",
			3.311,
			77.94
		],
		[
			"2027-03",
			2.413,
			77.41
		],
		[
			"2027-04",
			2.373,
			76.69
		],
		[
			"2027-05",
			2.426,
			75.88
		],
		[
			"2027-06",
			2.599,
			75.03
		],
		[
			"2027-07",
			2.849,
			74.16
		],
		[
			"2027-08",
			2.939,
			73.3
		],
		[
			"2027-09",
			2.931,
			72.45
		],
		[
			"2027-10",
			3.009,
			71.63
		],
		[
			"2027-11",
			3.291,
			70.9
		],
		[
			"2027-12",
			3.958,
			70.24
		],
		[
			"2028-01",
			4.511,
			69.65
		],
		[
			"2028-02",
			4.022,
			69.14
		],
		[
			"2028-03",
			3.244,
			68.72
		],
		[
			"2028-04",
			3.032,
			68.36
		],
		[
			"2028-05",
			3.067,
			68.07
		],
		[
			"2028-06",
			3.234,
			67.82
		],
		[
			"2028-07",
			3.439,
			67.58
		],
		[
			"2028-08",
			3.49,
			67.36
		],
		[
			"2028-09",
			3.465,
			67.17
		],
		[
			"2028-10",
			3.51,
			67
		],
		[
			"2028-11",
			3.693,
			66.87
		],
		[
			"2028-12",
			4.239,
			66.74
		],
		[
			"2029-01",
			4.732,
			66.58
		],
		[
			"2029-02",
			4.227,
			66.42
		],
		[
			"2029-03",
			3.29,
			66.29
		],
		[
			"2029-04",
			3.045,
			66.16
		],
		[
			"2029-05",
			3.055,
			66.06
		],
		[
			"2029-06",
			3.179,
			65.96
		],
		[
			"2029-07",
			3.366,
			65.82
		],
		[
			"2029-08",
			3.408,
			65.67
		],
		[
			"2029-09",
			3.394,
			65.54
		],
		[
			"2029-10",
			3.468,
			65.43
		],
		[
			"2029-11",
			3.616,
			65.33
		],
		[
			"2029-12",
			4.142,
			65.23
		],
		[
			"2030-01",
			4.617,
			65.08
		],
		[
			"2030-02",
			4.202,
			64.92
		],
		[
			"2030-03",
			3.407,
			64.77
		],
		[
			"2030-04",
			3.117,
			64.64
		],
		[
			"2030-05",
			3.08,
			64.52
		],
		[
			"2030-06",
			3.2,
			64.41
		],
		[
			"2030-07",
			3.44,
			64.26
		],
		[
			"2030-08",
			3.478,
			64.11
		],
		[
			"2030-09",
			3.456,
			64.01
		],
		[
			"2030-10",
			3.531,
			63.93
		],
		[
			"2030-11",
			3.658,
			63.8
		],
		[
			"2030-12",
			4.199,
			63.63
		],
		[
			"2031-01",
			4.646,
			63.42
		],
		[
			"2031-02",
			4.253,
			63.24
		],
		[
			"2031-03",
			3.437,
			63.14
		],
		[
			"2031-04",
			3.105,
			63.05
		],
		[
			"2031-05",
			3.066,
			62.83
		],
		[
			"2031-06",
			3.181,
			62.71
		],
		[
			"2031-07",
			3.39,
			62.54
		],
		[
			"2031-08",
			3.457,
			62.37
		],
		[
			"2031-09",
			3.44,
			62.23
		],
		[
			"2031-10",
			3.518,
			62.09
		],
		[
			"2031-11",
			3.728,
			61.98
		],
		[
			"2031-12",
			4.333,
			61.81
		]
	].map(([month, hh, wti]) => ({
		month,
		hh,
		wti
	})),
	stripSource: "CME Group final settlements, trade date 2026-12-16",
	floor: 4e4,
	scenarios: {
		Low: {
			gas: {
				qi: 36e3,
				de: .26,
				b: .8,
				dmin: .1
			},
			oil: {
				qi: 4600,
				de: .38,
				b: .8,
				dmin: .1
			},
			why: "Steeper flush decline continues"
		},
		Base: {
			gas: {
				qi: 38e3,
				de: .2,
				b: 1,
				dmin: .08
			},
			oil: {
				qi: 4800,
				de: .32,
				b: 1,
				dmin: .08
			},
			why: "Recent year-over-year decline, flattening"
		},
		High: {
			gas: {
				qi: 4e4,
				de: .16,
				b: 1.2,
				dmin: .06
			},
			oil: {
				qi: 5e3,
				de: .27,
				b: 1.2,
				dmin: .06
			},
			why: "Wells flatten like older Spraberry offsets"
		}
	},
	history: [
		[
			"2024-11",
			26877,
			47624,
			175474
		],
		[
			"2024-12",
			26144,
			0,
			170678
		],
		[
			"2025-01",
			21551,
			60568,
			124091
		],
		[
			"2025-02",
			16888,
			57789,
			97433
		],
		[
			"2025-03",
			16767,
			67500,
			97021
		],
		[
			"2025-04",
			14357,
			59597,
			83107
		],
		[
			"2025-05",
			13330,
			60342,
			77106
		],
		[
			"2025-06",
			11426,
			54501,
			66240
		],
		[
			"2025-07",
			10438,
			50621,
			59784
		],
		[
			"2025-08",
			10114,
			48922,
			58708
		],
		[
			"2025-09",
			9278,
			47530,
			53807
		],
		[
			"2025-10",
			9039,
			49094,
			52359
		],
		[
			"2025-11",
			8057,
			46384,
			46660
		],
		[
			"2025-12",
			8272,
			50338,
			47742
		],
		[
			"2026-01",
			7743,
			49344,
			44676
		],
		[
			"2026-02",
			6576,
			40990,
			37901
		],
		[
			"2026-03",
			6924,
			42001,
			39892
		],
		[
			"2026-04",
			6532,
			42210,
			37777
		],
		[
			"2026-05",
			6449,
			43541,
			37252
		],
		[
			"2026-06",
			5922,
			41886,
			34214
		],
		[
			"2026-07",
			5896,
			42066,
			33883
		],
		[
			"2026-08",
			5703,
			41863,
			32887
		],
		[
			"2026-09",
			4963,
			37620,
			28674
		]
	].map(([month, oil, gas, water]) => ({
		month,
		oil,
		gas,
		water
	})),
	checks: [
		{
			date: "2026-08-20",
			month: "2026-06",
			gross: 274.54,
			net: 234.28
		},
		{
			date: "2026-09-20",
			month: "2026-07",
			gross: 267.57,
			net: 228.79
		},
		{
			date: "2026-10-20",
			month: "2026-08",
			gross: 261.56,
			net: 223.3
		},
		{
			date: "2026-11-20",
			month: "2026-09",
			gross: 264.92,
			net: 227.44
		}
	],
	trailingAnnual: 2742,
	wells: [{
		name: "K2 25B 1HF",
		api: "42-227-42457",
		decimal: .0005352052,
		firstProd: "2024-11",
		status: "Producing"
	}, {
		name: "K2 25D 2HD",
		api: "42-227-42458",
		decimal: .0002450638,
		firstProd: "2024-11",
		status: "Producing"
	}],
	bid: {
		low: 4500,
		high: 5900,
		walkAway: 7e3,
		why: "Between Base PV25 and PV15; walk away at Base PV10."
	},
	costFree: true,
	narrative: {
		bottomLine: "A very small wellbore-only override in two two-year-old Ovintiv Spraberry horizontals still on steep flush decline. The owner is paid about $225 to $235 a month today, falling to about $160 a month a year out. Transaction friction is a material share of value at this size.",
		whatIsSold: [
			"A wellbore-only net revenue interest carved from an override: 0.0005352052 in K2 25B 1HF and 0.0002450638 in K2 25D 2HD, matching the Ovintiv division order and every check stub.",
			"Assignment effective 2026-12-01, wellbore and wellbore only: no future sidetracks or wells, and the interest reverts if a wellbore is plugged.",
			"First buyer check should be the February 2027 payment for December 2026 production."
		],
		risks: ["Steep early decline: the decline case is the largest swing in value.", "Ovintiv deducts post-production costs from an override reserved as cost-free."],
		upside: ["Enforcing the cost-free reservation would add the recovered deductions to the owner's share (priced in the upside table, not in the bid)."],
		diligence: ["Confirm the cost-free language in the 2018 reservation and whether Ovintiv will honour it.", "Ask for October and November 2026 production."],
		method: ["Net-back calibrated to the Ovintiv statements for June to September 2026 production against EIA monthly benchmarks.", "No LOE in the data room: the economic limit of $40,000 a month of 8/8ths net revenue is a proxy for two Spraberry horizontals."],
		sources: [
			"Data room: division order, check stubs, Enverus production (RRC filings), assignment.",
			"CME Group final settlements, 2026-12-16.",
			"Texas RRC lease 08-62971."
		]
	}
};
// src/payzoneoutputs.ts
function evalFile(inputs) {
	return JSON.stringify({
		kind: "aisopach-payzone",
		version: 1,
		notice: DISCLAIMER_SHORT,
		inputs
	}, null, 2);
}
var usd = (x) => `${x < 0 ? "-" : ""}$${Math.round(Math.abs(x)).toLocaleString("en-US")}`;
var pct = (x) => `${Math.round(x * 100)}%`;
var num0 = (x) => Math.round(x).toLocaleString("en-US");
var mult = (m) => m === 1 ? "Strip" : `${m > 1 ? "+" : ""}${Math.round((m - 1) * 100)}%`;
var esc$1 = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
/** The first-sentence summary the dashboard and the memo open with. */
function lede(ev) {
	const b = ev.scenarios[1];
	const top = ev.tornado[0];
	const inp = ev.inputs;
	return `Base case present value at 10% is ${usd(b.pv[.1])}, first-year owner cash ${usd(b.yr1)}` + (top ? `; ${top.name.toLowerCase()} is the largest uncertainty, a ${usd(top.swing)} swing in PV10.` : ".") + ` ${inp.stripSource ? `Prices: ${inp.stripSource}. ` : ""}Production effective ${inp.effectiveMonth}, checks paid ${inp.lagMonths} months after production, owner decimal ${inp.decimal.toPrecision(5)}, wells stop when 8/8ths net revenue falls under ${usd(inp.floor)} a month.`;
}
function table(head, rows, firstLeft = true) {
	return `<table><thead><tr>${head.map((h, i) => `<th${i === 0 && firstLeft ? " class=\"l\"" : ""}>${esc$1(h)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c, i) => `<td${i === 0 && firstLeft ? " class=\"l\"" : ""}>${esc$1(String(c))}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
}
var bullets = (xs) => xs?.length ? `<ul>${xs.map((x) => `<li>${esc$1(x)}</li>`).join("")}</ul>` : "";
/** The evaluation memo, as a standalone page: the K2/Reed layout, every table, and the disclosures top and bottom. */
function memoHtml(ev, made) {
	const inp = ev.inputs;
	const n = inp.narrative ?? {};
	const pvRates = [
		.08,
		.1,
		.12,
		.15,
		.18,
		.2,
		.25,
		.3
	];
	const bottom = table(["", ...SCENARIOS], [
		["Owner cash, first 12 months", ...ev.scenarios.map((s) => usd(s.yr1))],
		["Undiscounted life cash", ...ev.scenarios.map((s) => usd(s.life))],
		["Economic life", ...ev.scenarios.map((s) => `${s.lifeMonths} mo`)],
		...pvRates.map((r) => [`PV${Math.round(r * 100)}`, ...ev.scenarios.map((s) => usd(s.pv[r]))])
	]);
	const sc = table([
		"Scenario",
		"Gas qi (mcf/mo)",
		"Yr-1 decline / b / terminal",
		"Oil qi (bbl/mo)",
		"Yr-1 decline / b / terminal",
		"Why"
	], SCENARIOS.map((k) => {
		const s = inp.scenarios[k];
		return [
			k,
			num0(s.gas.qi),
			`${pct(s.gas.de)} / ${s.gas.b} / ${pct(s.gas.dmin)}`,
			num0(s.oil.qi),
			`${pct(s.oil.de)} / ${s.oil.b} / ${pct(s.oil.dmin)}`,
			s.why ?? ""
		];
	}));
	const nb = inp.netback;
	const netback = table(["Item", "Model"], [
		["Gas differential to Henry Hub", `${nb.gasDiff.toFixed(2)} $/MMBtu`],
		["BTU factor", `${nb.btu}`],
		["Gas deductions", `${nb.gasDed.toFixed(2)} $/mcf`],
		["Gas production tax", pct(nb.gasTax)],
		["NGL yield", `${nb.nglYield} gal/mcf`],
		["NGL price", `${pct(nb.nglPctWti)} of WTI`],
		["NGL processing / tax", `${pct(nb.nglProc)} / ${pct(nb.nglTax)}`],
		["Oil realised", `${pct(nb.oilPct)} of WTI`],
		["Oil transport / tax", `${pct(nb.oilDed)} / ${pct(nb.oilTax)}`]
	]);
	const cases = table([
		"Case",
		"PV10",
		"PV15",
		"PV20",
		"Life (mo)"
	], ev.priceCases.map((c) => [
		c.name,
		usd(c.pv10),
		usd(c.pv15),
		usd(c.pv20),
		c.life
	]));
	const grid = (title, rowLab, rows, cols, g) => `<h3>${esc$1(title)}</h3>${table([`${rowLab}`, ...cols], g.map((r, i) => [rows[i] ?? "", ...r.map(usd)]))}`;
	const tornado = table([
		"Input",
		"PV10 low case",
		"PV10 high case",
		"Swing"
	], ev.tornado.map((t) => [
		t.name,
		usd(t.lo),
		usd(t.hi),
		usd(t.swing)
	]));
	const checks = inp.checks?.length ? table([
		"Check date",
		"Production month",
		"Gross",
		"Net to this lot",
		"Check face"
	], inp.checks.map((c) => [
		c.date,
		c.month ?? "",
		c.gross != null ? usd(c.gross) : "",
		usd(c.net),
		c.face != null ? usd(c.face) : ""
	])) : "";
	const upside = ev.upside.length ? `<h2>Upside not in the bid</h2>${table([
		"Scenario",
		"Case",
		"Yr-1 cash",
		"Life cash",
		"PV10",
		"PV15",
		"PV20"
	], ev.upside.map((u) => [
		u.scenario,
		u.name,
		usd(u.yr1),
		usd(u.life),
		usd(u.pv10),
		usd(u.pv15),
		usd(u.pv20)
	]))}` : "";
	return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${esc$1(inp.title)} — PayZone evaluation</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
body{font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:#14181d;max-width:960px;margin:32px auto;padding:0 20px}
h1{font-size:24px;margin:0 0 4px}h2{font-size:17px;margin:28px 0 8px;border-bottom:2px solid #f2b233;padding-bottom:4px}h3{font-size:14px;margin:18px 0 6px}
.brand{color:#a06d00;font-weight:600;letter-spacing:.04em;text-transform:uppercase;font-size:12px}
.lede{color:#333;margin:8px 0 16px}
table{border-collapse:collapse;width:100%;font-size:12.5px;font-variant-numeric:tabular-nums;margin:6px 0 10px}
th,td{padding:5px 8px;border-bottom:1px solid #e2e5e9;text-align:right;white-space:nowrap}th{color:#59636e;font-weight:600}
.l{text-align:left;white-space:normal}
.bid{border:2px solid #f2b233;border-radius:8px;padding:10px 14px;margin:12px 0;background:#fffaf0}
.aisopach-disclaimer{border:1px solid #c9a227;background:#fffbea;border-radius:8px;padding:10px 14px;font-size:12px;color:#3d3416;margin:16px 0}
.aisopach-disclaimer h2{border:0;font-size:13px;margin:0 0 6px;padding:0}.aisopach-disclaimer p{margin:0 0 6px}
@media print{body{margin:0}h2{break-after:avoid}table{break-inside:avoid}}
</style></head><body>
<div class="brand">AIsopach PayZone · AI asset evaluation</div>
<h1>${esc$1(inp.title)}</h1>
<p class="lede">${esc$1(lede(ev))}</p>
${disclaimerHtml()}
<h2>1. Bottom line</h2>
${n.bottomLine ? `<p>${esc$1(n.bottomLine)}</p>` : ""}
${bottom}
<div class="bid"><b>Indicated bid range: ${usd(ev.bid.low)} to ${usd(ev.bid.high)}</b>, walk away above ${usd(ev.bid.walkAway)}.
${ev.bid.why ? esc$1(ev.bid.why) : ev.bid.computed ? "Base PV25 to PV15; walk away at Base PV10." : ""}
${ev.trailingAnnual ? `At the midpoint this is ${((ev.bid.low + ev.bid.high) / 2 / ev.scenarios[1].yr1).toFixed(1)}x Base first-year cash and ${((ev.bid.low + ev.bid.high) / 2 / ev.trailingAnnual).toFixed(1)}x the annualised recent checks (${usd(ev.trailingAnnual)}).` : ""}
This range is an arithmetic output of the model for analysis only. It is not a recommendation to bid and must be checked by qualified third parties.</div>
<h2>2. What is being sold</h2>
<p>${esc$1([
		inp.interestType,
		inp.operator && `operated by ${inp.operator}`,
		[inp.county, inp.state].filter(Boolean).join(", ")
	].filter(Boolean).join(" · "))}</p>
${bullets(n.whatIsSold)}
${inp.wells?.length ? table([
		"Well",
		"API",
		"Decimal",
		"First production",
		"Status"
	], inp.wells.map((w) => [
		w.name,
		w.api ?? "",
		w.decimal != null ? w.decimal.toPrecision(6) : "",
		w.firstProd ?? "",
		w.status ?? ""
	])) : ""}
${checks}
<h2>3. Production history and forecast</h2>
${bullets(n.history)}
${sc}
<h2>4. Pricing and net-back</h2>
${bullets(n.pricing)}
${netback}
${cases}
<h2>5. Sensitivities</h2>
${grid("PV10: gas price × oil/NGL price (multipliers on the strip)", "Oil/NGL \\ Gas", MULTS.map(mult), MULTS.map(mult), ev.priceGrid[.1])}
${grid("PV15: gas price × oil/NGL price", "Oil/NGL \\ Gas", MULTS.map(mult), MULTS.map(mult), ev.priceGrid[.15])}
${grid("PV10: flat price deck", "WTI \\ Henry Hub", FLAT_WTI.map((w) => `$${w}`), FLAT_HH.map((h) => `$${h.toFixed(2)}`), ev.flatGrid)}
${grid("PV10: starting volumes × all-commodity price", "Volume \\ Price", MULTS.map(mult), MULTS.map(mult), ev.volGrid)}
<h3>Tornado on Base PV10 (${usd(ev.base10)})</h3>
${tornado}
<h2>6. Risks and diligence before bidding</h2>
${bullets(n.risks)}
${n.diligence?.length ? `<h3>Ask the seller</h3>${bullets(n.diligence)}` : ""}
${n.upside?.length || ev.upside.length ? `<h2>7. Upside</h2>${bullets(n.upside)}` : ""}
${upside}
<h2>Method and sources</h2>
${bullets(n.method)}
<p>PV is the present value of monthly owner checks, discounted mid-month from ${esc$1(inp.valuationDate)}, paid ${inp.lagMonths} months after production. Declines are Arps hyperbolic to a terminal exponential. Prices follow the strip, then are held flat.</p>
${bullets(n.sources)}
<p style="color:#59636e;font-size:12px">Made with AIsopach PayZone on ${esc$1(made)}.</p>
${disclaimerHtml()}
</body></html>`;
}
function workbookSheets(ev) {
	const inp = ev.inputs;
	const m = buildModel(inp);
	const base = m.run();
	const sheets = [];
	sheets.push({
		name: "Summary",
		preamble: [
			inp.title,
			`Valuation date ${inp.valuationDate}; production effective ${inp.effectiveMonth}; owner decimal ${inp.decimal}.`,
			DISCLAIMER_SHORT
		],
		header: [
			"Scenario",
			"Gas qi (mcf/mo)",
			"Oil qi (bbl/mo)",
			"Yr 1 cash",
			"Yr 2",
			"Yr 3",
			"Life cash",
			"Econ. life (mo)",
			"Net gas (mcf)",
			"Net oil (bbl)",
			...RATES.map((r) => `PV${Math.round(r * 100)}`)
		],
		rows: ev.scenarios.map((s) => [
			s.scenario,
			s.gasQi,
			s.oilQi,
			s.yr1,
			s.yr2,
			s.yr3,
			s.life,
			s.lifeMonths,
			s.netGas,
			s.netOil,
			...RATES.map((r) => s.pv[r] ?? 0)
		]),
		widths: [
			12,
			14,
			14,
			12,
			12,
			12,
			12,
			14,
			14,
			14
		]
	});
	const nb = inp.netback;
	sheets.push({
		name: "Inputs",
		header: ["Input", "Value"],
		rows: [
			["Valuation date", inp.valuationDate],
			["Effective month", inp.effectiveMonth],
			["Payment lag (months)", inp.lagMonths],
			["Owner decimal", inp.decimal],
			["Economic limit, 8/8ths net revenue $/month", inp.floor],
			["BTU factor", nb.btu],
			["Gas differential to HH $/MMBtu", nb.gasDiff],
			["Gas deductions $/mcf", nb.gasDed],
			["Gas tax", nb.gasTax],
			["NGL yield gal/mcf", nb.nglYield],
			["NGL price, fraction of WTI", nb.nglPctWti],
			["NGL processing", nb.nglProc],
			["NGL tax", nb.nglTax],
			["Oil realised, fraction of WTI", nb.oilPct],
			["Oil transport", nb.oilDed],
			["Oil tax", nb.oilTax],
			...SCENARIOS.flatMap((k) => {
				const s = inp.scenarios[k];
				return [[`${k} gas qi / de / b / dmin`, `${s.gas.qi} / ${s.gas.de} / ${s.gas.b} / ${s.gas.dmin}`], [`${k} oil qi / de / b / dmin`, `${s.oil.qi} / ${s.oil.de} / ${s.oil.b} / ${s.oil.dmin}`]];
			})
		],
		widths: [44, 28]
	});
	sheets.push({
		name: "CashFlow (Base)",
		header: [
			"Production month",
			"HH",
			"WTI",
			"Gas 8/8 (mcf)",
			"Oil 8/8 (bbl)",
			"8/8 net revenue",
			"Owner gas $",
			"Owner NGL $",
			"Owner oil $",
			"Owner cash $"
		],
		rows: base.months.map((month, i) => [month, ...[
			m.hh[i],
			m.wti[i],
			m.vols.Base.gas[i],
			m.vols.Base.oil[i],
			base.rev8[i],
			base.gasCash[i],
			base.nglCash[i],
			base.oilCash[i],
			base.cash[i]
		].map((x) => x ?? 0)]).filter((_, i) => i < base.lifeMonths + 1),
		sumCols: [
			6,
			7,
			8,
			9
		]
	});
	const grid = (name, corner, rows, cols, g) => ({
		name,
		header: [corner, ...cols],
		rows: g.map((r, i) => [rows[i] ?? "", ...r])
	});
	sheets.push(grid("PV10 gas x oil", "Oil/NGL \\ Gas", MULTS.map(mult), MULTS.map(mult), ev.priceGrid[.1]));
	sheets.push(grid("PV15 gas x oil", "Oil/NGL \\ Gas", MULTS.map(mult), MULTS.map(mult), ev.priceGrid[.15]));
	sheets.push(grid("PV10 flat deck", "WTI \\ HH", FLAT_WTI.map((w) => `$${w}`), FLAT_HH.map((h) => `$${h}`), ev.flatGrid));
	sheets.push(grid("PV10 volume x price", "Volume \\ Price", MULTS.map(mult), MULTS.map(mult), ev.volGrid));
	sheets.push({
		name: "Tornado",
		header: [
			"Input",
			"PV10 low",
			"PV10 high",
			"Swing"
		],
		rows: ev.tornado.map((t) => [
			t.name,
			t.lo,
			t.hi,
			t.swing
		]),
		widths: [
			48,
			14,
			14,
			14
		]
	});
	sheets.push({
		name: "Price cases",
		header: [
			"Case",
			"PV10",
			"PV15",
			"PV20",
			"Life (mo)"
		],
		rows: ev.priceCases.map((c) => [
			c.name,
			c.pv10,
			c.pv15,
			c.pv20,
			c.life
		]),
		widths: [40]
	});
	if (inp.strip.length) sheets.push({
		name: "Strip",
		preamble: inp.stripSource ? [inp.stripSource] : void 0,
		header: [
			"Month",
			"Henry Hub",
			"WTI"
		],
		rows: inp.strip.map((p) => [
			p.month,
			p.hh,
			p.wti
		])
	});
	if (inp.history?.length) sheets.push({
		name: "History",
		header: [
			"Month",
			"Oil (bbl)",
			"Gas (mcf)",
			"Water (bbl)"
		],
		rows: inp.history.map((h) => [
			h.month,
			h.oil,
			h.gas,
			h.water ?? null
		])
	});
	if (inp.checks?.length) sheets.push({
		name: "Checks",
		header: [
			"Check date",
			"Production month",
			"Gross",
			"Net to this lot",
			"Check face"
		],
		rows: inp.checks.map((c) => [
			c.date,
			c.month ?? "",
			c.gross ?? null,
			c.net,
			c.face ?? null
		])
	});
	return sheets;
}
var fileStem = (title) => title.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "_").slice(0, 60) || "PayZone";
// src/payzone.ts?raw
var payzone_default = "// PayZone: drop a data room, get a bid evaluation. This is the valuation itself: pure arithmetic over the inputs the\n// evaluator (or Claude, reading the data room) settles, so the same numbers come out in the app, in the downloads and\n// from the MCP server on someone's own computer. It follows the K2 (Lot 169085) and Reed (Lot 157129) evaluations of\n// December 2026 step for step: three decline cases (Arps hyperbolic to a terminal exponential), a net-back calibrated\n// to the owner's check stubs, the strip with a flat tail, a unit-level economic limit, monthly checks paid after a lag\n// and discounted mid-month from the valuation date, then the PV ladder, the sensitivity grids and the tornado.\n// No DOM, no React: mcp/payzone-mcp.ts bundles this file as it is.\n\nexport type ScenarioName = \"Low\" | \"Base\" | \"High\";\nexport const SCENARIOS: ScenarioName[] = [\"Low\", \"Base\", \"High\"];\n\n/** One stream's decline: qi per month at the effective date, first-year effective decline, b, terminal decline. */\nexport interface Decline {\n  qi: number;\n  de: number;\n  b: number;\n  dmin: number;\n}\n\nexport interface Scenario {\n  gas: Decline;\n  oil: Decline;\n  /** Why this case: a line the memo and the dashboard show. */\n  why?: string;\n}\n\n/** Owner net-back, calibrated to the statements. Gas is priced off Henry Hub, oil and NGL off WTI. */\nexport interface Netback {\n  /** MMBtu per mcf (1 when the statements price gas per mcf). */\n  btu: number;\n  /** Gas differential to Henry Hub, $/MMBtu (negative = below HH). */\n  gasDiff: number;\n  /** Gathering, processing, treating, transport and fuel, $/mcf (negative). */\n  gasDed: number;\n  /** Gas production tax, fraction of value after deductions. */\n  gasTax: number;\n  /** NGL gallons per mcf of wellhead gas (0 when none is paid). */\n  nglYield: number;\n  /** NGL price as a fraction of WTI per barrel (0.30 = 30% of WTI). */\n  nglPctWti: number;\n  /** NGL processing, fraction of NGL value. */\n  nglProc: number;\n  nglTax: number;\n  /** Oil realised as a fraction of WTI. */\n  oilPct: number;\n  /** Oil transport, fraction of oil value. */\n  oilDed: number;\n  oilTax: number;\n}\n\nexport interface StripPoint {\n  month: string;\n  hh: number;\n  wti: number;\n}\n\nexport interface MonthVolumes {\n  month: string;\n  oil: number;\n  gas: number;\n  water?: number;\n}\n\nexport interface Check {\n  /** Check date, YYYY-MM-DD. */\n  date: string;\n  /** Production month it pays, YYYY-MM. */\n  month?: string;\n  gross?: number;\n  /** Net paid to this lot's interest (the lot's own lines only, not the check face). */\n  net: number;\n  /** The face of the whole check, when other properties were on it. */\n  face?: number;\n}\n\nexport interface WellRow {\n  name: string;\n  api?: string;\n  decimal?: number;\n  firstProd?: string;\n  status?: string;\n  note?: string;\n}\n\n/** What the evaluator says about the lot, in words: the memo's sections. */\nexport interface Narrative {\n  /** One paragraph: what this is and the one thing that decides its value. */\n  bottomLine?: string;\n  whatIsSold?: string[];\n  history?: string[];\n  pricing?: string[];\n  risks?: string[];\n  upside?: string[];\n  diligence?: string[];\n  method?: string[];\n  sources?: string[];\n}\n\nexport interface Sensitivity {\n  name: string;\n  /** Changes for the low and the high case, as `RunOpts`. */\n  lo: RunOpts;\n  hi: RunOpts;\n}\n\nexport interface EvalInputs {\n  version: 1;\n  title: string;\n  /** e.g. \"Wellbore override\", \"Royalty\", \"Working interest\". */\n  interestType?: string;\n  county?: string;\n  state?: string;\n  operator?: string;\n  valuationDate: string; // YYYY-MM-DD\n  effectiveMonth: string; // YYYY-MM, first month of production the buyer gets\n  lagMonths: number;\n  /** Months of forecast (the K2 model ran 300). */\n  horizon?: number;\n  /** The owner's (blended) decimal applied to 8/8ths volumes. */\n  decimal: number;\n  netback: Netback;\n  strip: StripPoint[];\n  stripSource?: string;\n  /** Flat prices after the strip ends; default the average of the strip's last 12 months. */\n  tail?: { hh: number; wti: number };\n  /** Economic limit: 8/8ths net revenue per month below which the wells stop (a proxy for LOE). */\n  floor: number;\n  scenarios: Record<ScenarioName, Scenario>;\n  history?: MonthVolumes[];\n  checks?: Check[];\n  wells?: WellRow[];\n  /** Annualised recent checks, for the multiples (default: from `checks`). */\n  trailingAnnual?: number;\n  /** The analyst's bid range, when set; otherwise Base PV25 to PV15, walk away at Base PV10. */\n  bid?: { low: number; high: number; walkAway: number; why?: string };\n  /** A cost-free interest whose operator deducts post-production costs anyway: priced as upside, not in the bid. */\n  costFree?: boolean;\n  sensitivities?: Sensitivity[];\n  narrative?: Narrative;\n}\n\nexport interface RunOpts {\n  scenario?: ScenarioName;\n  /** Multipliers on the strip. */\n  gm?: number;\n  om?: number;\n  /** Flat prices instead of the strip. */\n  hh?: number;\n  wti?: number;\n  /** Volume multipliers. */\n  vg?: number;\n  vo?: number;\n  floor?: number;\n  lag?: number;\n  netback?: Partial<Netback>;\n  /** Recover post-production costs into the owner's share (cost-free override), operator's limit unchanged. */\n  recover?: { gasDed?: boolean; nglProc?: boolean; oilDed?: boolean };\n}\n\nexport const RATES = [0, 0.08, 0.1, 0.12, 0.15, 0.18, 0.2, 0.25, 0.3, 0.4];\nexport const MULTS = [0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3];\nexport const FLAT_HH = [2.5, 3, 3.5, 4, 4.5];\nexport const FLAT_WTI = [50, 60, 70, 80, 90];\n\n// ---------- months ----------\n\nconst mi = (m: string) => {\n  const [y = 0, mo = 1] = m.split(\"-\").map(Number);\n  return y * 12 + (mo - 1);\n};\nconst mm = (i: number) => `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, \"0\")}`;\nexport const addMonths = (m: string, n: number) => mm(mi(m) + n);\nconst dayNum = (d: string) => {\n  const [y = 0, mo = 1, da = 1] = d.split(\"-\").map(Number);\n  return Date.UTC(y, mo - 1, da) / 86_400_000;\n};\n\n// ---------- decline ----------\n\n/** Monthly volumes: Arps hyperbolic from qi until its instantaneous decline reaches the terminal rate, then exponential. */\nexport function arps(d: Decline, n: number): number[] {\n  const out: number[] = [];\n  const { qi, de, b, dmin } = d;\n  if (!(qi > 0)) return new Array(n).fill(0);\n  const Dn = b > 0 ? ((1 - de) ** -b - 1) / b : -Math.log(1 - de);\n  const term = -Math.log(1 - dmin);\n  for (let m = 0; m < n; m++) {\n    const t = m / 12;\n    const q = b > 0 ? qi / (1 + b * Dn * t) ** (1 / b) : qi * Math.exp(-Dn * t);\n    const inst = b > 0 ? Dn / (1 + b * Dn * t) : Dn;\n    if (inst <= term) break;\n    out.push(q);\n  }\n  let q = out.length ? out[out.length - 1]! : qi;\n  const k = out.length;\n  const dm = term / 12;\n  for (let m = k; m < n; m++) {\n    q *= Math.exp(-dm);\n    out.push(q);\n  }\n  return out;\n}\n\n// ---------- the model ----------\n\nexport interface RunResult {\n  months: string[];\n  cash: number[];\n  pv: Record<number, number>;\n  lifeMonths: number;\n  netGas: number;\n  netOil: number;\n  /** Owner cash by stream, for the year-1 mix. */\n  gasCash: number[];\n  nglCash: number[];\n  oilCash: number[];\n  rev8: number[];\n}\n\nexport interface Model {\n  inputs: EvalInputs;\n  months: string[];\n  hh: number[];\n  wti: number[];\n  vols: Record<ScenarioName, { gas: number[]; oil: number[] }>;\n  run: (o?: RunOpts) => RunResult;\n  pv: (o?: RunOpts, rate?: number) => number;\n}\n\nconst r3 = (x: number) => Math.round(x * 1000) / 1000;\nconst r2 = (x: number) => Math.round(x * 100) / 100;\n\n/** The strip's flat tail: the last 12 months' average, as the K2 model rounds it. */\nexport function tailOf(strip: StripPoint[]): { hh: number; wti: number } {\n  const last = strip.slice(-12);\n  if (!last.length) return { hh: 3.5, wti: 65 };\n  return { hh: r3(last.reduce((s, p) => s + p.hh, 0) / last.length), wti: r2(last.reduce((s, p) => s + p.wti, 0) / last.length) };\n}\n\nexport function buildModel(inputs: EvalInputs): Model {\n  const n = inputs.horizon ?? 300;\n  const months = Array.from({ length: n }, (_, i) => addMonths(inputs.effectiveMonth, i));\n  const strip = [...inputs.strip].sort((a, b) => a.month.localeCompare(b.month));\n  const tail = inputs.tail ?? tailOf(strip);\n  const at = new Map(strip.map((p) => [p.month, p]));\n  // Months before the strip's first contract take the next contract (a settled month has no price left).\n  const hh: number[] = [];\n  const wti: number[] = [];\n  for (const m of months) {\n    const p = at.get(m) ?? (strip[0] && m < strip[0].month ? strip[0] : undefined);\n    hh.push(p ? p.hh : tail.hh);\n    wti.push(p ? p.wti : tail.wti);\n  }\n  const vols = {} as Model[\"vols\"];\n  for (const k of SCENARIOS) {\n    const s = inputs.scenarios[k];\n    vols[k] = { gas: arps(s.gas, n), oil: arps(s.oil, n) };\n  }\n  const val = dayNum(inputs.valuationDate);\n  const run = (o: RunOpts = {}): RunResult => {\n    const nb = { ...inputs.netback, ...o.netback };\n    const v = vols[o.scenario ?? \"Base\"];\n    const lag = o.lag ?? inputs.lagMonths;\n    const floor = o.floor ?? inputs.floor;\n    const dec = inputs.decimal;\n    const cash: number[] = [];\n    const gasCash: number[] = [];\n    const nglCash: number[] = [];\n    const oilCash: number[] = [];\n    const rev8s: number[] = [];\n    const pv: Record<number, number> = Object.fromEntries(RATES.map((r) => [r, 0]));\n    let alive = true;\n    let life = 0;\n    let netGas = 0;\n    let netOil = 0;\n    const nglPerGal = nb.nglPctWti / 42;\n    for (let i = 0; i < n; i++) {\n      const H = o.hh ?? hh[i]! * (o.gm ?? 1);\n      const W = o.wti ?? wti[i]! * (o.om ?? 1);\n      const g = v.gas[i]! * (o.vg ?? 1);\n      const oil = v.oil[i]! * (o.vo ?? 1);\n      const ngl = g * nb.nglYield;\n      const gasNet = ((H + nb.gasDiff) * nb.btu + nb.gasDed) * (1 - nb.gasTax);\n      const nglNet = W * nglPerGal * (1 - nb.nglProc) * (1 - nb.nglTax);\n      const oilNet = W * nb.oilPct * (1 - nb.oilDed) * (1 - nb.oilTax);\n      const rev8 = g * gasNet + ngl * nglNet + oil * oilNet;\n      rev8s.push(rev8);\n      if (alive && rev8 < floor) alive = false;\n      if (!alive) {\n        cash.push(0);\n        gasCash.push(0);\n        nglCash.push(0);\n        oilCash.push(0);\n        continue;\n      }\n      life++;\n      netGas += g * dec;\n      netOil += oil * dec;\n      const rc = o.recover;\n      const gOwn = rc?.gasDed ? ((H + nb.gasDiff) * nb.btu) * (1 - nb.gasTax) : gasNet;\n      const nOwn = rc?.nglProc ? W * nglPerGal * (1 - nb.nglTax) : nglNet;\n      const oOwn = rc?.oilDed ? W * nb.oilPct * (1 - nb.oilTax) : oilNet;\n      const gc = g * gOwn * dec;\n      const nc = ngl * nOwn * dec;\n      const oc = oil * oOwn * dec;\n      gasCash.push(gc);\n      nglCash.push(nc);\n      oilCash.push(oc);\n      const c = gc + nc + oc;\n      cash.push(c);\n      // Paid `lag` months after production, around mid-month, discounted from the valuation date.\n      const paid = addMonths(months[i]!, lag);\n      const t = (dayNum(`${paid}-01`) + 15 - val) / 365.25;\n      for (const r of RATES) pv[r] = (pv[r] ?? 0) + c / (1 + r) ** t;\n    }\n    return { months, cash, pv, lifeMonths: life, netGas, netOil, gasCash, nglCash, oilCash, rev8: rev8s };\n  };\n  return { inputs, months, hh, wti, vols, run, pv: (o = {}, rate = 0.1) => run(o).pv[rate] ?? 0 };\n}\n\n// ---------- the evaluation: every table the dashboard and the memo show ----------\n\nexport interface ScenarioSummary {\n  scenario: ScenarioName;\n  gasQi: number;\n  oilQi: number;\n  yr1: number;\n  yr2: number;\n  yr3: number;\n  life: number;\n  lifeMonths: number;\n  netGas: number;\n  netOil: number;\n  pv: Record<number, number>;\n  annual: number[];\n}\n\nexport interface PriceCase {\n  name: string;\n  pv10: number;\n  pv15: number;\n  pv20: number;\n  life: number;\n}\n\nexport interface TornadoBar {\n  name: string;\n  lo: number;\n  hi: number;\n  swing: number;\n}\n\nexport interface Evaluation {\n  inputs: EvalInputs;\n  scenarios: ScenarioSummary[];\n  base10: number;\n  priceGrid: Record<number, number[][]>; // rate → [oil mult][gas mult]\n  volGrid: number[][]; // [volume mult][price mult], PV10\n  flatGrid: number[][]; // [wti][hh], PV10\n  scenPrice: Record<ScenarioName, Record<number, number[]>>; // scenario → rate → by price mult\n  priceCases: PriceCase[];\n  tornado: TornadoBar[];\n  upside: { scenario: ScenarioName; name: string; yr1: number; life: number; lifeMonths: number; pv10: number; pv15: number; pv20: number }[];\n  mixYr1: { gas: number; ngl: number; oil: number };\n  trailingAnnual: number | null;\n  bid: { low: number; high: number; walkAway: number; computed: boolean; why?: string };\n  forecast: { month: string; gas: Record<ScenarioName, number>; oil: Record<ScenarioName, number> }[];\n}\n\nconst sum = (a: number[], from = 0, to = a.length) => a.slice(from, to).reduce((s, x) => s + x, 0);\n\n/** Two significant figures, toward the given direction. */\nexport function roundSig(x: number, dir: \"down\" | \"up\" | \"near\" = \"near\"): number {\n  if (!(x > 0)) return 0;\n  const p = 10 ** (Math.floor(Math.log10(x)) - 1);\n  const f = dir === \"down\" ? Math.floor : dir === \"up\" ? Math.ceil : Math.round;\n  return f(x / p) * p;\n}\n\n/** The default tornado: each input moved between a low and a high case, as on K2 and Reed. */\nexport function defaultSensitivities(inp: EvalInputs): Sensitivity[] {\n  const nb = inp.netback;\n  const out: Sensitivity[] = [\n    { name: \"Decline curve (Low / High)\", lo: { scenario: \"Low\" }, hi: { scenario: \"High\" } },\n    { name: \"Gas price ±20%\", lo: { gm: 0.8 }, hi: { gm: 1.2 } },\n    { name: \"Oil & NGL price ±20%\", lo: { om: 0.8 }, hi: { om: 1.2 } },\n    { name: \"Gas volumes ±20%\", lo: { vg: 0.8 }, hi: { vg: 1.2 } },\n    { name: \"Oil volumes ±20%\", lo: { vo: 0.8 }, hi: { vo: 1.2 } },\n    {\n      name: `Gas differential ${money2(nb.gasDiff - 0.35)} / ${money2(nb.gasDiff + 0.35)}`,\n      lo: { netback: { gasDiff: nb.gasDiff - 0.35 } },\n      hi: { netback: { gasDiff: nb.gasDiff + 0.35 } },\n    },\n    {\n      name: `Gas deductions ${money2(nb.gasDed * 1.25)} / ${money2(nb.gasDed * 0.75)} per mcf`,\n      lo: { netback: { gasDed: nb.gasDed * 1.25 } },\n      hi: { netback: { gasDed: nb.gasDed * 0.75 } },\n    },\n    {\n      name: `Economic limit ${money0(inp.floor * 1.5)} / ${money0(inp.floor * 0.625)} a month`,\n      lo: { floor: inp.floor * 1.5 },\n      hi: { floor: inp.floor * 0.625 },\n    },\n    { name: `Payment lag ${inp.lagMonths + 1} / ${Math.max(0, inp.lagMonths - 1)} months`, lo: { lag: inp.lagMonths + 1 }, hi: { lag: Math.max(0, inp.lagMonths - 1) } },\n  ];\n  if (nb.nglYield > 0) {\n    out.push(\n      { name: `NGL yield ${(nb.nglYield * 0.85).toFixed(2)} / ${(nb.nglYield * 1.15).toFixed(2)} gal/mcf`, lo: { netback: { nglYield: nb.nglYield * 0.85 } }, hi: { netback: { nglYield: nb.nglYield * 1.15 } } },\n      {\n        name: `NGL price ${Math.round((nb.nglPctWti - 0.05) * 100)}% / ${Math.round((nb.nglPctWti + 0.05) * 100)}% of WTI`,\n        lo: { netback: { nglPctWti: nb.nglPctWti - 0.05 } },\n        hi: { netback: { nglPctWti: nb.nglPctWti + 0.05 } },\n      },\n    );\n  }\n  out.push({\n    name: `Oil realisation ${Math.round((nb.oilPct - 0.04) * 100)}% / ${Math.round((nb.oilPct + 0.03) * 100)}% of WTI`,\n    lo: { netback: { oilPct: nb.oilPct - 0.04 } },\n    hi: { netback: { oilPct: nb.oilPct + 0.03 } },\n  });\n  if (inp.costFree) out.push({ name: \"Post-production costs: as billed / recovered\", lo: {}, hi: { recover: { gasDed: true, nglProc: true, oilDed: true } } });\n  return out;\n}\n\nconst money0 = (x: number) => `$${Math.round(x).toLocaleString(\"en-US\")}`;\nconst money2 = (x: number) => `${x < 0 ? \"-\" : \"\"}$${Math.abs(x).toFixed(2)}`;\n\nexport function evaluate(inputs: EvalInputs): Evaluation {\n  const m = buildModel(inputs);\n  const scenarios: ScenarioSummary[] = SCENARIOS.map((k) => {\n    const r = m.run({ scenario: k });\n    const years = Math.ceil(r.cash.length / 12);\n    return {\n      scenario: k,\n      gasQi: inputs.scenarios[k].gas.qi,\n      oilQi: inputs.scenarios[k].oil.qi,\n      yr1: sum(r.cash, 0, 12),\n      yr2: sum(r.cash, 12, 24),\n      yr3: sum(r.cash, 24, 36),\n      life: sum(r.cash),\n      lifeMonths: r.lifeMonths,\n      netGas: r.netGas,\n      netOil: r.netOil,\n      pv: r.pv,\n      annual: Array.from({ length: years }, (_, y) => sum(r.cash, y * 12, y * 12 + 12)),\n    };\n  });\n  const base = m.run();\n  const base10 = base.pv[0.1]!;\n  const priceGrid: Record<number, number[][]> = {};\n  for (const rate of [0.1, 0.15]) priceGrid[rate] = MULTS.map((om) => MULTS.map((gm) => m.run({ om, gm }).pv[rate]!));\n  const volGrid = MULTS.map((v) => MULTS.map((p) => m.pv({ vg: v, vo: v, gm: p, om: p })));\n  const flatGrid = FLAT_WTI.map((w) => FLAT_HH.map((h) => m.pv({ hh: h, wti: w })));\n  const scenPrice = {} as Evaluation[\"scenPrice\"];\n  for (const k of SCENARIOS) {\n    const runs = MULTS.map((p) => m.run({ scenario: k, gm: p, om: p }).pv);\n    scenPrice[k] = Object.fromEntries([0.1, 0.15, 0.2].map((rate) => [rate, runs.map((pv) => pv[rate]!)]));\n  }\n  const pc = (name: string, o: RunOpts): PriceCase => {\n    const r = m.run(o);\n    return { name, pv10: r.pv[0.1]!, pv15: r.pv[0.15]!, pv20: r.pv[0.2]!, life: r.lifeMonths };\n  };\n  const priceCases = [\n    pc(\"Strip\", {}),\n    pc(\"Strip, gas -20%\", { gm: 0.8 }),\n    pc(\"Strip, oil & NGL -20%\", { om: 0.8 }),\n    pc(\"Flat $3.00 / $60\", { hh: 3, wti: 60 }),\n    pc(\"Flat $4.00 / $75\", { hh: 4, wti: 75 }),\n    pc(`Strip, economic limit ${money0(inputs.floor * 1.5)}/mo`, { floor: inputs.floor * 1.5 }),\n    pc(`Strip, economic limit ${money0(inputs.floor * 0.625)}/mo`, { floor: inputs.floor * 0.625 }),\n  ];\n  const tornado = (inputs.sensitivities?.length ? inputs.sensitivities : defaultSensitivities(inputs))\n    .map((s) => {\n      const lo = m.pv({ ...s.lo });\n      const hi = m.pv({ ...s.hi });\n      return { name: s.name, lo, hi, swing: Math.abs(hi - lo) };\n    })\n    .sort((a, b) => b.swing - a.swing);\n  const upside: Evaluation[\"upside\"] = [];\n  if (inputs.costFree)\n    for (const k of SCENARIOS)\n      for (const [name, recover] of [\n        [\"As billed\", undefined],\n        [\"Gas deductions recovered\", { gasDed: true }],\n        [\"Cost-free override (all post-production costs)\", { gasDed: true, nglProc: true, oilDed: true }],\n      ] as const) {\n        const r = m.run({ scenario: k, recover });\n        upside.push({ scenario: k, name, yr1: sum(r.cash, 0, 12), life: sum(r.cash), lifeMonths: r.lifeMonths, pv10: r.pv[0.1]!, pv15: r.pv[0.15]!, pv20: r.pv[0.2]! });\n      }\n  const mixYr1 = { gas: sum(base.gasCash, 0, 12), ngl: sum(base.nglCash, 0, 12), oil: sum(base.oilCash, 0, 12) };\n  const trailingAnnual = inputs.trailingAnnual ?? trailingOf(inputs.checks);\n  const b = scenarios[1]!.pv;\n  const bid = inputs.bid\n    ? { ...inputs.bid, computed: false }\n    : { low: roundSig(b[0.25]!, \"down\"), high: roundSig(b[0.15]!, \"down\"), walkAway: roundSig(b[0.1]!, \"near\"), computed: true };\n  const forecast = m.months.map((month, i) => ({\n    month,\n    gas: Object.fromEntries(SCENARIOS.map((k) => [k, m.vols[k].gas[i]])) as Record<ScenarioName, number>,\n    oil: Object.fromEntries(SCENARIOS.map((k) => [k, m.vols[k].oil[i]])) as Record<ScenarioName, number>,\n  }));\n  return { inputs, scenarios, base10, priceGrid, volGrid, flatGrid, scenPrice, priceCases, tornado, upside, mixYr1, trailingAnnual, bid, forecast };\n}\n\n/** Recent checks, annualised: the average of the last (up to) six times twelve. */\nexport function trailingOf(checks?: Check[]): number | null {\n  if (!checks?.length) return null;\n  const last = [...checks].sort((a, b) => a.date.localeCompare(b.date)).slice(-6);\n  return (last.reduce((s, c) => s + c.net, 0) / last.length) * 12;\n}\n\n// ---------- checking inputs (from a person, from Claude, from a file) ----------\n\nconst num = (x: unknown) => typeof x === \"number\" && Number.isFinite(x);\n\n/** What is wrong with a set of inputs, in plain words; empty when it can run. */\nexport function problems(inp: Partial<EvalInputs>): string[] {\n  const out: string[] = [];\n  if (!inp || typeof inp !== \"object\") return [\"No inputs.\"];\n  if (!inp.title) out.push(\"Give the lot a title.\");\n  if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(inp.valuationDate ?? \"\")) out.push(\"Valuation date must be YYYY-MM-DD.\");\n  if (!/^\\d{4}-\\d{2}$/.test(inp.effectiveMonth ?? \"\")) out.push(\"Effective month must be YYYY-MM.\");\n  if (!num(inp.decimal) || !(inp.decimal! > 0) || inp.decimal! > 1) out.push(\"The owner decimal must be between 0 and 1.\");\n  if (!num(inp.lagMonths) || inp.lagMonths! < 0 || inp.lagMonths! > 12) out.push(\"Payment lag must be 0 to 12 months.\");\n  if (!num(inp.floor) || inp.floor! < 0) out.push(\"The economic limit must be a dollar amount a month (0 for none).\");\n  const nb = inp.netback;\n  if (!nb) out.push(\"Net-back is missing.\");\n  else\n    for (const k of [\"btu\", \"gasDiff\", \"gasDed\", \"gasTax\", \"nglYield\", \"nglPctWti\", \"nglProc\", \"nglTax\", \"oilPct\", \"oilDed\", \"oilTax\"] as const)\n      if (!num(nb[k])) out.push(`Net-back ${k} is not a number.`);\n  if (!inp.strip?.length && !inp.tail) out.push(\"Add a price deck: a strip, or flat prices.\");\n  for (const p of inp.strip ?? []) if (!/^\\d{4}-\\d{2}$/.test(p.month) || !num(p.hh) || !num(p.wti)) {\n    out.push(\"Every strip month needs YYYY-MM, hh and wti.\");\n    break;\n  }\n  for (const k of SCENARIOS) {\n    const s = inp.scenarios?.[k];\n    if (!s) {\n      out.push(`The ${k} case is missing.`);\n      continue;\n    }\n    for (const st of [\"gas\", \"oil\"] as const) {\n      const d = s[st];\n      if (!d || !num(d.qi) || !num(d.de) || !num(d.b) || !num(d.dmin)) out.push(`${k} ${st} needs qi, de, b and dmin.`);\n      else if (d.qi < 0 || d.de < 0 || d.de >= 1 || d.dmin < 0 || d.dmin >= 1 || d.b < 0 || d.b > 2.5) out.push(`${k} ${st}: qi ≥ 0, declines between 0 and 1, b between 0 and 2.5.`);\n    }\n  }\n  return out;\n}\n\n// ---------- the K2 example (Lot 169085), as evaluated on Dec 17, 2026 ----------\n\nconst K2_STRIP: [string, number, number][] = [\n  [\"2027-01\", 3.897, 78.34], [\"2027-02\", 3.311, 77.94], [\"2027-03\", 2.413, 77.41], [\"2027-04\", 2.373, 76.69], [\"2027-05\", 2.426, 75.88],\n  [\"2027-06\", 2.599, 75.03], [\"2027-07\", 2.849, 74.16], [\"2027-08\", 2.939, 73.3], [\"2027-09\", 2.931, 72.45], [\"2027-10\", 3.009, 71.63],\n  [\"2027-11\", 3.291, 70.9], [\"2027-12\", 3.958, 70.24], [\"2028-01\", 4.511, 69.65], [\"2028-02\", 4.022, 69.14], [\"2028-03\", 3.244, 68.72],\n  [\"2028-04\", 3.032, 68.36], [\"2028-05\", 3.067, 68.07], [\"2028-06\", 3.234, 67.82], [\"2028-07\", 3.439, 67.58], [\"2028-08\", 3.49, 67.36],\n  [\"2028-09\", 3.465, 67.17], [\"2028-10\", 3.51, 67.0], [\"2028-11\", 3.693, 66.87], [\"2028-12\", 4.239, 66.74], [\"2029-01\", 4.732, 66.58],\n  [\"2029-02\", 4.227, 66.42], [\"2029-03\", 3.29, 66.29], [\"2029-04\", 3.045, 66.16], [\"2029-05\", 3.055, 66.06], [\"2029-06\", 3.179, 65.96],\n  [\"2029-07\", 3.366, 65.82], [\"2029-08\", 3.408, 65.67], [\"2029-09\", 3.394, 65.54], [\"2029-10\", 3.468, 65.43], [\"2029-11\", 3.616, 65.33],\n  [\"2029-12\", 4.142, 65.23], [\"2030-01\", 4.617, 65.08], [\"2030-02\", 4.202, 64.92], [\"2030-03\", 3.407, 64.77], [\"2030-04\", 3.117, 64.64],\n  [\"2030-05\", 3.08, 64.52], [\"2030-06\", 3.2, 64.41], [\"2030-07\", 3.44, 64.26], [\"2030-08\", 3.478, 64.11], [\"2030-09\", 3.456, 64.01],\n  [\"2030-10\", 3.531, 63.93], [\"2030-11\", 3.658, 63.8], [\"2030-12\", 4.199, 63.63], [\"2031-01\", 4.646, 63.42], [\"2031-02\", 4.253, 63.24],\n  [\"2031-03\", 3.437, 63.14], [\"2031-04\", 3.105, 63.05], [\"2031-05\", 3.066, 62.83], [\"2031-06\", 3.181, 62.71], [\"2031-07\", 3.39, 62.54],\n  [\"2031-08\", 3.457, 62.37], [\"2031-09\", 3.44, 62.23], [\"2031-10\", 3.518, 62.09], [\"2031-11\", 3.728, 61.98], [\"2031-12\", 4.333, 61.81],\n];\n\nconst K2_HISTORY: [string, number, number, number][] = [\n  [\"2024-11\", 26877, 47624, 175474], [\"2024-12\", 26144, 0, 170678], [\"2025-01\", 21551, 60568, 124091], [\"2025-02\", 16888, 57789, 97433],\n  [\"2025-03\", 16767, 67500, 97021], [\"2025-04\", 14357, 59597, 83107], [\"2025-05\", 13330, 60342, 77106], [\"2025-06\", 11426, 54501, 66240],\n  [\"2025-07\", 10438, 50621, 59784], [\"2025-08\", 10114, 48922, 58708], [\"2025-09\", 9278, 47530, 53807], [\"2025-10\", 9039, 49094, 52359],\n  [\"2025-11\", 8057, 46384, 46660], [\"2025-12\", 8272, 50338, 47742], [\"2026-01\", 7743, 49344, 44676], [\"2026-02\", 6576, 40990, 37901],\n  [\"2026-03\", 6924, 42001, 39892], [\"2026-04\", 6532, 42210, 37777], [\"2026-05\", 6449, 43541, 37252], [\"2026-06\", 5922, 41886, 34214],\n  [\"2026-07\", 5896, 42066, 33883], [\"2026-08\", 5703, 41863, 32887], [\"2026-09\", 4963, 37620, 28674],\n];\n\n/** The K2 wellbore override, Howard County, TX: the reference evaluation PayZone was built from. */\nexport const K2_EXAMPLE: EvalInputs = {\n  version: 1,\n  title: \"Lot 169085 — K2 25B 1HF & K2 25D 2HD wellbore override, Howard County TX\",\n  interestType: \"Wellbore-only override (NRI)\",\n  county: \"Howard\",\n  state: \"TX\",\n  operator: \"Ovintiv\",\n  valuationDate: \"2026-12-17\",\n  effectiveMonth: \"2026-12\",\n  lagMonths: 2,\n  horizon: 300,\n  decimal: 0.466 * 0.0005352052 + (1 - 0.466) * 0.0002450638,\n  netback: { btu: 1.229, gasDiff: -1.04, gasDed: -1.25, gasTax: 0.06, nglYield: 6.36, nglPctWti: 0.292, nglProc: 0.162, nglTax: 0.066, oilPct: 1.017, oilDed: 0.014, oilTax: 0.047 },\n  strip: K2_STRIP.map(([month, hh, wti]) => ({ month, hh, wti })),\n  stripSource: \"CME Group final settlements, trade date 2026-12-16\",\n  floor: 40000,\n  scenarios: {\n    Low: { gas: { qi: 36000, de: 0.26, b: 0.8, dmin: 0.1 }, oil: { qi: 4600, de: 0.38, b: 0.8, dmin: 0.1 }, why: \"Steeper flush decline continues\" },\n    Base: { gas: { qi: 38000, de: 0.2, b: 1, dmin: 0.08 }, oil: { qi: 4800, de: 0.32, b: 1, dmin: 0.08 }, why: \"Recent year-over-year decline, flattening\" },\n    High: { gas: { qi: 40000, de: 0.16, b: 1.2, dmin: 0.06 }, oil: { qi: 5000, de: 0.27, b: 1.2, dmin: 0.06 }, why: \"Wells flatten like older Spraberry offsets\" },\n  },\n  history: K2_HISTORY.map(([month, oil, gas, water]) => ({ month, oil, gas, water })),\n  checks: [\n    { date: \"2026-08-20\", month: \"2026-06\", gross: 274.54, net: 234.28 },\n    { date: \"2026-09-20\", month: \"2026-07\", gross: 267.57, net: 228.79 },\n    { date: \"2026-10-20\", month: \"2026-08\", gross: 261.56, net: 223.3 },\n    { date: \"2026-11-20\", month: \"2026-09\", gross: 264.92, net: 227.44 },\n  ],\n  trailingAnnual: 2742,\n  wells: [\n    { name: \"K2 25B 1HF\", api: \"42-227-42457\", decimal: 0.0005352052, firstProd: \"2024-11\", status: \"Producing\" },\n    { name: \"K2 25D 2HD\", api: \"42-227-42458\", decimal: 0.0002450638, firstProd: \"2024-11\", status: \"Producing\" },\n  ],\n  bid: { low: 4500, high: 5900, walkAway: 7000, why: \"Between Base PV25 and PV15; walk away at Base PV10.\" },\n  costFree: true,\n  narrative: {\n    bottomLine:\n      \"A very small wellbore-only override in two two-year-old Ovintiv Spraberry horizontals still on steep flush decline. The owner is paid about $225 to $235 a month today, falling to about $160 a month a year out. Transaction friction is a material share of value at this size.\",\n    whatIsSold: [\n      \"A wellbore-only net revenue interest carved from an override: 0.0005352052 in K2 25B 1HF and 0.0002450638 in K2 25D 2HD, matching the Ovintiv division order and every check stub.\",\n      \"Assignment effective 2026-12-01, wellbore and wellbore only: no future sidetracks or wells, and the interest reverts if a wellbore is plugged.\",\n      \"First buyer check should be the February 2027 payment for December 2026 production.\",\n    ],\n    risks: [\"Steep early decline: the decline case is the largest swing in value.\", \"Ovintiv deducts post-production costs from an override reserved as cost-free.\"],\n    upside: [\"Enforcing the cost-free reservation would add the recovered deductions to the owner's share (priced in the upside table, not in the bid).\"],\n    diligence: [\"Confirm the cost-free language in the 2018 reservation and whether Ovintiv will honour it.\", \"Ask for October and November 2026 production.\"],\n    method: [\n      \"Net-back calibrated to the Ovintiv statements for June to September 2026 production against EIA monthly benchmarks.\",\n      \"No LOE in the data room: the economic limit of $40,000 a month of 8/8ths net revenue is a proxy for two Spraberry horizontals.\",\n    ],\n    sources: [\"Data room: division order, check stubs, Enverus production (RRC filings), assignment.\", \"CME Group final settlements, 2026-12-16.\", \"Texas RRC lease 08-62971.\"],\n  },\n};\n";
// src/xlsx.ts
var esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
/** Column letters: 0 → A, 25 → Z, 26 → AA. */
function colName(i) {
	let s = "";
	let n = i + 1;
	while (n > 0) {
		const r = (n - 1) % 26;
		s = String.fromCharCode(65 + r) + s;
		n = Math.floor((n - 1) / 26);
	}
	return s;
}
/** Sheet names: at most 31 characters, none of []:*?/\ and unique in the workbook. */
function sheetName(raw, used) {
	const base = (raw.replace(/[[\]:*?/\\]/g, " ").trim() || "Sheet").slice(0, 31);
	let name = base;
	for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base.slice(0, 28)} ${i}`;
	used.add(name.toLowerCase());
	return name;
}
function cellXml(ref, v, style) {
	const s = style ? ` s="${style}"` : "";
	if (v == null || v === "") return "";
	if (typeof v === "number") return Number.isFinite(v) ? `<c r="${ref}"${s}><v>${v}</v></c>` : "";
	if (typeof v === "object") return `<c r="${ref}"${s}><f>${esc(v.f)}</f></c>`;
	return `<c r="${ref}" t="inlineStr"${s}><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
}
function sheetXml(sh) {
	const out = [];
	let r = 0;
	const row = (cells, style) => {
		r++;
		const xs = cells.map((v, i) => cellXml(`${colName(i)}${r}`, v, typeof v === "number" || v && typeof v === "object" ? style === 1 ? 3 : 2 : style)).join("");
		out.push(`<row r="${r}">${xs}</row>`);
	};
	for (const p of sh.preamble ?? []) row([p], p === sh.preamble?.[0] ? 4 : 0);
	if (sh.preamble?.length) r++;
	const headerRow = r + 1;
	row(sh.header, 1);
	const first = r + 1;
	for (const cells of sh.rows) row(cells, 0);
	const last = r;
	if (sh.sumCols?.length && sh.rows.length) {
		const cells = sh.header.map(() => null);
		cells[0] = "Total";
		for (const c of sh.sumCols) cells[c] = { f: `SUM(${colName(c)}${first}:${colName(c)}${last})` };
		row(cells, 1);
	}
	const cols = `<cols>${sh.header.map((h, i) => sh.widths?.[i] ?? Math.min(48, Math.max(10, h.length + 2))).map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>`;
	return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${`<sheetViews><sheetView workbookViewId="0"><pane ySplit="${headerRow}" topLeftCell="A${headerRow + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`}${cols}<sheetData>${out.join("")}</sheetData></worksheet>`;
}
var STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00"/></numFmts>
<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="14"/><name val="Calibri"/></font></fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="164" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/><xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;
/** The workbook's files, by path inside the package. */
function workbookFiles(sheets) {
	const used = /* @__PURE__ */ new Set();
	const named = sheets.map((s) => ({
		...s,
		name: sheetName(s.name, used)
	}));
	return [
		["[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${named.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>`],
		["_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
		["xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${named.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`],
		["xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${named.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${named.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
		["xl/styles.xml", STYLES],
		...named.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s)])
	];
}
var crcTable = null;
function crc32(b) {
	if (!crcTable) {
		crcTable = /* @__PURE__ */ new Uint32Array(256);
		for (let n = 0; n < 256; n++) {
			let c = n;
			for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ c >>> 1 : c >>> 1;
			crcTable[n] = c >>> 0;
		}
	}
	let c = 0xffffffff;
	for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]) & 255] ^ c >>> 8;
	return (c ^ 0xffffffff) >>> 0;
}
function zip(files) {
	const enc = new TextEncoder();
	const parts = [];
	const central = [];
	let offset = 0;
	for (const [name, data] of files) {
		const nb = enc.encode(name);
		const crc = crc32(data);
		const local = /* @__PURE__ */ new DataView(/* @__PURE__ */ new ArrayBuffer(30));
		local.setUint32(0, 67324752, true);
		local.setUint16(4, 20, true);
		local.setUint16(6, 2048, true);
		local.setUint16(8, 0, true);
		local.setUint16(10, 0, true);
		local.setUint16(12, 33, true);
		local.setUint32(14, crc, true);
		local.setUint32(18, data.length, true);
		local.setUint32(22, data.length, true);
		local.setUint16(26, nb.length, true);
		local.setUint16(28, 0, true);
		parts.push(new Uint8Array(local.buffer), nb, data);
		const cd = /* @__PURE__ */ new DataView(/* @__PURE__ */ new ArrayBuffer(46));
		cd.setUint32(0, 33639248, true);
		cd.setUint16(4, 20, true);
		cd.setUint16(6, 20, true);
		cd.setUint16(8, 2048, true);
		cd.setUint16(10, 0, true);
		cd.setUint16(12, 0, true);
		cd.setUint16(14, 33, true);
		cd.setUint32(16, crc, true);
		cd.setUint32(20, data.length, true);
		cd.setUint32(24, data.length, true);
		cd.setUint16(28, nb.length, true);
		cd.setUint32(42, offset, true);
		central.push(new Uint8Array(cd.buffer), nb);
		offset += 30 + nb.length + data.length;
	}
	const cdSize = central.reduce((a, p) => a + p.length, 0);
	const end = /* @__PURE__ */ new DataView(/* @__PURE__ */ new ArrayBuffer(22));
	end.setUint32(0, 0x6054b50, true);
	end.setUint16(8, files.length, true);
	end.setUint16(10, files.length, true);
	end.setUint32(12, cdSize, true);
	end.setUint32(16, offset, true);
	const all = [
		...parts,
		...central,
		new Uint8Array(end.buffer)
	];
	const out = new Uint8Array(all.reduce((a, p) => a + p.length, 0));
	let o = 0;
	for (const p of all) {
		out.set(p, o);
		o += p.length;
	}
	return out;
}
/** The disclosure sheet added to the end of every workbook AIsopach generates. */
function disclaimerSheet() {
	return {
		name: "Disclaimer",
		header: [DISCLAIMER_TITLE],
		rows: DISCLAIMER_PARAS.map((p) => [p]),
		widths: [140]
	};
}
/** The sheets with the short disclosure under each sheet's title lines and the full notice as a last sheet. */
function withDisclaimer(sheets) {
	return [...sheets.map((s) => ({
		...s,
		preamble: [...s.preamble ?? [], DISCLAIMER_SHORT]
	})), disclaimerSheet()];
}
/** The .xlsx bytes for these sheets, always carrying the disclosures. */
function xlsx(sheets) {
	const enc = new TextEncoder();
	return zip(workbookFiles(withDisclaimer(sheets)).map(([n, s]) => [n, enc.encode(s)]));
}
// mcp/payzone-mcp.ts
var VERSION = "1.0.0";
var METHOD = `# The PayZone method (as in the K2 Lot 169085 and Reed Lot 157129 evaluations)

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

${payzone_default.slice(payzone_default.indexOf("export type ScenarioName"), payzone_default.indexOf("export interface RunOpts"))}
## A complete example (K2, Lot 169085)

${JSON.stringify(K2_EXAMPLE)}
`;
var INPUTS_SCHEMA = {
	type: "object",
	description: "The EvalInputs JSON described by payzone_method.",
	additionalProperties: true
};
var TOOLS = [
	{
		name: "payzone_method",
		description: "The PayZone evaluation method, the exact input format and a complete example. Call this first, before reading the data room.",
		inputSchema: {
			type: "object",
			properties: {},
			additionalProperties: false
		}
	},
	{
		name: "payzone_value",
		description: "Value an interest from its evaluation inputs: Low/Base/High present values at 0-40%, the bid range, the tornado and the price cases. Returns a summary and any problems with the inputs.",
		inputSchema: {
			type: "object",
			properties: { inputs: INPUTS_SCHEMA },
			required: ["inputs"],
			additionalProperties: false
		}
	},
	{
		name: "payzone_save",
		description: "Write the evaluation file (.payzone.json, opens as the live dashboard in AIsopach PayZone), the memo (.html) and the workbook (.xlsx) into a folder.",
		inputSchema: {
			type: "object",
			properties: {
				inputs: INPUTS_SCHEMA,
				folder: {
					type: "string",
					description: "Folder to write into, e.g. the data room's own folder."
				}
			},
			required: ["inputs", "folder"],
			additionalProperties: false
		}
	}
];
var PROMPTS = [{
	name: "evaluate_data_room",
	description: "Evaluate the data room in a folder for a bid, the PayZone way.",
	arguments: [{
		name: "folder",
		description: "The data room folder",
		required: true
	}]
}];
function summary(inputs) {
	const ev = evaluate(inputs);
	const lines = [
		`# ${inputs.title}`,
		"",
		lede(ev),
		""
	];
	lines.push("| Scenario | Yr 1 cash | Life cash | Life (mo) | PV10 | PV15 | PV20 | PV25 |", "|---|---|---|---|---|---|---|---|");
	for (const s of ev.scenarios) lines.push(`| ${s.scenario} | ${usd(s.yr1)} | ${usd(s.life)} | ${s.lifeMonths} | ${usd(s.pv[.1] ?? 0)} | ${usd(s.pv[.15] ?? 0)} | ${usd(s.pv[.2] ?? 0)} | ${usd(s.pv[.25] ?? 0)} |`);
	lines.push("", `Indicated bid range ${usd(ev.bid.low)} to ${usd(ev.bid.high)}, walk away above ${usd(ev.bid.walkAway)}${ev.bid.computed ? " (default: Base PV25 to PV15, walk away at Base PV10)" : ""}.`);
	lines.push("", "Tornado on Base PV10 (low / high):");
	for (const t of ev.tornado.slice(0, 6)) lines.push(`- ${t.name}: ${usd(t.lo)} / ${usd(t.hi)} (swing ${usd(t.swing)})`);
	lines.push("", "Price cases (Base volumes), PV10:");
	for (const p of ev.priceCases) lines.push(`- ${p.name}: ${usd(p.pv10)}, life ${p.life} months`);
	if (ev.trailingAnnual) lines.push("", `Recent checks annualised: ${usd(ev.trailingAnnual)}.`);
	lines.push("", `Notice: ${DISCLAIMER_SHORT}`);
	return lines.join("\n");
}
function asInputs(raw) {
	let v = raw;
	if (typeof v === "string") try {
		v = JSON.parse(v);
	} catch {
		return { problem: "The inputs are not valid JSON." };
	}
	const bad = problems(v);
	if (bad.length) return { problem: `Fix these and call again: ${bad.join(" ")}` };
	return { inputs: {
		horizon: 300,
		...v,
		version: 1
	} };
}
var text = (t, isError = false) => ({
	content: [{
		type: "text",
		text: t
	}],
	...isError ? { isError } : {}
});
function callTool(name, args) {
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
			[join(folder, `${stem}_Evaluation.html`), memoHtml(ev, (/* @__PURE__ */ new Date()).toISOString().slice(0, 10))],
			[join(folder, `${stem}_Valuation.xlsx`), xlsx(workbookSheets(ev))]
		];
		for (const [p, body] of out) writeFileSync(p, body);
		return text(`Wrote:\n${out.map(([p]) => `- ${p}`).join("\n")}\n\nOpen the .payzone.json file in AIsopach > PayZone > "Open a file" for the live dashboard.\n\nNotice: ${DISCLAIMER_SHORT}`);
	}
	return text(`No tool named ${name}.`, true);
}
function handle(msg) {
	const reply = (result) => ({
		jsonrpc: "2.0",
		id: msg.id,
		result
	});
	const fail = (code, message) => ({
		jsonrpc: "2.0",
		id: msg.id,
		error: {
			code,
			message
		}
	});
	const p = msg.params ?? {};
	switch (msg.method) {
		case "initialize": return reply({
			protocolVersion: typeof p.protocolVersion === "string" ? p.protocolVersion : "2025-06-18",
			capabilities: {
				tools: {},
				prompts: {}
			},
			serverInfo: {
				name: "payzone",
				title: "AIsopach PayZone",
				version: VERSION
			},
			instructions: "Call payzone_method before evaluating a data room. All numbers come from payzone_value; never compute present values yourself."
		});
		case "ping": return reply({});
		case "tools/list": return reply({ tools: TOOLS });
		case "tools/call": try {
			return reply(callTool(String(p.name), p.arguments ?? {}));
		} catch (e) {
			return reply(text(`PayZone failed: ${e instanceof Error ? e.message : String(e)}`, true));
		}
		case "prompts/list": return reply({ prompts: PROMPTS });
		case "prompts/get": {
			const folder = String(p.arguments?.folder ?? "this folder");
			return reply({
				description: PROMPTS[0].description,
				messages: [{
					role: "user",
					content: {
						type: "text",
						text: `Use PayZone to evaluate the data room in ${folder} for a bid. Call payzone_method first, then follow it, and save the results into ${folder}.`
					}
				}]
			});
		}
		default:
			if (msg.id === void 0) return null;
			return fail(-32601, `Method not found: ${msg.method}`);
	}
}
if (Number(process.versions.node.split(".")[0]) < 24) process.stderr.write(`PayZone needs Node.js 24 or later; this is ${process.version}.\n`);
if (process.argv[1] && /payzone-mcp\.(m?js|ts)$/.test(process.argv[1]) && !process.env.PAYZONE_MCP_NO_MAIN) createInterface({ input: process.stdin }).on("line", (line) => {
	if (!line.trim()) return;
	let msg;
	try {
		msg = JSON.parse(line);
	} catch {
		process.stdout.write(`${JSON.stringify({
			jsonrpc: "2.0",
			id: null,
			error: {
				code: -32700,
				message: "Parse error"
			}
		})}\n`);
		return;
	}
	const out = handle(msg);
	if (out) process.stdout.write(`${JSON.stringify(out)}\n`);
});
export { callTool, handle };
