# Upgrade to Authentication v0.1.8

The release retains opaque Cognito subject identity, PROFILE/APP/CLIENT records,
existing resource names and consumer-owned UI. Existing v0.1.7 checkouts and tags
remain immutable. Review the [contract correction](candidates/v0.1.8-cmp-bugfix.md),
[final acceptance](evidence/2026-10-30-v0.1.8-acceptance.json) and
[independent review](evidence/2026-10-30-v0.1.8-independent-review.md) before adoption.

## Consumer contract and configuration

Support membership calls must name an explicit `targetApplicationId` while the
token, Origin and `x-auth-application` continue to identify the selected actor
application. Include the target in the support GET query and mutation bodies;
mutations also require the existing typed support reason. Update the headless
client's final target argument and the profile-update support reason together
with the backend. Support adapters require the target id and client-role catalog.
Ordinary same-application calls refuse target fields.

Review the actor's `managedClientApplications`, target eligibility predicates and
the exact consumer client-directory binding. Actor and target must share the
configured Cognito client/vendor/origin group; category predicates must be
disjoint. Missing business facts fail rather than broadening admission. Existing
target APP grants and their provenance are preserved. Explicit missing-admission
repair is opt-in and does not authorize deleting old APP rows or migrating data.
Keep Rep/Trust disabled without its separately checked business bindings.

Normal apply reconciles existing Cognito challenge sessions to ten minutes.
Rejected/expired challenge answers return recovery HTTP 400; token/refresh 401
handling remains unchanged. LOGIN audit classification now uses Cognito's verified
custom challenge session, and PostAuthentication no longer duplicates that event.
SSM/Email and separate Audit processor adoption are not part of this upgrade.

## Upgrade the owned headless installation

Fetch the released tags, then prepare version-1 answers following
`Setup/authentication-upgrade.schema.json`: the consumer's absolute destination,
current branch, exact installed `fromReleaseCommit`, `sourceCommit` set to
`authentication-v0.1.8`, complete reviewed `authenticationConfig`, and exact
host-owned public extension keys (for example `["navigation"]`).

From the current Shared-Tools checkout:

```sh
node Setup/authentication-upgrade.mjs plan /absolute/upgrade-answers.json
node Setup/authentication-upgrade.mjs apply /absolute/upgrade-answers.json
```

Review the plan before apply. The tool verifies the newer tagged release's
readiness/live proof and existing owned bytes, preserves declared public extensions,
and retains previous installation/configuration provenance. It changes only the
owned headless installation and Authentication manifest entries. Do not delete or
rewrite provenance to bypass a conflict. See [Setup](../../Setup/README.md).

Rebind any host-owned temporary candidate SDK import to the installed released
client. Use the consumer's own authorized launcher, account guard and limiter to
build/apply/verify the exact released runtime and reviewed native configuration,
then build/publish its frontend. Setup itself does not deploy. Keep existing pool,
identity and application data; consumer writes/deployment require consumer authority.
The earlier source-bound CMP candidate approval is not an approval to apply any
arbitrary untagged source.

### Consume accepted native artifacts without installing dependencies

The existing normal `apply` path calls `deployment.artifacts.verify_build()`;
it does not implicitly run `build` or install dependencies. A consumer with a
no-install rule can use the three accepted ARM64 binaries and matching build
receipt instead of invoking `deploy.py build` (which runs `npm ci`). The
[artifact inventory](evidence/2026-10-30-v0.1.8-native-artifacts.json) binds the
native hashes and source fingerprint to the local handoff archive at
`Authentication/.deployment/releases/authentication-v0.1.8-native-arm64.tar.gz`.

Verify the archive SHA256 against that inventory, and inspect that it contains
only `Authentication/.deployment/build.json` and the three
`Authentication/runtime/target/lambda/<binary>/bootstrap` paths. In a separate
immutable `authentication-v0.1.8` source checkout, extract these four files into
their private/ignored locations, then from its `Authentication` directory run:

```sh
python3 -c 'from deployment.artifacts import verify_build; verify_build(); print("Source and native artifacts verified")'
```

This check requires exact source and native hashes; do not modify module source,
falsify a receipt, or reuse an earlier candidate receipt. Run normal apply/verify
with the consumer's reviewed configuration through its authorized launcher and
unchanged limiter. Apply creates fresh packages with that configuration and JWKS.
The native archive contains no deployed ZIP, runtime config, recipient input,
credentials or session state. Consumer frontend compilation still uses its own
approved dependencies and toolchain. The archive is a local handoff artifact,
not a claim that a public downloadable asset was published.

## Host-session behavior and Portal patch

Email-change finalization updates native identity and PROFILE but does not sign out
or refresh tokens automatically. The starter reloads PROFILE. Existing token email
claims remain until refresh or sign-in; authorization uses stable subject, canonical
selection and persisted roles. Workspace's admin host explicitly signs out after
`verify-new`. A consumer needing that experience must implement it in its host;
this release does not force a host-session policy change. Keep normal expired-session
handling, and retain any already verified consumer idle-session fix.

Portal `portal-starter-v0.1.3` is independently versioned. Hosts on v0.1.2 merge the
conditional inbox instruction from `Portal/preview/src/SignIn.tsx`, preserving their
design, callbacks and navigation. Hosts on v0.1.1 also retain/apply the v0.1.2
submitted-email resend correction; a masked challenge hint is display only.
Do not overwrite an equivalent local fix. See the
[Portal v0.1.3 notes](../../Setup/releases/portal-starter-v0.1.3.md).
