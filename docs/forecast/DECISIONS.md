# Decisions: AIsopach Forecast

Ryan Messer's decisions for the forecasting product, in his words where he gave them. Append, newest at the
bottom. Open questions sit at the end until he answers them.

## 2026-12-16: The product (voice call)

- "I want to use the AIsopach website as a new tool. I want to take the forecast work that you did when you
  built Fifth Meridian, pull that out and make it its own standalone application. I want it to be better than
  [the incumbent desktop tools]."
- "The only thing that we're going to pull from Fifth Meridian is the forecasting tools part of the app."
- "I want people to be able to just dump files. Everything at once: Excel files, PDFs, Word documents, PHZ
  files, Aries files, etc."
- "I want this app to be built on the same platform and framework and security that we built Fifth Meridian on."
- "I want people to be able to just log on to the website, pay the $199, and have a license and access to use
  it. And if there's a cost to use the AI, then we need to obviously charge them a bit to use that feature."
- "I want it to be a full resource evaluation tool to give people P1, P2, P3, contingent reserves, all
  categories, with a dashboard."
- Asked whether SEC and SPE-PRMS reporting should both be built in as switchable modes: "Absolutely."

## 2026-12-17

- Build it in the aisopach repo: "Yes, build it in the repo." The marketing page stays at the root; the app
  lives beside it and the Pages workflow publishes only the page's own files.
- Pricing (licence term, seat model, AI charges) is settled later: "We can get to the pricing later." The
  licence model stays configurable until then.

- The app lives at `app.aisopach.com`: "app.aisopach.com is fine" (2026-12-17).

- Sign-in: reuse Christian Lehinger's Authentication module, as Fifth Meridian runs it (decision card, 2026-12-17),
  which confirms his written licence covers AIsopach Forecast.

- Customers in order: operators first, then mineral and production buyers, then banks. Canada (NI 51-101) and
  international users are in scope from the start, not later.
- Operator phase approved ("Yes, sir. Do it."): put the engine's existing tools on screen first (scenarios,
  Monte Carlo and the tornado, type curves, grouping), keep the screens very easy, and build metric units and
  multiple currencies into the data model now. One PR per phase, nothing merged or deployed.

- Buyers phase started on Ryan's "What's next? Go ahead and start building." (voice, 2026-12-17): mineral and
  production buyer features as PR 5 on PR 4, nothing merged or deployed.

- Banks phase started on Ryan's "Yeah, go ahead and start it if you can." (voice, 2026-12-18), as PR 6 on PR 5.
  After it, a full UI/UX design pass across the app as its own PR ("Yep, that works.").
- Default bank terms until a lender's letter says otherwise: $60 oil and $3.00 gas flat, costs flat, PV9,
  PDP 100%, PDNP 50%, PUD 25%, probable and possible 0%, 60% advance. All editable on the Banks screen.

### How units and currency work (operator phase)

- The engine, the stored book and every API keep barrels, mcf and US dollars. Units (field or metric: m³,
  e³m³, GJ, m³OE) and the currency (with the evaluator's own rate per US dollar) are a display setting on the
  book; prices and costs are typed in the evaluator's units and converted on entry. Switching never changes a
  result. Exchange rates are entered by hand, not fetched.
- Still in field units: the decline-curve editor's qi (bbl/d, mcf/d). Canadian UWIs are accepted in the
  API/UWI field; full UWI validation and province royalty regimes come with the Canada work.

### Carried over from Fifth Meridian unless Ryan says otherwise

- Rust Lambdas behind API Gateway; DynamoDB (deletion protection + PITR); React + Vite app on S3 + CloudFront;
  Cognito through the shared Authentication module, UUID-only usernames; AVP per tenant; SSM for names and
  secrets; idempotent Bash deploy scripts, never CloudFormation; pay-per-use only, no VPC, no NAT.
- Ryan names every AWS resource before it is created. Nothing is deployed without his go.

### Working defaults (not yet confirmed by Ryan)

- Product name "AIsopach Forecast"; AWS resource prefix `ais-`.
- `api.aisopach.com` for the API; aisopach.com stays the marketing page.
- Same AWS account and region (us-east-2) as Fifth Meridian.
- AI usage charged from a prepaid credit balance rather than metered invoices.
- Self sign-up on (`AUTH_SELF_SIGNUP=on`): anyone may create an account, joining the company `AIsopachUsers` with
  the role Basic, then buys a licence. Each such person is a tenant of one (their `sub`); a company set up for a
  team shares `CO#<clientId>`. The API takes the tenant from the module's `custom:clientId`, and refuses a token
  whose `custom:applicationId` isn't `aisopach`.
- Claude assist runs on Claude Opus 5.5 (`claude-opus-5-5`) with the server-side refusal fallback on, low effort
  for column mapping and high for PDF/Word extraction. Every result is a proposal the evaluator applies or
  dismisses. AI stays off (`assist` absent from `/ais/config`) until Ryan sets its prices and markup; the
  Anthropic key is a SecureString he puts at `/ais/anthropic/api-key`.
- The module's step-up "stake" is a licence of one's own (`ais-Accounts`, `TenantId=<sub>`, `Key=LICENCE`).

## 2026-12-21: Bots connect to AIsopach (voice)

- People connect their own MCP client or bot "to run whatever reserves or whatever outputs or whatever reports they
  want". Ryan's Grok bot first, then everybody. Two commands, `search` and `execute`. "Everything should be done in
  Rust."
- MCP "2.0" is read as protocol revision 2026-07-28 (no handshake, no session) and "1.0" as every revision before it.
  The server answers both at one address.
- "We should not really be making decisions. That should be handed off to a decision engine." Read as: Cedar in Amazon
  Verified Permissions decides what a bot may do, the reserves engine does every number, and the server does neither.
- Sign-in is Christian Lehinger's OAuth for MCP clients (`authentication-v0.1.14`). It takes only bots registered in
  `deploy/shared-auth/oauth.json`; a bot nobody registered needs his module to accept client ID metadata documents.
- Bots read and run a person's own saved projects. They save nothing. Team projects are not included yet.
- Ryan confirmed the AWS names (`ais-mcp`, `ais-mcp-Role`, `alias/ais-auth-OAuthSigning`, `/ais/auth/oauth-config`)
  and the deploy: "Yes. Merge and deploy both." (voice, 2026-12-21).
- A PayZone-only plan does not open the bots' operations: they are Reserves features.

## Open questions

1. Licence: one-time, yearly or monthly; per user or per company. (Deferred by Ryan.)
2. AI pricing: prepaid credits (default) or metered billing; the markup over cost.
3. Who may sign up: anyone with a card, or an approval step first.
4. Native ARIES (.mdb/.accdb) and .phz readers: first release, or after launch with their CSV and
   Excel exports accepted first (the intake crate already recognises and holds the native files).
5. Confirm the working defaults above.
