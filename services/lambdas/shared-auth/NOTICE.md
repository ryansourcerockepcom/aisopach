# Origin of this folder

This folder is our copy of the **Authentication** module of Christian Lehinger's shared tools, taken as our own code
(docs/plans/features/AUTH-SHARED-TOOLS.md, ruling R1). The licence is in LICENSE-PENDING.md.

| | |
|---|---|
| Repository | `clehinger/shared-tools`, folder `Authentication/` |
| Tag | `authentication-v0.1.8` (ruling Q7) |
| Commit | `f8b7f183f13cdecd884cf29526a78341ff88de76` (2026-10-30) |
| Module fingerprint | `moduleSourceSha256` `e5c04d41267b1f58249d45515a3c906c688a46ade0554e41d6b176bff75d9a56` |
| His live acceptance | passed 2026-10-30 on his own account (`release-status.json`), not on ours |
| Copied | 2026-11-13, by `vendor-check.sh --copy` from a read-only checkout |

`vendor-check.sh SHARED_TOOLS_CHECKOUT` checks the tag still names that commit, recomputes his `source_digest()`
over the tag's tree, and lists every file where this copy differs from the tag. The list it prints must match
"Our changes" below.

## Layout

His `Authentication/` tree, file for file, except:
- `verification/` is left out. It is his live evidence, not ours.
- `NOTICE.md`, `LICENSE-PENDING.md` and `vendor-check.sh` are ours.

`runtime/` is outside our Cargo workspace for now (`exclude` in `services/lambdas/Cargo.toml`). It builds on its own
`Cargo.lock`, his pins unchanged: `services/lambdas/buildspec.yml` checks its format, runs clippy and its tests with
its AWS and Lambda code compiled in (`--all-features`), and builds its three functions, all in CodeBuild. It joins the
workspace, and its pins are relaxed to ours, at plan step 9; that needs our `Cargo.lock` regenerated with his crates,
which waits on a word to fetch them.

His `deploy.py` and `deployment/` are kept, unused, as the reference for our Bash scripts (ruling R2).

We stop tracking his releases. A later release of his is merged by hand, on purpose.

## Our changes

Each change to his files, newest last. The file list is what `vendor-check.sh` prints.

