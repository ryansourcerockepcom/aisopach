# Shared Authentication

Rust authentication endpoints and TypeScript controls embedded in the consuming
application. ConnectedMindWorkspace is the read-only behavior/record reference;
Accounting supplies the verified Rust crypto, sender, token and deployment seeds.
The complete instruction is the canonical Shared-Tools `authentication-spec.md` in
Orchestration. This build did not read or import ConnectedMindPlatform auth code or design; the existing passkey crypto was retained after comparison with Accounting.

Authentication v0.1.8 is released and deployment-ready. All five final-build live
flows, 52 complete record comparisons and independent retained-stack review passed
with no blocking findings. Christian approved cleanup and publication; the pool
and all 32 supporting development resources were removed and verified absent.
Private verification secrets were removed. The released module retains the exact
tested source fingerprint. See [acceptance](docs/evidence/2026-10-30-v0.1.8-acceptance.json),
[independent review](docs/evidence/2026-10-30-v0.1.8-independent-review.md),
[cleanup](docs/evidence/2026-10-30-v0.1.8-teardown.json) and
[consumer upgrade instructions](docs/upgrading-v0.1.8.md). Existing v0.1.7 tags and
checkouts remain immutable. Consumer deployment remains separately authorized.

v0.1.7's only runtime change is a configurable read-only client directory. Its
111 local tests and full live acceptance passed, including Platform-shaped
`pk`/`sk`/`data.displayName` records and GetItem-only IAM. The reviewer approved
teardown/tagging in Orchestration commit 39adabc. Normal cleanup removed the pool
and all 32 supporting resources, including the Platform-shaped directory; every
recorded resource was independently verified absent. Setup readiness is true with
the unchanged tested source fingerprint.
See the [v0.1.7 evidence](docs/evidence/2026-10-28-v0.1.7-acceptance.json).

v0.1.5 passed the ordinary consumer deploy.py apply/verify path and the full
authenticated acceptance through public HTTPS on one two-application, two-brand
stack. Non-overlapping brands, unlisted-subdomain passkeys, permanent A→B→A token
revocation, consumer header/scope enforcement and distinct delivered senders passed.
103 local tests and 62 complete record/audit comparisons passed. The reviewer
verified the retained stack and approved teardown in Orchestration commit 9186c52.
The pool and all 32 supporting resources were removed; absence was verified before
release. Setup readiness is true, with the unchanged tested source fingerprint.
See [verification](docs/verification.md).

## Records and flows

`runtime/src/workspace_records.rs`, `workspace_store.rs` and `flows.rs` implement
flat Workspace items: `USER#<Cognito sub>` with `PROFILE`, `APP#`, `CLIENT#`,
`PENDING_EMAIL_CHANGE`, `SELECTION#`; plus `CHALLENGE#` and `RESOLVE_ATTEMPT#`.
Passkeys use `PASSKEY#` plus the lowercase SHA-256 of the encoded credential ID's
UTF-8 bytes. Their raw `credentialId` remains an attribute. No person-ID namespace,
lookup rows, record-type field or data envelope is added.

The Auth user table has `credentialId-index` and `email-index` (`email` hash, `sk`
range). Login resolves a verified Cognito email alias and requires the native owner
and canonical PROFILE to agree. Creation sets the verified alias on an opaque UUID
user. Two-inbox email change checks Cognito and PROFILE ownership before updating;
refusal reverts the pending step. Contact copies follow native acceptance. No locks
or EMAIL# rows are added; ambiguous native/PROFILE ownership fails closed at login.
The existing V2 trigger continues to suppress the user self-service scope.

The Rust API supports OTP login, explicit passkey-to-OTP switching, discoverable
passkey sign-in, registration/list/removal, profile names, two-inbox email change
and recovery, application/company selection within one sign-in, refresh, sign-out and bound one-use
60-second token exchanges. Rep and Trust memberships use ordinary CLIENT#/APP#
records. Client and application user management reuses these same records.
Every role-protected operation reloads its current grant/membership and calls the
configured Verified Permissions store. Displayed role names confer no permission. Ending one’s own session uses verified Cognito identity even after application access is revoked.

The cryptographic adapter reconstructs the pinned Rust library's ceremony state
from Workspace's stored challenge and current public key. Its library-only state,
versions and user handle are not new DynamoDB attributes. Registration and signed
assertion round trips are exercised locally with real cryptographic keys.

`fixtures/workspace/` contains source-derived synthetic records captured before the
corresponding writers, source paths/hashes and DynamoDB expressions. Node source is
not packaged. Tests diff complete records, including absent optional attributes;
only the declared hash and application-role additions are transformed explicitly.

## Consumer selection check

