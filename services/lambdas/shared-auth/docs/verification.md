# Authentication verification — 2026-10-28

v0.1.5 passed the five required live flows on `shared-tools-temp` in Darice account `486553676298`, region `us-east-2`. Real Mailgun delivery and real deployed ARM64 Rust handlers were used. Workspace remained read-only and no other auth session was contacted.

## v0.1.7 directory mapping — reviewed and teardown verified

The candidate at `d6cc1f7` changes only the consumer directory binding/reader and
related configuration, fixtures and evidence. Workspace defaults preserve
`clientId={id}`/`businessName`, and legacy project `resources.clientTable` inputs
normalize to that mapping. Platform uses `pk=CLIENT#{id}`, `sk=ACCOUNT#PROFILE`,
and `data.displayName`. Unit tests cover both physical shapes, mapping-field
validation, and missing/non-string/blank nested names with visible failure.

Local checks: 62 Rust with AWS features (55 default), 34 Python, nine UI and six
Setup tests: 111 in the full configuration. All three ARM64 artifacts built.
The one disposable pool `us-east-2_qrwg6eY8t` passed consumer apply/verify and all
five authenticated flows, 62 record/audit comparisons, role/stream checks and
both delivered-brand sender checks. Of 64 tracked public HTTPS requests, the
`/auth/destinations` proof returned “Shared Tools acceptance fixture” from the
actual `shared-tools-temp-Platform-Client` composite-key nested profile. The
physical schema, stored nested name and GetItem-only API role were read back.

CloudFront's first bounded wait timed out; an idempotent retry reused the same
resources and distribution and completed. No teardown or second stand-up occurred.
The reviewer checked the retained stack and approved teardown/tagging in
Orchestration commit `39adabc`. After Christian relayed the go, normal cleanup
lifted pool deletion protection and removed the pool plus all 32 supporting resources.
Independent readbacks verify every recorded resource absent, including
`shared-tools-temp-Platform-Client`. The Auxilar parent zone and reused Mailgun
secret remain. The release has the exact tested deployable fingerprint; only
release metadata and evidence changed after `d6cc1f7`.

[Teardown readback](evidence/2026-10-28-v0.1.7-teardown.json).

[Acceptance evidence](evidence/2026-10-28-v0.1.7-acceptance.json) and
[retained resource inventory](evidence/2026-10-28-v0.1.7-review-inventory.json).

## Source records first

`fixtures/workspace/records.json` contains 33 synthetic source-derived record cases.
Source paths, commit/hashes and applicable DynamoDB expressions are preserved in
`sources.json`. Complete item comparisons cover the flat contracts, optional-field
absence and source TTLs; the passkey hash and configured APP-role addition are the
only explicitly transformed record expectations.

Record generation and actual repository-operation replay are tested separately.
The replay evaluates document updates but does **not** implement DynamoDB's condition
engine. Exact reference expressions and explicit conditional failures are checked
locally; real conditional execution is a required live-table check.

## v0.1.5 pre-release review

Cross-client RP/apex domains now reject equality and either subdomain direction.
The regressions fail on the old validators and pass in both configuration orders.
The consumer endpoint resolves the intended application from Origin and
`x-auth-application`, requires that header for a multi-application portal, and
requires the intended application to equal the verified token. Its missing/wrong
header regression fails under the previous token-selected routing.

One fresh stack, pool `us-east-2_dNoSGgXwA`, passed the full authenticated cohort,
consumer apply/verify and final readback. Both delivered senders matched their brands.
The unlisted-subdomain signed passkey, A→B→A token refusal, consumer stale-token and
missing/wrong-header refusals passed. The 62 complete record/audit comparisons and
six membership stream transitions matched; every selection write had a fresh id.
There were 63 tracked public HTTPS requests, plus the two live browser branding checks.

The reviewer verified the retained stack read-only and approved teardown/tagging in
Orchestration commit `9186c52`. After Christian relayed that go, normal cleanup lifted
the pool's ACTIVE deletion protection and removed the pool plus all 32 supporting
resources. The script verified absence of the module and consumer resources; the
parent Auxilar DNS zone and reused Mailgun secret remain. No deployable source changed
after live acceptance: the final fingerprint remains `cbca0ed8da58f0be665e53dfb180c9c47cb4ac0bd1d5a35a77a39aaa7923d6ac`.

