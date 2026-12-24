# Deploying AIsopach Forecast

Idempotent Bash and the AWS CLI, the Fifth Meridian way: each script looks its resource up, creates it only if
missing and brings it to the desired state, so a second run changes nothing.

Every name is in [`names.env`](names.env). Ryan confirmed them on 2026-12-18 (open sign-up, AI off), so
`NAMES_CONFIRMED=yes`. Without `--apply` every script still only reads.

| Script | What it does |
|---|---|
| `00-build.sh` | CodeBuild `ais-build-Lambdas` (arm64 Amazon Linux 2023) builds the six Lambda zips from the current commit into `out/` |
| `01-tables.sh` | `ais-Accounts`: licences, the AI credit ledger, users. `ais-Corestake`: Corestake's records. On-demand, deletion protection, PITR |
| `02-storage.sh` | Upload bucket (private, encrypted, expiring, CORS for the app only) and the app's bucket |
| `03-ssm.sh` | `/ais/config` (no plan on sale, AI off, until pricing is settled); checks the Stripe and Anthropic keys Ryan puts |
| `04-iam.sh` | The API's role: its table, its upload prefix, its parameters, its logs, email to `ACCESS_REQUESTS_TO` only |
| `05-lambda.sh` | `ais-api`, `ais-assist` (Claude jobs, 5 min, at most 10 at once) and `ais-eval` (PayZone runs: the assist code, 15 min, at most 5 at once) from CodeBuild's zips (arm64) |
| `06-api.sh` | HTTP API, CORS for the app and the marketing page, the open routes (Stripe webhook, access request), then the JWT routes once the sign-in pool exists |
| `07-auth-stack.sh` | The sign-in module's tables, pool and client, policy store, origin secret, alarm topic, runtime configuration |
| `08-auth-lambdas.sh` | His three functions (repacked with their configuration), the pool's triggers, his API behind the origin check |

Run order for sign-in: 07, 08, 07 again (so the configuration names his API), 08 again (so the zips carry it), then 06.

| `09-certificates.sh` | ACM: `app.aisopach.com` (us-east-1, CloudFront); `api.` and `auth-origin.aisopach.com` (us-east-2) |
| `10-cdn.sh` | CloudFront `ais-cdn-App`: the app from its private bucket, `/auth/*` to the sign-in API with `x-auth-origin` |
| `11-dns.sh` | Custom domains for both APIs and the A/AAAA aliases; `aisopach.com` itself (GitHub Pages) is never touched |
| `12-app.sh` | Uploads a built `applications/app/dist` (with `VITE_API_BASE=https://api.aisopach.com`) to the app bucket and refreshes CloudFront |

`14-admin.sh` finds the sign-in account for `ADMIN_EMAIL` (names.env) and writes its Cognito sub into `/ais/config` as
`admins`: that account alone sees the Admin panel (prices, free licences, promo codes, subscribers). Sign up with that email first.

`15-payzone.sh` switches PayZone on: writes `payzone` into `/ais/config` ($49 a run, $2/$4 a well, AI cost x3, admins
not charged) and, if `assist` is absent, Claude Opus 5.5 with its prices at x3 (which also turns on the import
assistant). PayZone deploy order: 04, 00, 05, 06, 15, then 12. The MCP server people run in their own Claude is a
download the app serves (`/downloads/payzone-mcp.mjs`, built by `npm run build`); nothing for it in AWS.

`16-mcp.sh` makes the server people's own bots connect to (`https://api.aisopach.com/mcp`): the KMS key that signs a
bot's tokens, the list of bots (`shared-auth/oauth.json`), the function `ais-mcp` with its own read-only role, its routes
on the API, and the one CloudFront path a bot reads the sign-in from. It only plans until its names are confirmed
(`MCP_CONFIRMED` in names.env). Order: 00, 07 (the two bot policies), 16, 08 (puts bot sign-in into the module), then 12.
To add a bot: register it in `shared-auth/oauth.json` (and `applications/app/src/live/bots.ts`), then 16, 08 and 12. To
turn bot sign-in off for everyone, delete `/ais/auth/oauth-config` and run 08.
Return addresses, as published when registered (2026-12-21): Grok Bot runs on Cursor's cloud agents, so its address is on
[cursor.com](https://forum.cursor.com/t/179353); Grok on the web uses [grok.com](https://docs.x.com/x-ads-api/mcp) with
the client ID `grok`, no secret and the token method "none (PKCE only)"; Claude's is in
[its connector docs](https://claude.com/docs/connectors/building/authentication.md).

`17-guardduty.sh` turns on virus scanning of uploads: a GuardDuty Malware Protection for S3 plan on the uploads bucket
(prefix `tenants/`, results as the `GuardDutyMalwareScanStatus` tag) with its role `ais-guardduty-Scan-Role`, then
`payzone.scan = true` in `/ais/config`. PayZone then reads only files the scan passed and lists the rest as not read
(flagged, could not be checked, or not finished within `payzone.scanWaitS`, 120 s). Order: 04 (ais-eval may read the
tags), 00, 05, then 17.

### Stripe, once

1. Put the secret key: `aws ssm put-parameter --region us-east-2 --name /ais/stripe/secret-key --type SecureString --value 'sk_live_...'`
   (a restricted key needs write on Checkout Sessions, Products, Coupons and Promotion Codes, read on Subscriptions and Customers).
2. In Stripe, add a webhook endpoint `https://api.aisopach.com/v1/billing/webhook` for `checkout.session.completed`,
   `invoice.paid`, `customer.subscription.deleted` and `charge.refunded`, and put its signing secret at
   `/ais/stripe/webhook-secret` the same way.
3. In the app's Admin panel, set the monthly and annual prices. Licences go on sale the moment a price is saved.
4. Make promo codes in the Admin panel. Each is a Stripe coupon (100% off, repeating for N months, monthly plan only) with
   a promotion code people type on the Stripe checkout page. Nothing is charged and no card is asked for while it is free;
   when it ends Stripe asks for a card, and without one the subscription and the licence end.

Corestake (cap table, transfers, votes, messages to holders) keeps its records in its own table, `ais-Corestake`: companies,
holders' pages and their inbox, data rooms, sign-in codes and the back office desk. Stored files go in the uploads bucket
under `projects/users/`, which does not expire (and which the GuardDuty scan of `tenants/` does not cover). Order: 01 (the
table), 04 (ais-api may use it), 05, 06 (routes under `/v1/corestake`, and the open `/v1/holder`),
then 12. `HOLDER_MAIL=on` in `names.env` lets `ais-api` email addresses other than the site's
owner, from `SENDER_ADDRESS`; it needs SES out of its sandbox. To stop those emails set it to `off` and run 04 again: Corestake
then says which emails did not go, every message can still be printed as letters, and nobody can sign in at `/holder`, because
holders and data room guests sign in with a code sent by email.

Resolutions (Corestake, "Resolutions and filings") are signed through links emailed the same way and stopped by the same
`HOLDER_MAIL` setting. They open `/sign` in the app and answer on `/v1/holder`. To put them live: 05, 06 (the route
`POST /v1/corestake/{book}/sign`), then 12. No new table or permission is needed.

`13-ses.sh` creates the SES identity for aisopach.com (Easy DKIM in Route 53) and asks AWS for production access.
Run order: 00, 01-04, 07, 08, 07, 08, 09 (wait for ISSUED), 05, 06, 10, 11, 13, then 12 with the built app.

```bash
deploy/01-tables.sh            # plan: read-only, prints what would change
deploy/01-tables.sh --apply    # only once names.env is confirmed
```