**1. Our settings (plan step 3, R1 item 5, ruling Q3), 2026-11-13.**
- New, ours: `settings.json` (the values), `runtime/src/settings.rs` (their checks, and the per-person cap's rule and
  conditional write, ported from our `common::otp`), `runtime/src/code_challenge.rs` (the code's window and the retry).
- `runtime/src/lib.rs`: the two modules.
- `runtime/src/runtime.rs`: `Config.settings` (defaults to the ruled values, checked in `validate`), handed to `Flows`.
- `runtime/src/flows.rs`: `Flows.settings`. In the Cognito trigger:
  - Define: the tries come from the settings (the source fixed 3, and 4 after a passkey).
  - Create: the code lasts `codeMinutes` (the source e-mailed "10 minutes"). A retry after a wrong code keeps the code
    already e-mailed, carried in `challengeMetadata`, and waits `wrongCodeWaitSeconds`. A new e-mail goes only if the
    per-person cap allows it; otherwise the challenge has nothing to check and looks the same from outside.
  - Verify: a code answer counts only inside its window.
- `runtime/src/workspace_store.rs`: `reserve_code_send`, the cap row `USER#<sub>` / `CODE_SENDS`, in the
  person's partition as his table design and his OTP test expect (moved there after proof build 03269290).
- Tests: `runtime/tests/workspace_flows.rs` (`Flows` literals; two new tests), `runtime/tests/runtime_config.rs` (one
  new test).
- Not changed: `deployment/config.py` `client_plan` still holds his 30-minute and 5-day values. His deployer is not
  used (R2); our `05b` script will read `settings.json` instead.

**2. Passkeys require user verification; EdDSA allowed (plan step 4, R1 item 4), 2026-11-13.**
- `runtime/src/passkey_registration.rs`: user verification `Required` (was `Preferred`); algorithms ES256, EdDSA,
  RS256 (was ES256, RS256); Ed25519 keys stored as COSE OKP.
- `runtime/src/passkey_crypto.rs`: sign-in requires user verification; stored keys read as user-verified with a
  `Required` policy.
- `ui/src/client.ts`: the browser asks for `userVerification: 'required'` when making a key and when signing in.
- Tests: `runtime/tests/passkey_crypto.rs`, `runtime/tests/passkey_registration.rs`, `runtime/tests/workspace_flows.rs`
  now sign with the UV flag (0x05; attestations 0x45). New cases: an assertion and a key without user verification are
  refused, and an Ed25519 key registers and verifies.

**3. The step-up facts: signed in with a passkey, young passkeys, holds (plan step 5, R1 item 3; OPERATOR-BACK-OFFICE
P2–P4, P6), 2026-11-13.**
- New, ours: `runtime/src/step_up.rs`. The rows `USER#<sub>` / `SESSION#<origin_jti>` (13-hour TTL) and `RECOVERY`,
  `registeredVia` and `youngUntil` on a passkey row, the reading of them (`Proved`), and the stake probes. The rules
  that read them stay in our platform's `common::recovery`.
- `settings.json`, `runtime/src/settings.rs`: `youngPasskeyHours` (72, 1 to 720).
- `runtime/src/runtime.rs`: `Config.stakeProbes`, at least one (our register and payout tables); handed to the
  repository.
- `runtime/src/workspace_store.rs`: `Repository.stake`; `put_session_fact`, `put_credential_marked` (the passkey row and
  its marks in one conditional put), `extend_hold` (never shortens a hold), `has_stake` (reads only the key).
- `runtime/src/dynamodb.rs`: a Get passes `ProjectionExpression` and its names.
- `runtime/src/http.rs`: `POST /auth/answer` notes the session after tokens for a passkey answer. `DELETE
  /auth/passkey/{id}` writes the hold before the removal.
- `runtime/src/flows.rs`: `complete_registration` stores the passkey with its marks.
- `fixtures/runtime-config.example.json`: one stake probe.
- Tests: `runtime/tests/workspace_flows.rs` (two new tests), `runtime/tests/support/workspace_memory.rs`
  (`Repository.stake`).

**4. Investor self sign-up with our caps (plan step 6, R1 item 1; ONBOARDING ruling 14, ruling 27), 2026-11-13.**
- New, ours: `runtime/src/signup.rs`. `POST /auth/signup/start` and `POST /auth/signup/verify`, the per-address cap row
  (`SIGNUP_CAP#<sha256 of the address>`, counters only), the attempt row (`SIGNUP#<id>`, the code's hash, never the
  address), the new account's rows, and the one-time ticket (`USER#<sub>` / `TICKET`, two minutes) that signs the person
  in without a second e-mail.
- `runtime/src/flows.rs`: `Application.selfSignup` (company and roles, never Admin). In the Cognito trigger: Create
  issues a `TICKET` challenge while a ticket waits; Verify takes the ticket off once; Define counts a passed ticket as
  an e-mailed-code sign-in and ends the sign-in on a wrong one. `code()` is `pub(crate)`.
- `runtime/src/providers.rs`: a `TICKET` challenge maps to the step kind `ticket`.
- `runtime/src/http.rs`: the two routes.
- `runtime/src/runtime.rs`: `selfSignup` checked per application.
- `runtime/src/workspace_store.rs`: `reserve_send` (the cap on any cap row; `reserve_code_send` uses it),
  `put_signup_attempt`, `take_signup_try`, `consume_signup_attempt`, `put_signup_account` (one transaction),
  `put_signup_ticket`, `consume_signup_ticket`.
- Tests: `runtime/tests/workspace_flows.rs` (two new tests), `runtime/tests/email_delivery.rs` (`selfSignup: None`).

**5. Mailbox-loss recovery's completion (plan step 7, R1 item 2; OPERATOR-BACK-OFFICE P4, P6, P8), 2026-11-13.**
- New, ours: `runtime/src/recovery.rs`. `Flows::recover_account`: the new address on the Cognito user (first, put back
  if the rows refuse) and on `PROFILE` and every `CLIENT#` row, every passkey deleted, a pending e-mail change dropped,
  `holdUntil` seven days and, for a signer, `signingSuspendedUntil` 72 hours (never shortening either), the caller's
  own actions in the same transaction, then a global sign-out. The dual control, the code to the new address, the
  audit and the mail to the old address stay in our `fm-auth-Recover`, which calls this once the copy joins the
  workspace (plan step 9).
- `runtime/src/lib.rs`: the module.
- Tests: `runtime/tests/workspace_flows.rs` (one new test).

**6. Formatting, 2026-11-13.** `runtime/src/lib.rs` run through rustfmt (the tag's was not), so `cargo fmt --check`
passes on the copy in CodeBuild. Whitespace and module order only.

**7. The configuration's place, 2026-11-13.** `runtime/src/runtime.rs` `Config::load` reads `AUTH_CONFIG_FILE` when it
is set and otherwise `/var/task/config/auth.json` (`DEFAULT_CONFIG_FILE`), because our functions carry no environment
variables (deploy/lib.sh `ensure_function`). `deploy/05d-shared-auth-lambdas.sh` packs `config/auth.json` (SSM
`fm-auth2-RuntimeConfig`) and `config/jwks.json` (the pool's keys) beside the bootstrap, as his `artifacts.py package`
does.

**8. The SES region, 2026-11-13.** `runtime/src/email.rs` `Config::Ses` takes an optional `region`, and
`runtime/src/runtime.rs` builds the SES client there when it is set. His runtime sends from the stack's region; our
verified sender (`verification@fifthmeridian.ai`) and configuration set are in us-east-1 and the stack is in us-east-2.
Without `region` it behaves as the tag does.

**9. In our workspace, 2026-11-13 (AUTH-SHARED-TOOLS.md step 9).** `runtime/` is a member of `services/lambdas`'s
workspace and builds on our `Cargo.lock`, so CodeBuild formats, lints (`-p authentication-core --all-features`), tests
and builds it with the rest. In `runtime/Cargo.toml`:
- the exact AWS pins (`aws-config =1.13.0`, `aws-sdk-dynamodb =1.134.0`, `aws-sdk-cognitoidentityprovider =1.142.0`,
  `aws-sdk-secretsmanager =1.123.0`, `aws-sdk-ses =1.118.0`, `aws-sdk-sts =1.122.0`, `aws-sdk-lambda =1.151.0`) are
  relaxed to `"1"`, so they meet ours. All but `aws-sdk-lambda` resolve to the versions he pinned; that one is our
  1.154.0;
- `webauthn-rs-core =0.5.5` stays pinned: the passkey checks are his and the Ed25519 names are written against it;
- `reqwest` 0.12 and `jsonwebtoken` 10 stay on his majors beside our 0.13 and 11. Moving them is a code change no
  build has proved, so it waits for a reason;
- `[profile.dev]` and `[profile.test]` are removed: a member's profiles are ignored, and the workspace's apply.

The lock gained his 76 packages that ours lacked, each at the version his tag's `runtime/Cargo.lock` was tested with;
no version of ours changed. His `runtime/Cargo.lock` is kept as he tagged it and is no longer read.

**10. Its own clippy level, 2026-11-14.** Our CodeBuild runs clippy with `-D warnings`. On his unchanged code,
proof build 698db7ba stopped at 19 errors, so `runtime/Cargo.toml` has a `[lints.clippy]` table that allows
exactly the lints that fired. The orchestrator ruled that his code is not rewritten to suit our lints, so that the
copy stays as tagged:

| Lint | Where in his code |
|---|---|
| `too_many_arguments` | `audit.rs` 102; `flows.rs` 484; `members.rs` 299, 510, 523, 600; `workspace_passkeys.rs` 86; `delegated_members.rs` 118, 157, 191, 218, 311 |
| `collapsible_if` | `email.rs` 38; `flows.rs` 261, 1069, 1097; `runtime.rs` 444 |
| `map_clone` | `runtime.rs` 146 |
| `needless_borrows_for_generic_args` | `provisioning.rs` 32 |
| `await_holding_lock` | `tests/workspace_flows.rs` 644, 833, 1317 (a test's std `Mutex` guard held across an await; proof build bdd8bfb0) |

The 20th error was in our own line, `workspace_store.rs` `reserve_code_send`, which borrowed a `&str` again. It is
fixed, not allowed, so `needless_borrow` stays a lint for the whole copy. Our added lines are kept clean of the four
allowed lints by reading. Line numbers are as at 6de782d.

Build bdd8bfb0 found a fourth `await_holding_lock` in our own test (`workspace_flows.rs`, the recovery test). That
guard was dropped with `drop()` before the await, which the lint doesn't follow. It is now scoped in a block: fixed,
not allowed. His other test files, examples and binaries were read for further default lints; none could be pointed
to, so nothing else is allowed in advance.


## In AIsopach Forecast

**Copied 2026-12-17** from `ryansourcerockepcom/fifth-meridian-platform` at `6ef602e`
(`services/lambdas/shared-auth`), file for file, with every change listed above. Ryan Messer chose on 2026-12-17 to
reuse the module in AIsopach Forecast, confirming that Christian Lehinger's written licence covers this second product
(docs/forecast/DECISIONS.md). Changes made here from now on are listed below, newest last, as above.

- The workspace (`services/lambdas/Cargo.toml`) carries `runtime/` as a member; CI lints and tests it on its own with
  `--all-features`, as Fifth Meridian's CodeBuild does. Its dependencies resolve on AIsopach's `Cargo.lock`.

**1. Bots sign in, 2026-12-21.** Christian's OAuth for MCP clients, merged by hand from
`clehinger/shared-tools` at tag `authentication-v0.1.14` onto the copy above. Taken: the authorization, consent, token,
refresh, revocation and connection routes, the verifier the MCP server uses, and `ui/src/client.ts` whole. Kept as ours:

- this app's names where his files say another consumer's;
- `ListUsers` for native sign-in, as in the list above;
- `userVerification: "required"` in `ui/src/client.ts`.

Changed: `authorize_permission` is shared by people and bots, and `Config.oauth` is absent until
`deploy/16-mcp.sh` has written the parameter, so the module runs as before without it. His
`oauth/protocol.rs` keeps a test module above its functions, so `items_after_test_module` joins the lints allowed in
`runtime/Cargo.toml` (item 10 above).

His tag says `deploymentReady: false`: his own live acceptance of this part has not passed yet. Here it is proved by
his tests, with DynamoDB Local, and by `services/lambdas/mcp/tests/signin.rs`, not yet against live AWS.