A JWT's signature and expiry alone do not establish the current application/company.
Every consumer back end **must call** `POST /auth/validate-selection` before using a
selected token. Send `Authorization: Bearer <access token>`, `Origin` equal to the
portal origin, and an empty JSON object to the configured public Auth API. The
application is resolved from `Origin` plus `x-auth-application` and must equal the
application in the verified token. The `x-auth-application` header is required when
a portal hosts several applications; send the intended application ID.

A 200 response contains `{valid: true, sub, applicationId, clientId, vendor,
switchId}`; `clientId` is null for application-only selection. It verifies the JWT,
strongly reads the live selection, and checks current grant/membership and the
selected application's `ReadProfile` permission. A stale selection returns 403;
invalid tokens return 401. Fail closed on every non-200 response or unavailable
check. Authorize the consumer's business action separately using the returned
scope. Do not cache success across requests or trust the JWT alone.

The supported Rust interface is `Flows::validate_consumer_selection`; Rust consumers
must first verify the JWT and independently resolve the intended application
from Origin/header themselves. The module's own protected paths share
`Flows::validate_selection`. Each selection replacement has a fresh `switchId`,
carried as `custom:switchId` in both tokens, so A→B→A never revives the first A token.
Moving to another brand requires a new sign-in. Brands on different Cognito app
clients must have distinct vendors and sender identities, and non-overlapping
RP/apex domains (neither may equal or be a subdomain of the other); config
validation and cold start both refuse collisions. All WebAuthn paths apply the
same configured-origin or HTTPS apex/subdomain rule.

## Consumer client directory

`resources.clientDirectory` maps the consumer's existing directory table. The module
only issues strongly consistent GetItem reads; its IAM remains GetItem-only for this
table. It never creates or changes consumer directory records or copies them into Auth.

```json
"clientDirectory": {
  "tableName": "Platform-Client",
  "partitionKeyAttribute": "pk",
  "partitionKeyValueTemplate": "CLIENT#{id}",
  "sortKeyAttribute": "sk",
  "sortKeyValue": "ACCOUNT#PROFILE",
  "displayNamePath": "data.displayName"
}
```

Only `tableName` is required. The documented defaults are Workspace's
`partitionKeyAttribute: "clientId"`, `partitionKeyValueTemplate: "{id}"`, no sort key,
and `displayNamePath: "businessName"`. Legacy project configurations using
`resources.clientTable` normalize to those defaults; supplying both bindings fails.
The generated runtime configuration carries the normalized `clientDirectory` object.

Key attribute names use ASCII letters/underscore followed by letters, digits,
underscore or hyphen, with at most 255 characters. The partition template contains
exactly one `{id}` and no other brace placeholders; its UTF-8 size is at most 1024
bytes. Sort-key attribute and fixed value are configured together, the attribute
must differ from the partition key, and the fixed value is nonblank and at most
1024 UTF-8 bytes. The name path has at most 32 dot-separated map attributes and
1024 characters, with no list indexing. Missing, non-string or blank directory
names fail visibly. Table names retain the existing 3–255-character AWS-name rule.


## Email provider

`email.provider` is exactly `ses` or `mailgun`; there is no provider fallback.
Both use one Rust sender interface and the same subject, text/HTML template and
domain-bound OTP line. Code generation, expiry, attempts, resends and audit behavior
remain in the common flow layer.

Mailgun retains Accounting's secret parser, key validation and HTTPS request.
Configuration supplies a sender address, sending-key secret reference and US/EU API
region. SES uses the Rust AWS SDK and a configured sender address, with IAM scoped
to its verified email/domain identity. SES does not require Mailgun secrets.
Neither provider logs OTPs, secret values or full authentication events.

## Configuration and deployment

`project.example.json` is a closed, non-secret schema-v3 example. Fill in resource
names, application origins/callbacks, branding, the selected email provider,
Verified Permissions stores and explicit role maps. One or several applications
can share a configured policy store. Empty policy-store IDs request dedicated
owned stores; specified IDs must satisfy the deployer's ownership/schema checks.

The Auth-UserProfiles table publishes a `NEW_AND_OLD_IMAGES` stream ARN and its
`auditProcessor` descriptor in the deployment receipt. The consuming project attaches
its audit processor; selection records (`SELECTION#`) are skipped. No audit processor
is deployed by this module. Application administrators acting on a client use
`/auth/applications/clients/<clientId>/members` with Workspace supportAuthorization.
The server loads current APP roles and writes USER_CREATE, PERMISSION_CHANGE or
USER_DELETE with `admin-portal:<actor>` in the same membership transaction, into the
configured audit table. Client administrators use `/auth/clients/<clientId>/members`,
keep their selected-client boundary, give no reason and write client-event USER_DELETE
on removal; their adds and role changes are captured by the stream. Admin-created
memberships carry the correction manifest with empty previous roles; self-signup
record construction does not.

