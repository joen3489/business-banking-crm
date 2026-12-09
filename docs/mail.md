# Outlook connection

Each banker connects their own mailbox once, through Microsoft Graph with delegated permissions. There is no tenant-wide mailbox access. This page describes the connection; logging mail onto timelines is a separate module.

## Settings

`CRM_MAIL_KEY` is base64 of exactly 32 bytes. In entra mode it is checked at startup (`loadMailKey` in `src/mail/seal.ts`): a key of the wrong length or not base64 stops the server, and a missing key stops it when `NODE_ENV=production`. Outside production a missing key leaves the Outlook page saying the connection is not available on this server, and connect is refused with 404. In local auth mode the connection is always unavailable.

The Entra app registration needs the redirect URI `https://<host>/me/outlook/callback` (besides `/auth/callback`) and delegated permissions `User.Read` and `Mail.Read`. No send permission is requested.

## Consent flow

Separate from sign-in, with its own state, nonce and PKCE row. It reuses `oidc_logins` with `return_to` set to `outlook:<user id>`: the sign-in callback refuses such a state, the consent callback refuses a sign-in state or one started by another user, and every state works once.

1. `GET /me/outlook`: the signed-in user's own status, mailbox, connected time, last success, paused reason and last error, buttons (Connect or Reconnect, Disconnect), and a plain-words list of what is logged and what is never stored. Analysts see it without buttons.
2. `POST /me/outlook/connect` (CSRF, admins, managers and bankers): redirects to Microsoft with scopes `openid profile offline_access User.Read Mail.Read`, `prompt=select_account` and `login_hint` set to the user's email.
3. `GET /me/outlook/callback`: checks state, exchanges the code (PKCE), validates the id_token with the sign-in validator, and requires its `oid` to equal the signed-in user's `users.entra_oid`; otherwise 403 "Connect your own mailbox". A refresh token is required. The mailbox address comes from Graph `GET /me?$select=mail,userPrincipalName` with the new access token. Then `mail.connect` runs.
4. `POST /me/outlook/disconnect` (CSRF): runs `mail.disconnect`.

The HTTP client is the one given to `createApp`, so tests use the fake identity provider in `test/fake-idp.ts`, which also answers Graph `/me` and the refresh grant.

## Secrets

The refresh token is sealed by `sealSecret` in `src/mail/seal.ts`: `v1:` + base64(12-byte random IV, ciphertext, 16-byte tag), AES-256-GCM, with additional authenticated data `<user id>:<connection id>`. A value opens only for its own user and connection. The sealed token lives only in `mail_tokens`. The consent route seals it before calling the command, so the plain token is never a command input; the handler writes `mail_tokens` in the command's transaction, and the audited outcome is the `mail_connections` row alone. Pages never read `mail_tokens`.

## Commands

- `mail.connect`: admins, managers and bankers, only for themselves (anyone else gets 403). Creates the connection or re-activates it, clearing the pause reason and last error, and stores the sealed token. A reconnect after a disconnect resets `backfill_done_at`.
- `mail.disconnect`: the owner or an admin. Sets `disconnected` and deletes the user's `mail_tokens` and `mail_cursors` rows.
- `mail.pause`: the owner, an admin, or the system actor `system:mail`. Sets `paused` with the reason and deletes the token that no longer works.

Another banker's connection reads as 404 in every command. `/admin/outlook` (admins only) lists every connection with banker, mailbox, status, paused reason, last success and last error: no tokens, no message content.

## Access tokens

`accessTokenFor(db, connectionId, { entra, fetch, mailKey })` in `src/mail/access-token.ts` unseals the refresh token, posts a `refresh_token` grant with the same scopes to the tenant's token endpoint, and returns `{ accessToken, expiresAt }`. A rotated refresh token is sealed and stored. On `invalid_grant` it runs `mail.pause` as `system:mail` with the reason "Reconnect needed" and throws `ReconnectNeededError`. A connection that is not active, or a failed token request, throws `AccessTokenUnavailableError`.
