# Sign-in and users

Staff sign in with Microsoft Entra ID (OpenID Connect, authorization code flow with PKCE) for one tenant. `CRM_AUTH_MODE=local` signs every request in as a fixed admin and is for development only.

## Settings

`CRM_AUTH_MODE=entra` needs `ENTRA_TENANT_ID` and `ENTRA_CLIENT_ID` (GUIDs), `ENTRA_CLIENT_SECRET` and `CRM_PUBLIC_ORIGIN` (the site's origin). The origin must be https unless its host is `localhost`, `127.0.0.1` or `[::1]`, whatever `NODE_ENV` is; a plain-http remote origin stops the server at startup, and so does a missing `CRM_MAIL_KEY` (see `docs/mail.md`). The redirect URI is `${CRM_PUBLIC_ORIGIN}/auth/callback`. Every cookie the CRM sets (session, login binding, Outlook consent, theme) is `Secure` when the public origin is https or the request arrived with `X-Forwarded-Proto: https`. A Secure session cookie is named `__Host-crm_session` (host-only, `Path=/`), so a sibling subdomain cannot plant one; plain-http local development keeps `crm_session`, and the server reads only the name that matches the request.

## Flow

0. In entra mode an unauthenticated page request (GET, not under `/api/`) redirects to `/auth/start?silent=1&returnTo=<path and query>`, so a person already signed in to Microsoft 365 reaches the page without clicking. The silent start adds `prompt=none` and stores the login with a `silent:` return path. If the callback carries `error=login_required`, `interaction_required` or `consent_required`, the stored login is used up and one new login starts without `prompt=none`; a login that was not silent is never retried, so there is no loop, and any other error is the usual 400. `/api/` paths still answer 401, and other methods go to `/sign-in`.
1. `GET /sign-in` shows the "Sign in with Microsoft" button (its start link is not silent; in local mode it redirects to `/`). It is public and never redirects on its own, so it also shows refusals.
2. `GET /auth/start?returnTo=/path` first deletes expired `oidc_logins` rows, then keeps at most 5 open logins per client address (`client_key`; a newer start replaces that client's oldest). When 1,000 open rows remain, the oldest login of the client holding the most is dropped, so a flood from anonymous clients only displaces its own logins and a staff sign-in is never refused. It then stores a login in `oidc_logins` (hash of a random `state`, `nonce`, PKCE `code_verifier`, the return path, a 10 minute expiry, and `browser_hash`) and sets the cookie `crm_login=<32 random bytes, hex>` (`HttpOnly`, `SameSite=Lax`, `Path=/auth`, `Max-Age=600`); `browser_hash` is its SHA-256. It redirects to `https://login.microsoftonline.com/{tenant}/oauth2/v2.0/authorize` with scopes `openid profile` and `code_challenge_method=S256`. `returnTo` must be a local path; anything else becomes `/`.
3. `GET /auth/callback` deletes the login row for the `state` (so a state works once) and requires the `crm_login` cookie's hash to equal `browser_hash` (constant-time compare); an unknown or expired state, or a missing or different cookie (a callback started in another browser), is 400 with one message. It clears `crm_login`, posts the code, client secret and `code_verifier` to the token endpoint, and checks the `id_token`.
4. A session is created with a new random token on every sign-in, and any session the request's existing `crm_session` cookie refers to is deleted. The session cookie is `HttpOnly`, `SameSite=Lax`, `Path=/`, `Max-Age` of `SESSION_HOURS`, and `Secure` (named `__Host-crm_session`) as above. The browser is sent to `returnTo` with 303.

A session lasts at most 10 hours and ends after 30 minutes without a request; `last_seen_at` is updated at most once a minute.
5. `POST /sign-out` (CSRF token required) deletes the session, writes a `signIn.event` `signedOut` audit row, clears the cookie and redirects to `/sign-in?signedOut=1`, which says "You are signed out" and links to Microsoft's sign-out for the device. Nothing redirects from that page, so signing out does not sign the person straight back in.

## id_token checks

`src/auth/id-token.ts` verifies with `node:crypto`. Only `RS256` is accepted; `none` and `HS*` are refused. The key comes from the tenant's `discovery/v2.0/keys`, cached for 24 hours, and refetched when a token names an unknown `kid` (at most once every 5 minutes). Then: `iss` is `https://login.microsoftonline.com/{tenant}/v2.0`, `aud` is the client id, `tid` is the tenant, `exp` and `nbf` allow 5 minutes of skew, `nonce` matches the stored login, and `oid` is present. A failure is a 400 with one message for every reason; the reason is the `AppError` code. The HTTP client is injectable (`createApp(db, 'entra', { entra, fetch })`), and tests use a fake identity provider in `test/fake-idp.ts`.

## Origin check

A POST must carry an `Origin` header equal to `CRM_PUBLIC_ORIGIN` in entra mode (local mode compares it with the `Host` header). An `Origin: null` or missing header needs `Sec-Fetch-Site: same-origin`.

## Roles and users

The `roles` claim maps `CRM.Admin`, `CRM.Manager`, `CRM.Banker` and `CRM.Analyst` to `admin`, `manager`, `banker` and `analyst`; the highest wins. A token with none of them is refused with "Your account has not been given access to the CRM" and creates no session. Every refused sign-in (no role, disabled account, email linked to another account) writes one `signIn.event` audit row with the reason, the email from the token and the client address; see [audit](audit.md).

The `oid` claim identifies the user. `user.signIn` runs through the command gateway as the system actor `system:sign-in`, so it is audited, and only that actor may run it. It finds the user by `entra_oid`; on a first sign-in it claims a pre-provisioned `users` row with the same email only when that row has no `entra_oid`, and otherwise creates the user. A bound `entra_oid` is never rebound. Every sign-in refreshes email (`preferred_username`, else `email`, lowercased), name, role from the claim, and `last_sign_in_at`. A `disabled` user is refused even with a valid role. An email that already belongs to a row bound to another `oid` (a new `oid` signing in with it, or an email change that collides) is refused with a plain page, "This email is already linked to another Microsoft account; ask an admin." (409), and creates no session.

Commands (admins only): `user.preRegister { email, displayName, role, unitId }` adds an active user with no `entra_oid` before their first sign-in (the Pre-register a user form on `/admin/users`), so imports can name them as an owner; the first sign-in with that email claims the row, and the role then comes from Entra. `user.setBranch`, `user.setUnit` (home team; see `docs/teams.md`), `user.disable` (also deletes the user's sessions, pauses the user's Outlook connection with the reason "User disabled" and deletes its tokens and delta links, with its own audit entry; an admin cannot disable themselves; `/api/commands` refuses commands marked `internal`, such as `export.csv`) and `user.enable`.

`user.handover { fromId, toId, include, deactivate }` (managers and admins): reassigns what a leaving person holds in one transaction, each change audited. `include` picks from open deals, open tasks, loans (officer), companies (owner), referral sources (owner), prospect lists, personal sequences and active or paused enrollments. The leaving person must be in a team the actor manages and the receiver in a team the actor sees (else 404/403); the receiver must be active and not an analyst. A deal moves like `deal.setOwner` (its team follows, and its open tasks held by the old owner go with it); other tasks move only when the receiver can see them. Deals, loans, prospect lists, personal sequences and enrollments move only from a team in the actor's managed line (admins: all), as `deal.setOwner` and the prospect list commands require; anything else is left out of the preview and stays with the leaving person, and the page says how many stayed. A loan takes its deal's team when the receiver can see it, else the receiver's team, so the new officer can open it. `deactivate` is admin only, disables the user as `user.disable` does, and is refused with 409 when the leaving person is the acting admin.

## Role and status on each request

Every request reads the person's role and status from `users` with the session, so an admin's Disable, or a role change written by the next sign-in, applies on the very next request. The role comes from Entra at each sign-in: removing someone's app role or disabling them in Entra takes effect at their next sign-in, at most 10 hours later (30 minutes if idle). Offboarding therefore includes Disable on `/admin/users/:id`, which ends their sessions at once.

## Pages

- `/admin/users` (managers and admins see it): one row per person with name, email, role, team, last sign-in and, for admins, an Edit link (managers get Hand over work for teams they manage); a Find a person box (`?q=`, a GET form) matches name, email, role and team. `/admin/users/:id` (admins) holds the Set branch, Set team and Disable or Enable forms and returns to itself with "Saved.". Roles are read-only and managed in Entra. `/admin` is the Settings home; `/admin/ask-it` is the one-page checklist of what to ask IT for.
- `/admin/branches` (managers and admins see it; admins add, rename, archive and restore), using `branch.create`, `branch.rename`, `branch.archive` and `branch.restore` (versioned, admins). An archived branch leaves the branch pickers and `user.setBranch` refuses it; users that already hold it keep it. Archived branches list last, tagged Archived.
- `/admin/users/:id/handover` (managers for people in their line, admins for anyone): pick the receiving person, preview counts and lists, tick what to move, optionally deactivate (admins). The users page lists only people in teams the viewer sees.
- `/teams` (managers): the viewer's own line of teams, read only.
- `/admin/teams` (admins only): the team tree, walls and links; see `docs/teams.md`.

## Entra app registration

1. In the Entra admin center, App registrations, New registration: single tenant ("Accounts in this organizational directory only").
2. Authentication: add Web platform redirect URIs `https://<your host>/auth/callback` and `https://<your host>/me/outlook/callback`. No implicit grant. API permissions: delegated `User.Read` and `Mail.Read` (see `docs/mail.md`).
3. Certificates and secrets: create a client secret and set it as `ENTRA_CLIENT_SECRET`. The Directory (tenant) ID and Application (client) ID are `ENTRA_TENANT_ID` and `ENTRA_CLIENT_ID`.
4. Home page URL (Branding & properties): set it to the CRM origin (`CRM_PUBLIC_ORIGIN`). The CRM then appears in the Microsoft 365 app launcher, and opening it from there lands on Today without a click.
4. App roles: create four roles for Users/Groups with values `CRM.Admin`, `CRM.Manager`, `CRM.Banker` and `CRM.Analyst`.
5. Enterprise applications, the app, Users and groups: assign users or groups to a role. Assigning an Entra group to an app role makes group membership drive CRM roles: adding or removing a person in the group changes their role at their next sign-in, with no CRM change. Under Properties set "Assignment required" to Yes, so unassigned accounts cannot sign in at all.
6. Conditional Access: require multi-factor authentication for this application.