The module owns two protected Auth tables, its Cognito pool/clients, Rust Lambdas,
API and origin credential. Client business names and audit destinations are
consumer-owned table references; Auth does not create organization business data.
The deployer attaches uncached `/auth/*` behavior to the configured consuming
CloudFront distributions. It creates no separate authentication portal or bucket.
Both Auth tables require deletion protection and 35-day PITR; both use `ttl`.

The versioned entrypoint is `Authentication/deploy.py`:

```sh
python3 Authentication/deploy.py configure --config /absolute/new-project.json
python3 Authentication/deploy.py plan --config /absolute/project.json
python3 Authentication/deploy.py build
# Only after the user names the development pool and approves that target:
python3 Authentication/deploy.py apply --config /absolute/project.json --approved-development-pool EXACT_POOL_NAME
python3 Authentication/deploy.py verify --config /absolute/project.json
```

Build is local. It uses Accounting's declared rustup `stable` build path, the exact
installed versions in `build-toolchain.json`, `cargo lambda`, locked dependencies,
ARM64 ELF checks and deterministic bootstrap/config/JWKS zips. It does not install
or substitute a Rust toolchain. AWS actions require a concrete non-example target
and matching account identity. No infrastructure resource is replaced or adopted
silently; foreign names, incompatible schemas and unexpected bindings fail visibly.
The account guard remained enabled throughout the scoped disposable deployment. The temporary test registration is removed with cleanup.

For an empty application, `runtime/examples/bootstrap.rs` provides an operator-only
first-user initialization using the same silent UUID create/confirm protocol and
PROFILE/APP# writers. It has no HTTP route. Its private input must name the approved
pool ID and explicit configured roles; it checks the actual AWS account and refuses
a new root grant once the application is initialized. Do not run it without scoped
pool and first-user authorization. There is no public signup or password UI.

## Embedded UI and consumption

`ui/src` supplies `AuthClient` and reusable sign-in, profile, email-change, passkey
and client-selection custom elements. The React adapters bind the approved portal's
profile/passkey overlay and user-management controls to the real API.
See [UI usage](ui/README.md).

Setup's `authentication: shared` selection copies a verified
`authentication-vX.Y.Z` release and its locked source into the consumer, records
the exact commit and source fingerprint, validates the project's configuration,
and binds the embedded controls. It never deploys during project setup. Untagged
or live-unverified builds are rejected. Consumers configure resource inputs and
never edit the installed module. Accounting adoption and all other auth sessions
remain stopped until the Shared-Tools release exists.

A portal can host several applications under one Cognito app client and sign-in.
Configure the same `clientName` and identical brand/portal binding for those
applications. Each keeps its own APP# grant, role catalogs, permission maps and AVP
policy store. The selected application is recorded as applicationId on the existing
SELECTION# row and carried as custom:applicationId in tokens. Selecting a different
application/company checks its grant/membership, replaces that row, and refreshes
the same login. Every protected request checks the live application/company match,
so earlier access tokens are refused immediately. The dropdown is always available
when there is more than one choice. No new record family or feature toggle is added.

Schema v3 puts senderIdentity and loginBranding on each application brand binding.
The API resolves a brand from Origin against its configured rpId apex, maps its
Cognito client to vendor, and limits CLIENT# choices to matching vendor. Login UI,
verification sender and passkey RP are brand-specific. Different clientName groups
are separate portal logins; moving between brands signs out. Setup removes its
one-application rule and generates a combined application/company selector.

hosting.publicApiOrigin is the CloudFront viewer URL used by browser controls;
hosting.apiHostname is the protected API Gateway origin. A separate viewer origin
ensures browsers send Origin for GET as well as write requests. All hosting remains
inside the consuming project; there is no separate authentication portal.

## Local tests

Run `cargo test --manifest-path Authentication/runtime/Cargo.toml --locked --features aws`
for the full Rust suite: **53 tests**. Default features run **49 tests** and omit the AWS-gated SDK/provider tests.

For a failed or aborted acceptance run with a recorded stack receipt, use
`python3 Authentication/acceptance.py cleanup --abandon`. The explicit flag lifts
only the acceptance-success requirement; account, prefix, receipt ownership and
resource-tag preflight remain required before any deletion. Ordinary `cleanup`
still requires successful acceptance.

For an application-admin screen managing a particular client's users, wrap the
existing user screen in `AuthenticationUsersProvider scope="application"
clientId={targetClientId}`. The embedded support-authorization dialog appears only
for that screen's add, role-change and removal actions. `scope="selected-client"`
keeps the existing client-admin screen without a reason prompt. The exact reasons
are CLIENT_ADMIN_REQUEST, INITIAL_ACCOUNT_SETUP, ACCOUNT_RECOVERY and
SECURITY_RESPONSE; CLIENT_ADMIN_REQUEST requires the authorizer's name or title.
No browser-supplied actor or role establishes authority.
