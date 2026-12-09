# Credit union business CRM

The internal CRM for the credit union's business banking team. It lives in `crm/` of the Business Banking Concept repository and is its own Node project: run every command from `crm/`. It began as a copy of the Finest Address workspace foundation (brief B0).

Read `docs/spine.md` before any work. It is the design and slice plan.

## Where code goes
- New code: `src/` and `test/`. Migrations: `src/db/migrations/NNNN_name.sql`.
- Real data never enters Git. Imports read from paths given on the command line and write to ignored `data/`.

## Scope
- One brief per pull request. Change only the paths the brief lists.
- Diff budget: about 600 lines, excluding tests and migrations. If a brief will clearly exceed it, stop and report a proposed split instead of overrunning.
- Reuse the shared helpers (`src/http/pages/widgets.ts`, `src/commands/shared.ts`) before writing new markup or SQL patterns.
- Anything outside the brief: add a line starting `NEEDS BRIEF:` to the pull request description. Do not implement it.
- No new dependencies unless the brief names them.

## Readability
- Prettier formatting is enforced. One statement per line.
- No file over 400 lines. No function over 60 lines. ESLint `complexity` limit 10.
- Named exports only. Descriptive names; no one-letter names except loop indexes.
- TypeScript with erasable syntax only: no enums, namespaces or parameter properties. Use `.ts` extensions in imports.
- Every HTML interpolation goes through the escaping template function. Never build HTML by string concatenation.

## Patterns
- Every table has a migration. Every write is a command: a zod schema, a handler and a test, registered in `src/commands/index.ts`.
- Money in integer cents. Rates in basis points. Dates as ISO strings. IDs as UUIDs. Mutable rows carry `version`.
- Imported rows link to `source_records`. Never auto-merge records on a shared email or name.
- Lost reasons record the member's outcome, never a credit decision. Credit decisions stay in the loan system.
- A banker's mailbox connection, settings and skipped mail are visible only to that banker and admins. Every mail read needs a test proving another banker's connection is refused.
- Mail with account, routing or Social Security numbers is never stored.

## Docs
- `docs/<module>.md`: one page describing what exists today.
- No paragraphs about what remains unqualified or unfinished. Future work goes in the pull request or in `docs/spine.md`.

## Done
The brief's acceptance test passes, `npm run verify` is green (format, lint, type check, tests), and the module doc is updated.
