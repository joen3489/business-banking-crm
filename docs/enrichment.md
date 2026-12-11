# Business enrichment

Managers and admins can look a company up at Apollo and see what the provider says about it beside the CRM's own figures. The code is in `src/enrichment/`, the commands in `src/commands/enrichment*.ts`, the panel and settings page in `src/http/pages/enrichment-*.ts`, the tables in migration `0042_enrichment.sql`. There is no AI: values are shown as the vendor wrote them, and nothing runs on a schedule. A lookup happens only when a manager or admin presses Look up.

## Providers

| Provider | What is built | Credits |
| --- | --- | --- |
| Apollo | The real client: `GET https://api.apollo.io/api/v1/organizations/enrich`, key in `x-api-key`. | 1 per company that matches |
| RelPro | A thin adapter driven by `src/enrichment/relpro-map.ts`, which is a placeholder awaiting the vendor's documentation. | Set by the mapping |
| Vertical IQ | The same adapter, driven by `src/enrichment/viq-map.ts`. It is industry level: it is asked for a NAICS code and keeps only the provider's industry profile reference. | Set by the mapping |

While a vendor map still has placeholder (null) entries, `CRM_RELPRO=1` or `CRM_VIQ=1` stops the server at startup with a sentence naming the file. The CRM does not guess vendor endpoints. All three share one interface (`EnrichmentProvider`: what it needs, the exact fields it sends, and a company lookup). Turning providers on and the other settings are in `docs/configuration.md`.

Apollo is asked by `domain` (no "www.") and `name`; with no domain it is asked by `name` alone, and the result is used only when its city and state match the company's (a state may be a code or a name). It keeps these fields of `organization`: `id`, `name`, `website_url`, `linkedin_url`, `phone`, `industry`, `naics_codes`, `sic_codes`, `keywords` (first 10), `estimated_num_employees`, `annual_revenue` (stored in cents), `founded_year`, `street_address`, `city`, `state`, `postal_code` and `short_description`. Every other field is dropped.

Errors are told as fixed sentences and never quote the response: "Apollo refused the key" (401, 403), "Apollo needs a domain or name" (422), "Apollo's rate limit was reached; try again later" (429; `retry-after` is honoured: Apollo is paused until it has passed). The error code is read from `error_details.code`, then from the root `error_code`, and kept in the log.

Demo mode runs the real Apollo client against a built-in fake server, with in-process fakes for RelPro and Vertical IQ. Meridian Point Logistics and Saltmarsh Seafood Co are made to disagree with the CRM on purpose: their estimated revenue is far above their deposits with us, and their industries' outlook is "declining" in the fake Vertical IQ.

## What is sent, and what is kept

Only the company's legal name, website domain (the company's own, else the domain of its website), city, state and NAICS code can leave the credit union; Apollo is sent the name and domain. Nothing else is read: no member number, tax ID, account or loan number, balance, Tableau fact, deal or note. See `docs/sensitive-data.md`.

Every outbound lookup is a row in `enrichment_lookups`: provider, company, who started it, the field names and values sent, the outcome (`ok`, `no_match`, `error`, `rate_limited`, `skipped`), a plain message, the units used and the provider's error code. The row is written `pending` before the call and finished after; a finished row cannot change and none is deleted. A lookup left pending by a restart is ended at startup ("Stopped when the CRM restarted").

What comes back is kept as the latest value per company, provider and field in `company_profile_facts` (text, cents or a whole number), each linked to a source record in `source_records` (source system `enrichment:<provider>`, one import batch per lookup). A changed value replaces the latest one and bumps its version; the earlier value lives on in its source record until retention removes it. A fact the provider no longer returns is removed. Text that looks like an account, routing or Social Security number is dropped and counted in the log message.

## Caps and retention

`enrichment_usage` counts units per provider per month (in the configured time zone). `CRM_<P>_MONTHLY_CAP` refuses a lookup that would pass the cap, before anything is sent; units of lookups still in flight count. Apollo defaults to 500 a month, the others to 0 (no cap). `CRM_<P>_RETAIN_DAYS` (default 365) is each provider's licence period: the daily housekeeping deletes older facts and the source records no fact points to. A value a banker accepted lives in the company record and is untouched. The lookup log holds only what the credit union sent, so it stays. The migration lets the database delete source records of enrichment lookups and no others.

## Who may do what

- Start a lookup (`enrichment.lookupCompany`): managers and admins. The command checks the actor's role, that the provider is on, the rate-limit pause and the cap, and writes the pending log rows. The server then makes the network calls outside any transaction and writes each result with `enrichment.applyLookup`, run as `system:enrichment`. These two commands and `enrichment.abandonLookups` are internal: the JSON API refuses them.
- Accept a value (`company.acceptProfileFact`): anyone who may edit the company (admins, managers and bankers). It takes the company's version and the version of the provider value the page showed, copies the value into the company field and audits both: the company's before and after, and a second entry naming the provider, field and source record. A stale company or a suggestion that changed answers 409. It never overwrites silently: the panel shows the CRM value beside the suggestion and offers Accept only where they differ.
- See the panel: everyone who can see the company. Provider facts are directory data (`docs/teams.md`). A banker sees what was looked up but no Look up form.

Accepting maps Apollo's fields onto the company: website (and its domain), phone, industry, the first NAICS code, employees, annual revenue, founded year, street, city, state (as a two-letter code) and postal code. Name, LinkedIn, SIC codes, keywords, description and the provider's own IDs are shown but not copied. `website_domain` and `founded_year` are company columns added by this module (NAICS, revenue and employee count already existed); both are on the Edit company form.

## Pages

- The company page's "Business profile" panel groups facts by provider ("Apollo, Dec 11, 2026"), with the provider's value, the CRM's value and Accept side by side, and for managers and admins a Look up form: a checkbox per provider that is on with its units left this month, and the exact fields that will be sent. Its tables use the usual phone stacking.
- Settings, Enrichment (admins): each provider's state, whether its key is set (never the key), the mapping status, this month's use against the cap, the retention period, and the last 50 lookups with who started them and the fields sent.
