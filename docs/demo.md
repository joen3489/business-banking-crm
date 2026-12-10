# Demo mode

Demo mode runs the whole product with no Microsoft tenant, no permissions and no network. Everything it shows is fictional.

## Run it

```
npm run demo
```

This deletes `data/demo.db` (git-ignored), builds a fresh database through the real commands, so the audit log, versions and receipts are genuine, then starts the server on http://localhost:3000 with `CRM_AUTH_MODE=demo` and `NODE_ENV=development`. Seed dates are relative to today, so the demo always looks current.

## Sign in

The sign-in page lists the demo users. Choosing one creates a real session through the usual sessions table and cookie, with the same origin and CSRF checks. Sign out returns to the picker.

| User            | Role    |
| --------------- | ------- |
| Dana Whitlock   | admin   |
| Marcus Oyelaran | manager |
| Priya Nair      | banker  |
| Tom Reyes       | banker  |
| Lena Hofstad    | analyst |

Every page carries a fixed "Demo: fictional test data" strip.

## What is fictional

- 25 companies and 50 contacts with made-up names; email domains end in `.test`.
- 30 deals across every stage of the commercial pipeline (plus two SBA deals), four won and three lost with member-outcome reasons.
- 17 loans with maturity and review dates (two not yet linked to a borrower company), 14 memberships, 6 referral sources, open and overdue tasks per banker, logged calls, meetings and notes, and two saved reports.
- The data is in `src/demo/seed-data.ts` and `src/demo/seed-data-work.ts`; `src/demo/seed.ts` applies it.

## Demo Microsoft provider

`src/demo/microsoft.ts` exports a provider whose `fetch` answers the token endpoint and the Graph `/me` and mail delta endpoints from the built-in mailboxes in `src/demo/mailboxes.ts`. Nothing leaves the process. "Connect Outlook" connects at once, without leaving the CRM, for the signed-in user's own mailbox, and runs one sync so mail appears on timelines immediately; the normal five-minute sync runs afterwards. Each demo banker's mailbox holds a message with a routing and account number, and one from a sender who is no contact; the sensitive-number filter and matching rules skip them, as in production. A banker sees only their own connection.

## Refused in production

The server refuses `CRM_AUTH_MODE=demo` when `NODE_ENV=production`, unless `CRM_ALLOW_DEMO=1` is set for a deliberate demo VM. It always refuses to start when `ENTRA_CLIENT_SECRET` is set, so demo mode never runs beside a real tenant.
