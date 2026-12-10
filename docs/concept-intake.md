# Concept intake

`POST /api/intake/concept` receives each consented conversation from the Business Banking Concept. The route is public, raw and marked `webhook`, so it needs no session, Origin header or CSRF token; it authenticates the sender itself.

## Configuration

- `CRM_CONCEPT_SECRET`: the current shared secret, at least 32 bytes.
- `CRM_CONCEPT_SECRET_PREVIOUS`: optional, accepted for rotation, at least 32 bytes.
- `CRM_CONCEPT_ORIGIN`: the https origin of the concept app; `roomPath` and `memoPath` are joined to it.

`src/server.ts` reads these through `loadConceptConfig` and refuses to start on a short secret or a non-https origin. With no usable secret the endpoint answers 503.

## Request

Headers `X-Concept-Timestamp` (unix seconds, within 300 seconds of now) and `X-Concept-Signature: v1=<hex HMAC-SHA256(secret, "v1:" + timestamp + ":" + raw body)>`. The HMAC is computed over the raw bytes and compared in constant time against both secrets. Missing, stale or wrong headers are 401; a body over 256 KB is 413; bad JSON or a schema violation is 400.

The body is a strict object (`src/intake/concept-schema.ts`), `schemaVersion: 1`, plain text only (control characters are refused): `caseId`, `updatedAt` (ISO), `track`, `stage`, `outcome` (`status` active, closed or dead; `reason` required for dead: `not_a_fit`, `no_response`, `chose_competitor`, `withdrew`, `referred_elsewhere`, `duplicate`, `other`), `contact` (`firstName`, `email`, optional `lastName`, `phone`), `business` (`name`, optional `entityType`, `naics`, `annualRevenueCents`, `employees`), optional `amountCents` and `product`, `summary`, `transcriptExcerpt`, `roomPath` and `memoPath`. The two paths must start with a single `/`; they may carry a query string.

## What it does

The route runs the `concept.intake` command as `system:concept` (`CONCEPT_ACTOR` in `src/commands/concept.ts`), keyed by `caseId:updatedAt:sha256(body)`, so an identical repeat replays its receipt. Any human actor is refused with 403. The answer is `{ id, version, result }` where result is `created`, `updated` or `ignored`.

- Older `updatedAt` than the deal's `concept_updated_at`: nothing changes (`ignored`, status 200).
- Contact: reused only when the email is on exactly one active contact; otherwise a new contact is created, never merged. Company: that contact's only current company, otherwise a new prospect company from `business.name`, and the contact is linked to it when the contact has no current company.
- New deal: pipeline chosen once by track (`sba` is SBA lending, `financing` is Commercial lending, anything else is Deposits and treasury); stage is the pipeline's stage with `concept_key` `new`, or `meeting_booked` when the concept stage says so (`new` when that stage is missing or archived); the company's entity type is read case-insensitively and common wordings (S corp, sole proprietor, nonprofit) map onto the entity vocabulary; unowned; referral source "Business Banking Concept website" (also the company's first referral source when empty); the contact is primary with deal role `decision_maker`; product from `product` when it is a product key or label, else `sba_7a`, `term_loan` or `deposits` by track. A `deal_events` row records creation with `human = 0`.
- Later posts move the stage only while the deal is open on a stage with a `concept_key` and no person has moved or reopened it.
- One maintained note per deal (`activities.concept_deal_id`, kind note, origin concept) holds the outcome, summary, transcript excerpt and both links, and is updated in place. The deal page shows the room and memo links.
- Dead outcome: while the concept controls the stage the deal goes through `deal.lose` with the mapped reason (`chose_competitor` to `chose_another_lender`, `duplicate` to `duplicate_or_test`, `not_a_fit` to `other`; the others keep their name, including `referred_elsewhere`). The note prints the lost reason's label, for example "dead (Chose another lender)". Otherwise the note is updated and, for an open deal with an owner, one follow-up task is opened for the owner (`system_key = concept_dead:<deal id>`); an unowned deal gets no task and the note says so.
- Closed outcome: recorded on the note only.
- Teams: intake runs as `system:concept` with every unit in sight, and finds its deal by `concept_case_id` whichever team holds it. A new deal is unowned, so it lands in the root unit; its note and any follow-up task share the deal's unit and move with it when the deal is assigned. See `docs/teams.md`.