See the [acceptance evidence](evidence/2026-10-28-v0.1.5-acceptance.json),
[reviewed resource inventory](evidence/2026-10-28-v0.1.5-review-inventory.json), and
[teardown readback](evidence/2026-10-28-v0.1.5-teardown.json).

## Earlier v0.1.5 aborted attempt

The four requested fixes are implemented. The ordinary consumer `deploy.py apply`
and `verify` both passed on Darice pool `us-east-2_I25oubrYa`, using the same source
fingerprint as the native build. Configure-time vendor, RP/apex and sender
collisions were refused. The deployed API accepted an unlisted apex subdomain,
refused an outside-apex origin, and required authentication for the consumer check.

Authenticated acceptance for that earlier attempt was unverified because fresh human
verification codes were unavailable. This includes the signed live passkey ceremony, A→B→A and stale
consumer-token proofs, and the full v0.1.4 cohort. No tag was created for that attempt. The disposable pool and all 32 supporting resources were removed; absence readback
passed. Cleanup is explicitly marked abandoned acceptance. See the
[teardown readback](evidence/2026-10-28-v0.1.5-aborted-teardown.json).
See the [local result](evidence/2026-10-28-v0.1.5-local.json) and
[partial live evidence](evidence/2026-10-28-v0.1.5-aborted-acceptance.json).

## v0.1.5 regression coverage

Four behavioral regressions cover cross-client brand collisions, unlisted-apex
passkey registration/sign-in, permanent A→B→A token revocation, and the supported
consumer selection guard. Temporarily disabling each fix makes its regression fail.
The flat-challenge and Cognito-trigger tests also use an unlisted subdomain, and
outside-apex signed assertions remain rejected. No UI behavior changed.

## Local result

Current checks passed: 59 Rust tests with `--features=aws` (52 with default features) on the pinned rustup toolchain, 31 synthetic
Python deployment/configuration tests, nine TypeScript client tests and four Setup
tests. All three current bootstraps built as Linux ARM64 ELF64. A structural zip
smoke check confirmed only `bootstrap`, `config/auth.json` and `config/jwks.json`,
with matching binary hashes and the expected JWKS path; it used synthetic inputs,
not a real pool configuration. The retained build receipt is `.deployment/build.json`.

## Rust flows

The local suite exercises:

- Native Cognito verified-email alias lookup and both-inbox delivery/update/propagation,
  including alias-conflict rollback without changing contact copies or adding email-owner rows.
- Source membership audit fixtures, support-authorization validation, admin-created
  correction manifests and membership/audit transaction composition.
- Real ES256/RS256 registration and signed assertions, including reconstruction of
  crypto state from a persisted flat challenge, strict passkey metadata and one-use
  challenge behavior.
- Current grant/AVP checks, removed membership rejection on refresh, app provisioning,
  independent client grants, application-role preservation and the bootstrap boundary.
- Mailgun secret/protocol handling, shared message generation, SES SDK input, provider
  configuration closure, origin checks and the Python-to-Rust runtime-config fixture.
- Native Cognito create/confirm and V2 self-service-scope suppression, plus bound
  token-exchange records and replay/error transport behavior.

Every Lambda entrypoint is thin and Rust. The build requires `provided.al2023`,
`arm64`, cargo-lambda, the installed pinned rustup toolchain and Linux ARM64 ELF64
readback. Zips contain only the bootstrap and private configuration/JWKS JSON.
No Node runtime or reference repository code is packaged in Lambda artifacts.

## Deployment and embedded UI

Synthetic deployment checks exercise table protections and reruns, pool/client
boundaries, AVP policy reconciliation (including a shared explicit store), provider
selection, native Lambda reconciliation and foreign-resource refusal. The scoped component deployment and rerun/readback passed. Public API Gateway/CDN/DNS deployment was outside this temporary target and remains live-unverified.

