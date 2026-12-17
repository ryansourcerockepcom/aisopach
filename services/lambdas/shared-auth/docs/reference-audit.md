> Historical pre-port audit. Current implementation and verification are in [verification.md](verification.md); the canonical specification governs.

# Authentication reference audit

**Reference correction — October 26, 2026:** Christian selected ConnectedMindWorkspace, not ConnectedMindPlatform. The Platform-derived portions below are historical findings and do not define the target. Use [the Workspace record inventory](workspace-record-inventory.md). Existing table/index and Rust import parity remains unfinished.

Inspected October 25, 2026. The explicit human requirements are authoritative.

Current reference work uses direct repository inspection only. Christian revoked
permission to communicate with ConnectedMindPlatform chats. The historical
coordination below is not permission to resume it. The verified two-table layout
and exact code pointers are in [table-source-map.md](table-source-map.md).

## Reference boundaries

The active ConnectedMindPlatform owner confirmed in chat
`01a16da4-49e4-7de1-a916-d9fccea66e25` that no finished, conformant authentication
commit is available yet. Baseline `5683bcb0` and checkpoint `4b4c350c` do not establish
UUID/sub-only Cognito provisioning. That owner is correcting the shared identity
layer. This package must not label those existing paths as compliant.

- `infra/platform_identity.py` creates an email-required pool. It needs replacement
  configuration rather than literal reuse.
- `crates/cloud-auth/src/challenges.rs` reads Cognito email for OTP delivery; the
  reusable boundary must resolve delivery from the canonical Auth PROFILE.
- `crates/cloud-auth/src/email_change.rs` updates Cognito email attributes. The
  required boundary updates the verified Auth email binding and PROFILE instead.
- `crates/persistence/src/records.rs` uses MEMBER keys for some scopes; the required
  shared record model is PROFILE, APP# and independent CLIENT# memberships.
- `docs/implementation/next-auth-workflows.md` describes per-tab contexts, which
  differs from Christian's explicit login-bound tenant-selection requirement.
- Current Rust delivery is SES, not a reusable Mailgun implementation.
- Current Platform sign-in is integrated in one portal. It is not a finished
  independently deployable Authentication portal.

## Reusable candidates

Candidate source under ConnectedMindPlatform: `crates/cloud-auth/src/` modules
`passkey_crypto`, `passkey_registration`, `passkey_lifecycle`, `discovery`,
`identity`, `passwordless`, `self_credentials` and `profile`;
`crates/persistence/src/{passkeys,profile,email_change}.rs`; and
`apps/portal/src/{auth-api,auth-session,ProfilePanel,PasskeysPanel}.tsx` or `.ts`.
Trace each candidate's actual dependencies and tests before extraction.

Source passkeys and challenges live in the shared Auth table, including a global
credential lookup and a per-user listing. Private keys stay on authenticators.
Registration/authentication must preserve exact origin/RP/user ownership,
one-use challenges, expiry, counter checks and atomic optimistic credential updates.
Do not introduce a second independent identity store or a separate deployed
passkey table by assumption.

## Delivery boundary

The requested tool is named Authentication. A copied installation must include
its Rust runtime, portal/profile integration, contracts, locked build inputs,
project configuration and versioned idempotent deployment script. There must be
no runtime or deployment dependency on a ConnectedMind checkout. AWS account,
region, resource names, portal/RP domains, branding and Mailgun secret names are
project configuration. No cloud deployment has been authorized or performed by
this reference inspection.

## Cognito attribute-write boundary still to verify

An empty or omitted client WriteAttributes value is not evidence of deny-write
permissions. SDK authentication normally issues the
`aws.cognito.signin.user.admin` scope, which permits user attribute mutation.
The completed runtime/client configuration must demonstrate that a browser cannot
populate Cognito profile attributes directly. The upstream owner has been notified;
the first inspection did not select a feature plan or authorize deployment.

Christian subsequently selected Cognito Essentials with V2 suppression of the
self-attribute admin scope and confirmed that Cognito remains the login system.
The template therefore retains Cognito as authenticator and token issuer. This
selects the architecture; it does not authorize a live pool or tier change.

He also required passwordless-only user access and the internal Cognito provisioning
sequence of a complex temporary password followed by a different complex permanent
value. Those values must remain out of application records, logs and user messages.
The new Rust protocol and V2 handler are locally tested. Physical scope suppression
and rejection of direct Cognito attribute/password updates remain unverified.

Official sources: [SDK authentication](https://docs.aws.amazon.com/cognito/latest/developerguide/authentication-flows-public-server-side.html),
[attribute permissions](https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-settings-attributes.html),
and [token scope suppression](https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-lambda-pre-token-generation.html).
