# aisopach.com

The public site for **AIsopach** — the subsurface and land intelligence engine behind the AI Reservoir
program. [Fifth Meridian Energy](https://fifthmeridian.ai) is the investment platform the engine feeds.

The site is the marketing page for everything AIsopach makes: AIsopach Forecast (the reserves and economics
app at app.aisopach.com), PayZone (AI asset evaluation), the MCP 2.0 connection for people's own AI assistants, and the engine. It is one scrolling page: a product
tour pinned to the scroll, layered parallax screenshots, the full feature list, the market case and the
gated access request. Nothing about the engine's method, training corpus or basins under work appears here.

## What's in here

```
index.html            the whole page — one file, semantic HTML
assets/css/site.css   one stylesheet, CSS custom properties, no framework
assets/js/site.js     ~60 lines: mobile nav + the access form
assets/img/           the mark, favicon and app icon (SVG, generated), background photos
assets/img/app/       interface screenshots: the app's demo project in its dark look, 1800 px JPEG
CNAME                 aisopach.com — used by GitHub Pages
robots.txt sitemap.xml
docs/DEPLOY.md        GitHub Pages and S3 + CloudFront, step by step
```

No build step, no dependencies, no npm. Open `index.html` in a browser and it renders. To serve it locally
with correct absolute paths:

```bash
python3 -m http.server 8080    # then open http://localhost:8080
```

## AIsopach Forecast

The repo also holds **AIsopach Forecast**, the resource-evaluation app (a reserves and economics tool) built from Fifth
Meridian's reserves engine. None of it is published by the Pages workflow, which ships only the files above.

```
applications/app/              React + Vite app: import, cases, decline fitting, SEC / PRMS dashboard
applications/app/src/engine/   TypeScript twin of the engine (browser previews, the behavioural spec)
services/lambdas/engine/       Rust engine: forecasts, economics, SEC / SPE-PRMS classification, dashboard
services/lambdas/intake/       Rust intake: tells every dropped file apart and reads what it can
docs/forecast/                 PLAN.md and DECISIONS.md
```

```bash
cd services/lambdas && cargo test --workspace
cd applications/app && pnpm install && pnpm test && pnpm dev   # the app at http://localhost:5173
```

## Brand

| | |
|---|---|
| Mark | Benzene ring with one lit atom (`assets/img/mark.svg`) |
| Wordmark | **Doto** 900, `AI` in phosphor green, `sopach` in near-white |
| Accent | Phosphor green `#34E27A` |
| Ground | Near-black `#04090A`, panels `#0A1416`, raised `#0F1E21` |
| Body / display | IBM Plex Sans 300–500 / Space Grotesk 600 |
| Numerals & labels | Doto 900 and IBM Plex Mono — the instrument-readout voice |

All colours live as custom properties in `:root` at the top of `site.css`. Fonts are served from
`assets/fonts/` (SIL OFL 1.1), and the app has its own copy in `applications/app/public/fonts/`, so a visit sends nothing to a font
service. Privacy, cookie, refund and accessibility wording: `applications/app/public/privacy.html` and `terms.html`.

The data visuals (isopach contours, log strip, chain of title, charts) are **inline SVG generated from
code**, not images — they scale, theme with the palette and cost nothing to load.

## Before this goes live

1. **Claims about our own results** (turnaround, savings, accuracy) go on the page only with a record that proves them. The
   24-hour runsheet and 70% land-cost figures were confirmed by Messer on 2026-12-26; keep the benchmark behind them on file.
2. **The access form** posts to `https://api.aisopach.com/v1/access` (`data-endpoint` on the `<form>`), which saves the
   request and emails it to `ACCESS_REQUESTS_TO` in `deploy/names.env`, with the visitor as Reply-To. Deploy the API
   (04, 00, 05, 06) before the page. If a send fails, the page shows the address in `data-fallback-email`.
3. **Check the mailbox** in `data-fallback-email` exists and is monitored — the page promises a 48-hour reply.
4. **Add an OG image.** `og:image` is intentionally absent; a 1200×630 PNG at `assets/img/og.png` plus one
   meta tag completes the social card.

## Sources

Every figure on the page is sourced in the footer. They are public, current as of September 2026, and worth
re-checking annually:

- 4.85M US wells drilled — Visualizing Energy, August 2023
- 624 / 434 / 137 billion barrels — McConnell & Li, University of Houston, September 2026
- ~770,000 marginal wells — EIA / IOGCC, via SPE *JPT*
- $500B upstream AI value, $25B→$35B annual spend — Rystad Energy, May 2026
- $500–650/day landman, $5B/yr ownership errors, 75% faster title — Enverus

## Deployment

See [`docs/DEPLOY.md`](docs/DEPLOY.md). Short version: push to `main` and the included GitHub Actions
workflow publishes to GitHub Pages, with `CNAME` pointing at `aisopach.com`. The same files drop into an S3
bucket behind CloudFront if you'd rather keep it on AWS beside the Fifth Meridian platform.

---

© 2026 AIsopach. Nothing in this repository is an offer to sell or a solicitation of an offer to buy any
security.