The TypeScript client tests cover OTP session transport, current-token selection and
refresh, failed responses, and selection mismatch rejection. Setup tests build the
actual generated portal with the real profile/passkey/user callbacks. They also
prove that untagged or real-pool-unverified Authentication cannot be installed.

A local browser smoke test mounted the custom elements, completed synthetic OTP
sign-in and advanced through current-inbox/new-inbox verification to “Email updated.”
The screenshot is in `.deployment/ui-smoke.png`; its API responses were synthetic.
This does not establish a real Cognito session or real email delivery.

## v0.1.4 — consumer deploy, combined portal and brands

Final fingerprint: `f8850235673a07a5135bb76a26a546ef0cee38cf615e09f447e1a04bead6c767`.
Consumer deploy.py apply and separate verify passed on the disposable pool
us-east-2_fd4EyPbZw in Darice account 486553676298, us-east-2. Real hosting used
one.test.auxilar.com and two.test.auxilar.com, with auth.test.auxilar.com as the
public API viewer and api.test.auxilar.com as its protected API Gateway origin.
Both live browser pages rendered their own brand title and login presentation.

Brand One hosted Admin Portal and Client Portal with separate APP grants, roles
and AVP stores under one Cognito app client and one sign-in. Live switching of both
application and company issued new tokens, immediately refused earlier-context
access tokens, and retained the login. The client application did not inherit the
admin application's APP roles; its own CLIENT roles continued to work. The same
selection key was replaced, with applicationId recorded and signed into tokens.

Both brand logins delivered from their configured sender. Mailgun delivered-event
From headers were correlated to the login phase timestamps; codes and message bodies
are omitted from evidence. Brand Two required fresh sign-in and minted its vendor;
Brand One's token and registered passkey were refused there. Unknown origins and
cross-vendor company choices were refused. Moving brands calls sign-out before
navigation, as checked by the client transport suite.

All five baseline flows passed: OTP login, signed passkey registration/sign-in,
selection/refresh and delivered two-inbox email change. 52 flow-record comparisons
and ten membership audit comparisons matched all 33 source-derived cases. Support
actors use admin-portal:<sub> in audit, membership provenance and correction manifests.
Support creation exercised the observed APP-grant branch and retained its roles;
local conflict coverage proves a changed grant aborts the membership/audit transaction.
Unsafe quote/backslash email inputs returned refusal before the Cognito filter.

The NEW_AND_OLD_IMAGES stream captured six membership transitions, the initial
selection and three application/company replacements. The consuming audit processor
remains responsible for attachment; the published descriptor skips SELECTION# as
Workspace does. Ten additional same-token APP/CLIENT role checks passed and restored
fixture roles without changing selection or grant provenance.

Local results: 53 Rust with AWS features (49 default), 29 Python, 9 UI, 4 Setup:
95 tests, all passing. The generated combined portal built. All three bootstraps
are Linux ARM64 ELF64 on the pinned compiler. The consumer path also exposed and
fixed fresh-table PITR readiness, DNS canonical-name replay and malformed trigger
ARN gaps that component-only acceptance had missed; no protection was relaxed.

Normal teardown verified the pool and all owned module/consumer targets absent:
Lambda functions and roles, four tables, three AVP stores, origin secret, logs,
CloudFront distribution/OAC/policies, private static bucket, HTTP API/custom domain,
two certificates and temporary DNS records. The parent Auxilar zone, reused Mailgun
secret and production resources were retained. Private codes, sessions, tokens and
the software authenticator key were removed. Evidence: [acceptance](evidence/2026-10-28-v0.1.4-acceptance.json)
and [teardown](evidence/2026-10-28-v0.1.4-teardown.json).

Public HTTPS hosting and software ES256 ceremonies were verified. A physical
browser authenticator and live SES delivery remain unverified; live email used
Mailgun. The explicitly accepted simultaneous email-change race adds no lock row;
ambiguous ownership still fails closed at login.

## v0.1.3 — email aliases and Workspace membership audit

