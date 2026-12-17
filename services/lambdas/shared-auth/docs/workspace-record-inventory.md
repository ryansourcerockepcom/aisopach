# ConnectedMindWorkspace Auth record inventory

Authoritative reference selected by Christian on October 26, 2026:
`/Users/christianlehinger/Development/ConnectedMindWorkspace`, inspected at
`d19a2cbb51488750f871f0f7184a2f4016975fee`. ConnectedMindPlatform is not the
authoritative storage or behavior reference for this tool.

Workspace stores flat items in `Auth-UserProfiles`, identified by `pk`/`sk`.
The Platform `recordType`/`data` envelope must not be presented as Workspace's format.
The following is a source inventory, not a claim that Shared-Tools implements its writers.

| Family | Partition key | Sort key | Purpose |
|---|---|---|---|
| Profile | `USER#<sub>` | `PROFILE` | One person's names/contact information |
| Application access | `USER#<sub>` | `APP#<application>` | App admission/grant metadata |
| Client membership | `USER#<sub>` | `CLIENT#<clientId>` | Independent client membership and scoped roles |
| Passkey credential | `USER#<sub>` | `PASSKEY#<credentialId>` | Public key, counter, transports, device/backup metadata, label and RP |
| Pending email change | `USER#<sub>` | `PENDING_EMAIL_CHANGE` | Two-inbox verification and recovery state |
| Login-bound selection | `USER#<sub>` | `SELECTION#<appClientId>#<origin_jti>` | Client/rep/Trust selection for that login |
| WebAuthn ceremony | `CHALLENGE#<challengeId>` | `CHALLENGE` | One-use registration/authentication challenge, RP, origin, TTL |
| Discovery rate window | `RESOLVE_ATTEMPT#<credentialId>` | `WINDOW#<minute>` | Passkey discovery count and TTL |
| Sales membership | `USER#<sub>` | `REP_COMPANY#<companyId>` | Rep-company roles; application-specific |
| Trust membership | `USER#<sub>` | `TRUST_ORG#<organizationId>` | Trust-organization roles; application-specific |
| Publication authority | `USER#<sub>` | `AUTHZ#ManageTrustPublication` | Allowed/denied generation fence; application-specific |

## Direct source pointers

All paths below are relative to ConnectedMindWorkspace.

- Profile and pending email: `SharedPackages/shared-user-profiles/src/user-profiles-repository.ts`.
- App grants: `SharedPackages/shared-schemas/src/entities/auth.ts` and
  `services/lambdas/admin/LambdaAdminCreateAdminUser/src/index.mjs`.
- Client roles: `SharedPackages/shared-authorization/src/client-roles.ts` and
  `SharedPackages/shared-cognito/src/services.ts`.
- Passkeys: `SharedPackages/shared-passkey/src/credential-store.ts`. The sparse
  `credentialId-index` performs credential lookup; there is no Platform-style
  separate `CREDENTIAL#...` lookup row in this implementation.
- Challenges: `SharedPackages/shared-passkey/src/challenge-store.ts`; expiry is `ttl`.
- Selection: `SharedPackages/shared-services/src/auth-selection.ts`,
  `auth-trust-selection.ts`, and `shared-schemas/src/entities/auth-selection.ts`.
- Rate window: `services/lambdas/auth/LambdaAuthPasskeyDiscoverResolve/src/rate-limit.mjs`.
- Rep and Trust: `SharedPackages/shared-schemas/src/entities/sales-company-user.ts`,
  `trust.ts`, and `SharedPackages/shared-services/src/trust-member-service.ts`.
- Publication fence: `SharedPackages/shared-cognito/src/admin-publication-authority.ts`
  and `SharedPackages/shared-schemas/src/entities/admin-publication-authority.ts`.

The second table, `Auth-ExchangeCodes`, has a `code` partition key and `ttl` and
contains the one-use Cognito token exchange records; those are not Auth-UserProfiles items.

## Correction to the previous answer and implementation

The previously listed `AuthIdentity`, `IdentityBinding`, `AuthUsernameReference`,
`AuthEmailReference`, `AUTH-OTP#`, `AUTH-LOGIN#`, `EMAIL_CHANGE#` completion rows,
`CREDENTIAL#` rows and `PASSKEY-CHALLENGE#` rows came from ConnectedMindPlatform.
They must not be described as this Workspace inventory.

Shared-Tools has table definitions and some Rust components, but no composed
DynamoDB record writers. Its existing `membership-by-context` index and `expiresAt`
Auth TTL definition were taken from Platform and require replacement/reconciliation
against Workspace. The port must use actual Workspace writer/query contracts,
including its passkey lookup index, rather than rename Platform types.

Christian's explicit requirements still govern intentional adaptations: Rust
Lambdas, Cognito UUID/sub-only user data, Cognito Essentials/V2 scope removal,
OTP/passkey-only sign-in, internal silent create/confirm initialization, Mailgun,
isolated resources, PITR/deletion protection and idempotent deployment. Any
Workspace path that conflicts with those requirements must be identified and
adapted explicitly. No source repository or AWS data was changed by this inspection.
