# Embedded authentication controls

The browser implementation is TypeScript. It runs inside the consuming application;
there is no standalone authentication portal. The controls use ordinary labelled
forms and inherit the host application's styling.

```ts
import {AuthClient,registerAuthElements} from './shared-authentication/index.js';
registerAuthElements();
const auth=new AuthClient({apiBaseUrl:location.origin,applicationId:'portal'});
document.querySelector('shared-auth-sign-in')!.client=auth;
```

Assign the same client to `shared-auth-profile`, `shared-auth-email-change`,
`shared-auth-passkeys` and `shared-auth-client-selection`. Listen for the client's
`session` and `selection` events to bind the host application. Session tokens stay
in the consuming application's client instance. Protected requests share a single refresh when their access token nears expiry. A refresh carries verified Cognito
login lineage; selecting a client requires the refreshed ID token to contain that
client. Browser role labels never authorize a server action. Explicit sign-out clears local tokens even if server revocation fails, and reports that failure to the host.

`react-adapter.tsx` and `member-adapter.tsx` are Setup binding templates for the
approved portal. Setup generates the public resource/role configuration, replaces
demo profile/passkey/user callbacks, and wraps the app in its embedded sign-in and
selection gate. The module source remains pinned in the consumer manifest.

```sh
npm --prefix Authentication/ui ci --ignore-scripts --no-audit --no-fund
npm --prefix Authentication/ui run build
npm --prefix Authentication/ui test
```

Local client tests and the generated-portal build do not establish real Cognito,
email delivery or authenticator behavior. Those require the named development pool.

For several portal views inside one app, share the AuthClient instance. App-wide
user operations call `users()`; selected-client operations call `users(clientId)`.
`AuthenticationUsersProvider` accepts `scope="application"` or
`scope="selected-client"` (default `auto` follows the existing selection). These
view contexts do not clear or replace the login-bound selected client.

## Combined portals and brands (v0.1.4)

Schema-v3 applications with the same `clientName` share one Cognito app client and
one sign-in. Their brand binding (`vendor`, `rpId` apex, `origins`, `callbackUrls`,
`senderIdentity`, `loginBranding`) must be identical. Each application keeps its own
`id`, `name`, APP# grant, role catalogs, permission maps and AVP policy store.

Setup generates all application bindings for the portal. The application/company
dropdown calls `selectDestination(applicationId, clientId?)`, replaces the existing
SELECTION# row, and refreshes the same login. `sessionIdentity()` includes the signed
application, company and vendor. Earlier access tokens fail the live selection
check. `selectClient(clientId)` changes the company within the selected application.
`selectedApplication()` supplies the chosen application's UI catalogs; server grant
and AVP checks remain authoritative. User management still accepts explicit
application or selected-client scope.

Different clientName groups are separate portal logins. Brands have distinct apexes,
vendors, senders, login branding and passkey RP IDs. The API resolves the brand from
Origin; no unknown-host default exists. `moveToBrand(url)` signs out before navigation.
The public API viewer origin (`hosting.publicApiOrigin`) is separate from the portal
origin so browsers send Origin on authenticated GET requests as well as writes.
The API Gateway origin (`hosting.apiHostname`) remains protected behind CloudFront.

Login branding is returned by the origin-bound `/auth/brand` POST endpoint, using
Workspace's displayName, logoUrl, badgeLight/badgeDark, primaryColor and termsUrl
fields. Email sender identity is per application brand; the SES/Mailgun provider
and credential references are project configuration. All sender choices are server
configuration, never request input.