Final module fingerprint: `53a3a258c1f890f6e710eaeb45c00f3d2db97a4e9950ace3873d67da1527c050`.
All five flows passed on pool `us-east-2_3SkTj0tWU` using the final ARM64 build:
OTP login, passkey registration, passkey sign-in, client selection/refresh and
delivered two-inbox email change. Native readback confirmed the changed email
remained verified; PROFILE and CLIENT# copies followed Cognito acceptance.

Live checks proved native duplicate-create refusal and owned-address-change
refusal with the original owner retaining its verified alias. The refused change
reverted the pending step and left contact copies untouched. The rejection phase
used a source-shaped already-verified pending fixture to isolate that boundary;
the ordinary email phases separately proved delivery and both code verifications.
The operator-only native duplicate-email fixture emulated the accepted simultaneous-
change result: login returned 409 and both native identities were restored. No lock
rows or additional identity namespace were introduced. Ownership disagreement or
multiple matches fail closed; the simultaneous-change race itself remains accepted.

All 33 source-derived fixture cases are retained. Eight snapshots matched 36 complete
flow records. Support USER_CREATE, PERMISSION_CHANGE and USER_DELETE, and client-event
USER_DELETE, matched ten audit-row comparisons. Client-local adds and role changes
wrote no extra logical event rows. The actual NEW_AND_OLD_IMAGES stream captured all
six support/client create, role-change and removal transitions. Deployment readback
published its ARN and processor descriptor (pk, email, clientId; SELECTION# skipped).
The consuming project's audit processor attaches to that stream; none was attached
by the temporary fixture stack.

Ten same-token portal checks passed: the app-role update preserved grant provenance;
app/client/app authorization stayed independent under Admin/Admin, Admin/Basic and
Basic/Admin; SELECTION stayed unchanged and fixture roles were restored.

Local verification: 48 Rust tests with `--features=aws` (45 default), 25 Python,
7 UI and 4 Setup tests, all passing: 84 in the full configuration. The generated
portal builds with the support-authorization dialog limited to application-admin
screens managing a target client's users. All three native artifacts use the
pinned Rust compiler and Linux ARM64 ELF64.

Normal successful-run teardown removed the pool and all 15 supporting targets,
with absence verified. The reused Mailgun secret, public hosting and DNS were
untouched. Private codes, tokens, login session and software authenticator key
were removed. Evidence: [acceptance](evidence/2026-10-27-v0.1.3-acceptance.json)
and [teardown](evidence/2026-10-27-v0.1.3-teardown.json).

The initial native-alias-only trial failed because AdminUpdateUserAttributes
transferred an owned alias. Christian then authorized the ownership checks above.
That first stack was separately removed and its failure remains preserved:
[first-trial evidence](evidence/2026-10-27-v0.1.3-failed-acceptance.json),
[first teardown](evidence/2026-10-27-v0.1.3-first-teardown.json).

Live ingress remains IAM Lambda Invoke with a software ES256 authenticator and
Mailgun. Public hosting, physical authenticators and live SES remain unverified.

## v0.1.2 — review S2–S5

The final module fingerprint is
`66ed9e0a1689c17b5fce17db2f28dab8032ed7632b8e4a97a19bf6cbf2f100c9`.
All five required live flows passed on `us-east-2_wDvMFKH4V`, with eight snapshots,
36 complete Workspace record comparisons and zero unexpected differences. Nine
same-token app/client/app requests retained SELECTION and independently enforced
roles. One additional PUT through the deployed app-role endpoint preserved the
complete original APP# row, including grantedAt and grantedBy.

Only S2–S5 changed: the dead Mailgun implementation/export and its four tests were
removed; Accounting's sender retains HTTPS-only/no redirects, a five-second
connect timeout, the existing stricter five-second total timeout and tracking off.
Explicit `cleanup --abandon` removes only the acceptance-success gate; wrong
account/owner and foreign-tag preflight still refuse deletion. APP-role mutation
is a conditional roles-only update, with a regression for provenance preservation
and a missing target grant. The Workspace inventory now cites d19a2cbb.
R1 and R2 and the four approved Workspace differences are unchanged.

Local results: 41 Rust tests with `--features aws` (38 without), 25 Python,
6 UI and 4 Setup tests, all passing: 76 tests in the full configuration. This is
four fewer dead-Mailgun tests, one added role-update regression and two added
abandon regressions compared with v0.1.1. The Rust build uses the pinned compiler
and all three native artifacts are Linux ARM64 ELF64.

The normal successful-run cleanup removed the pool and all 15 supporting targets.
Pool, functions, roles, four tables, policy store, origin secret and log groups
were verified absent; Accounting's Mailgun secret stayed untouched. See the
[acceptance receipt](evidence/2026-10-27-v0.1.2-acceptance.json) and
[teardown readback](evidence/2026-10-27-v0.1.2-teardown.json).
`authentication-v0.1.2` binds this exact tested fingerprint; no deployable source
changed after acceptance.

Live ingress remains IAM Lambda Invoke with software ES256 authentication and
Mailgun delivery from verification@auxilar.com. Public hosting, physical browser
authenticators and live SES delivery remain unverified.

## v0.1.1 live gate (historical)

The complete component acceptance ran against final module fingerprint
`461b974abd08d2c37b0de302620be0d7240acd801007d74e74c63017fdf0b552`,
including the application/client authorization correction and Workspace email
presentation. All five flows passed on pool `us-east-2_pGL6nHF42`: OTP login,
passkey registration, passkey sign-in, client selection/refresh and both-inbox
email change. Eight snapshots matched 36 complete Workspace record comparisons
with zero unexpected differences. Cognito retained only sub, and the issued
access token could not update its email attribute.

Nine additional requests exercised app→client→app navigation with the same
Cognito access token and an existing selected client. Admin/Admin returned
200/200/200, Admin/Basic returned 200/403/200, and Basic/Admin returned 403/200/403.
The exact SELECTION row stayed unchanged after every request; fixture role
changes were restored. These requests used the deployed Rust API and real AVP
together, covering the authorization correction that the initial release had
only checked separately.

Verification emails use the exact Workspace template compiled into Rust and
shared by SES/Mailgun. Complete subject/text/HTML fixture comparisons pass, all
three delivered verification steps succeeded through Mailgun, and Christian
confirmed the delivered presentation. Provenance: [verification-email.md](verification-email.md).

The final pool, four tables, three functions and roles, policy store, origin
secret and log groups were removed, and the script verified their absence.
The reused Mailgun sending secret was untouched. Final evidence:
[email-format acceptance](evidence/2026-10-27-email-format-acceptance.json).
`authentication-v0.1.1` packages this exact tested module fingerprint.

The selected live provider was Mailgun, with sender `verification@auxilar.com`.
Passkeys used a software ES256 authenticator. Ingress was IAM Lambda Invoke with
virtual edge/RP fixtures. Public hosting, a physical authenticator ceremony and
live SES delivery remain unverified.

The original `authentication-v0.1.0` runtime was also fully rerun before the
email-format change: [final authorization evidence](evidence/2026-10-27-final-authorization-acceptance.json).
The original baseline and its focused follow-up remain historical evidence;
they are not used as a substitute for final-build live acceptance.

## Acceptance procedure for future releases

The user must name the Shared-Tools development pool and supply/resolve its concrete
account, table, domain, provider/sender and policy-store configuration. Only then may
the prepared apply script run against that target. On one real pool/table, verify
OTP login, passkey registration and sign-in, login-bound selection and email change,
including actual record diffs, native Cognito attributes, provider delivery and AVP
results. Verify deployment rerun/readback on that same scope.

For a new unverified revision, keep `release-status.json` unready and untagged until those checks succeed. Record
actual source/account/pool/table evidence before tagging `authentication-vX.Y.Z`.
Setup's consumer manifest then records the immutable release commit/fingerprint.
Accounting and ConnectedMindPlatform adoption are subsequent work and remain stopped.

Setup requires the final module fingerprint to equal the fingerprint tested on
the real pool. The prior exception accepting a source change with focused
Rust/TypeScript/AVP checks has been removed. Its regression test now rejects that
case. No deployable module source was changed after final-build acceptance.
