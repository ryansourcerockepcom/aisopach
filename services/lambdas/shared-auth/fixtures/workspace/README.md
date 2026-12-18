# Workspace record fixtures

`records.json` transcribes record-producing Workspace expressions using synthetic
identities, tokens, key material and a fixed clock. `sources.json` records the
read-only source paths, commit, SHA-256 hashes and applicable DynamoDB expressions.
No Workspace code, scripts, tests or builds were executed. Full Node source is not
included in the module. These are source-derived expectations, not AWS captures.

Capture preceded the corresponding Rust writer. Expected objects stay independent
of the producer and include missing optional attributes. The test transformation
for change 2 is a frozen SHA-256 passkey-key digest. The application-role fixture
explicitly lists the change-4 `roles` attribute addition; no other record fields are
silently normalized by the comparison.

Coverage includes profile creation/name updates, application grants and independent
client memberships, passkey registration/use with optional fields absent, ceremonies,
login-bound selection, resolve buckets including attempt six, both inboxes' email
state transitions/propagation, v2 exchange storage and login/discovery audit records.
Deletion, current access, conditional rejection and token/API behavior are exercised
by operation/flow tests. The local document replay does not emulate DynamoDB condition
evaluation; the real development-table acceptance remains required.

The v0.1.3 additions statically transcribe `client-logical-events.ts` support
USER_CREATE/PERMISSION_CHANGE/USER_DELETE and client USER_DELETE rows, plus the
portal-created membership manifest from `shared-cognito/src/services.ts`.
The self-signup/ordinary membership fixture retains the absent manifest.
`support-authorization.ts` supplies the four exact reason values and name validation;
`audited-tables.ts` supplies the stream processor contract. The published skip prefix
is `SELECTION#`, the selection family used by this module's existing Workspace port.
No Workspace code was executed. These five additions bring the fixture total to 33.

Christian's live-test correction requires email-change ownership checks in both
Cognito and the PROFILE index before the native update, with the existing claim
revert on refusal. No lock/lookup rows are added. A simultaneous-change race is
accepted; native duplicate attributes or native/PROFILE disagreement must yield
a login conflict. This is an explicit human correction to native alias-transfer
behavior, not a claim that Cognito itself rejects every duplicate update.

Change 5 adds the selected `applicationId` to SELECTION# and permits replacing its
application/company without another login. The frozen Workspace item remains in
`item`; `approvedAttributes` records that sole added attribute explicitly. An
application-only selection uses the same family with kind=application and an empty
companyId. Support fixtures use admin-portal:<actor sub>, following claims.userId;
client-event actors remain email addresses as required by the Workspace schema.
