# Table contracts

The authoritative writer paths and their hashes are in
`../fixtures/workspace/sources.json`; expected records are in `records.json`.

| Table | Keys | Indexes / lifetime | Ownership |
|---|---|---|---|
| Auth-UserProfiles (configured name) | `pk`, `sk` | `credentialId-index`; `email-index` with `email`/`sk`; `ttl` | Authentication |
| Auth-ExchangeCodes (configured name) | `code` | `ttl`, 60 seconds; bound conditional delete with `ALL_OLD` | Authentication |
| Client directory (configured name) | Configured key/name mapping; defaults to Workspace `clientId` / `businessName`, supports Platform `pk`/`sk` and `data.displayName` | Read only for destination labels | Consuming application |
| Audit destination (configured name) | Workspace month/timestamp audit contract | Identity/discovery records retain their source scoping and retention fields | Consuming application |

Both Auth tables require deletion protection and 35-day point-in-time recovery.
No membership-by-context index, `expiresAt` Auth TTL, second person namespace,
credential lookup row or organization-type membership family is created.

PROFILE email owns login lookup. Since credential and membership records also have
`email`, the sparse email index query includes `sk = PROFILE`, followed by a strongly
consistent PROFILE read. Email changes update PROFILE and CLIENT# contact copies;
they do not update Cognito attributes. The existing `cognitoUpdated` pending-state
field remains as the source-compatible verified-change recovery fence.

The only passkey-key change is `PASSKEY#` plus the lowercase SHA-256 of the raw
encoded credential ID's UTF-8 bytes. Raw IDs and COSE public keys remain attributes.
Library ceremony state is reconstructed, never added to the stored challenge.
