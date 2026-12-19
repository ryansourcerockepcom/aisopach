# Deploying AIsopach Forecast

Idempotent Bash and the AWS CLI, the Fifth Meridian way: each script looks its resource up, creates it only if
missing and brings it to the desired state, so a second run changes nothing.

Every name is in [`names.env`](names.env). Ryan confirmed them on 2026-12-18 (open sign-up, AI off), so
`NAMES_CONFIRMED=yes`. Without `--apply` every script still only reads.

| Script | What it does |
|---|---|
| `00-build.sh` | CodeBuild `ais-build-Lambdas` (arm64 Amazon Linux 2023) builds the five Lambda zips from the current commit into `out/` |
| `01-tables.sh` | `ais-Accounts`: licences, the AI credit ledger, users. On-demand, deletion protection, PITR |
| `02-storage.sh` | Upload bucket (private, encrypted, expiring, CORS for the app only) and the app's bucket |
| `03-ssm.sh` | `/ais/config` (no plan on sale, AI off, until pricing is settled); checks the Stripe and Anthropic keys Ryan puts |
| `04-iam.sh` | The API's role: its table, its upload prefix, its parameters, its logs |
| `05-lambda.sh` | `ais-api` and `ais-assist` (Claude jobs, 5 min, at most 10 at once) from CodeBuild's zips (arm64) |
| `06-api.sh` | HTTP API, CORS for the app, the Stripe webhook route, then the JWT routes once the sign-in pool exists |
| `07-auth-stack.sh` | The sign-in module's tables, pool and client, policy store, origin secret, alarm topic, runtime configuration |
| `08-auth-lambdas.sh` | His three functions (repacked with their configuration), the pool's triggers, his API behind the origin check |

Run order for sign-in: 07, 08, 07 again (so the configuration names his API), 08 again (so the zips carry it), then 06.

| `09-certificates.sh` | ACM: `app.aisopach.com` (us-east-1, CloudFront); `api.` and `auth-origin.aisopach.com` (us-east-2) |
| `10-cdn.sh` | CloudFront `ais-cdn-App`: the app from its private bucket, `/auth/*` to the sign-in API with `x-auth-origin` |
| `11-dns.sh` | Custom domains for both APIs and the A/AAAA aliases; `aisopach.com` itself (GitHub Pages) is never touched |
| `12-app.sh` | Uploads a built `applications/app/dist` (with `VITE_API_BASE=https://api.aisopach.com`) to the app bucket and refreshes CloudFront |

`13-ses.sh` creates the SES identity for aisopach.com (Easy DKIM in Route 53) and asks AWS for production access.
Run order: 00, 01-04, 07, 08, 07, 08, 09 (wait for ISSUED), 05, 06, 10, 11, 13, then 12 with the built app.

```bash
deploy/01-tables.sh            # plan: read-only, prints what would change
deploy/01-tables.sh --apply    # only once names.env is confirmed
```
