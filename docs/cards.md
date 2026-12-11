# Business cards

A banker turns a business card into a contact, the event where they met, and a follow-up task, in two steps and without any script. The reader is deterministic: fixed rules, no AI service, no cloud, no new dependency. The same text always gives the same fields.

## Pages

- `GET /cards/new` ("Scan a business card", writers only): a "Card text" box, an optional company, and the event picker with a "new event" name and date. It is linked from the New menu (Business card), from Today (Scan a card) and from a company's people section ("Add a card for this company", which preselects the company). On an iPhone use Live Text, on Android use Lens to copy the card's text; a QR code on the card is a vCard, which the camera shows as text to paste. In demo mode only, "Try a sample card" fills the box with a fictional card.
- `POST /cards/read` shows the review page: first and last name, title, up to six emails, up to six phones each with a Mobile or Work type, the company (an existing one, matched by its printed name or by the domain of its emails and website, or a new name with website and address), the event, a note holding every line the reader did not use, and the follow-up (a task "Follow up with <name>", on by default, due two business days out by the holiday calendar, yours). The page writes nothing.
- Likely existing contacts are listed on the review page (same email, same phone, or same name at the same company). Each is an "Add to this contact" choice. The default is "Create a new contact", except when the email matches exactly, which defaults to that contact. Nothing is merged unless the banker submits that choice.
- `POST /cards` runs `card.save` and lands on the contact with "Card saved. Follow-up due <date>." A refused save (for example a duplicate company name, which shows "Create anyway", or a number the sensitive screen refuses) shows the review page again with the banker's input kept and the reason in the banner.

## Photo and optional text reading

`/cards/new` also has a "Photo of the card" file field (`accept="image/*" capture="environment"`, so a phone opens its camera). The form posts as `multipart/form-data`; `POST /cards/read` is a raw route that checks the CSRF field before it writes any file.

- The photo is streamed to a temporary file under `CRM_CARD_PHOTOS_DIR`, default a `card-photos` folder beside the database (the ignored `data/` folder), in a folder of the uploader's own, named by a random 32-character token that the review form carries as `photoToken`. Only JPEG, PNG, WebP and HEIC are accepted, judged by the file's first bytes, up to 15 MB. The photo is never in the database. It is deleted after the card is saved, and a file older than one hour is deleted when any photo is stored or read, every ten minutes while the server runs, and at startup. A token works only for the person who uploaded it.
- On save, with files on (`CRM_MS_FILES=1`, or demo mode), the photo goes to the contact's OneDrive folder as `Business card <name> <date>.<ext>`: the folder is the contact's linked folder, or is created under `CRM_MS_FILES_PARENT` and linked first, the way the files module does it (see `docs/files.md`). The name is screened for account, routing and Social Security numbers before any Microsoft call, and the upload is logged on the timeline as a normal file entry. If OneDrive refuses (for example the banker has not connected Outlook), the card is still saved and the contact page says "The photo was not kept" and why.
- With files off the photo is not kept. The review page says "The photo is not kept because OneDrive files are off", and the rest of the flow works.

Reading text from the photo is off unless IT sets `CRM_OCR=1`. The program is `CRM_OCR_COMMAND` (default `tesseract`), run as `<command> <image path> stdout` through `node:child_process` `execFile` with an argument list, so no shell sees the file path. It has a 20 second limit, a 256 KB output limit, and the environment `LANG` and `OMP_THREAD_LIMIT=1`. Tesseract is a system program that IT installs (see `docs/self-hosting.md`); the CRM bundles nothing.

- When reading is on, a photo is posted and the Card text box is empty, the text found fills Card text and the reader runs as usual. The banker still reviews every field.
- When reading is off, the program is missing, it fails, times out or finds no text, the page says why and asks for pasted text, with the photo kept for the save. It never answers 500.
- Startup logs "Card photo text reading is on, using ..." or says the program was not found; `/healthz` is unaffected either way.
- In demo mode reading stays off unless the environment says otherwise. Tests use the stand-in programs in `test/fixtures/fake-ocr*.mjs`.

## The reader

`src/domain/card-parse.ts` (plain text), `card-vcard.ts` (vCard 2.1, 3.0, 4.0: folded lines, N, FN, ORG, TITLE, EMAIL, TEL with types, URL, ADR, NOTE, quoted-printable), `card-lines.ts` and `card-types.ts`. Pure functions with no I/O.

- Plain text is read line by line. Emails, websites and phones are taken from anywhere in a line. Phones keep a label from before or after the number: M, Mobile, Cell become mobile; O, Office, T, Tel, Direct, D become work; F and Fax are not saved as phones (the fax line goes to the note). Bars, bullets and stars split a line.
- An address line has a street suffix, a P.O. box, a suite, or "ST 12345". A line ending in a legal ending (LLC, Inc, Corp, Co., LLP, PLLC, PC, Group, Partners, Holdings, Bank, Credit Union) is the company. A line with a title word (President, CEO, Owner, Partner, Vice President, Director, Manager, Controller, Officer, Broker, CPA, Attorney and others) is the title. The name is the first line left of two to four words made of letters (hyphen, apostrophe and period allowed); "Name, CPA, CFP" and "Name CPA" send the credentials to the title; an all-capitals name becomes capitalised.
- With no company line, the email or website domain is matched to an existing company; a printed name is matched to an existing company ignoring its legal ending. Free mail domains never match.
- Everything not used is returned as "unused text" and kept in the review note, so nothing disappears. Golden cards are in `test/fixtures/cards/` (each `.txt` or `.vcf` beside its expected `.json`; `UPDATE_GOLDEN=1` rewrites them).

## Events

`events` (migration `0039_events.sql`): name, date held, location, archived. The table is part of the shared directory (no `unit_id`), like companies. Anyone who writes adds an event, on the card form or with `event.create`; admins rename and archive at Settings, Events (`event.update`, `event.archive`, `event.restore`). The picker lists events from the last 60 days newest first, then older ones by name; archived events are left out.

Meeting someone is work, so it is an activity: "Met at <event> on <date>" on the contact and, when known, its company, with the new `activities.event_id` column. It takes the banker's team stamp and follows team visibility like any activity (a column rather than a link table, because an activity has at most one event and the timeline already joins it). Without an event, the card logs a note "Business card received".

- `/events` lists active events with the number of people the viewer can see were met there.
- `/events/:id` lists those people with their company, who met them and the follow-up: Open (with the due date), Done, or Missing. The follow-up is the contact's first follow-up task, created at or after the meeting, that the viewer can see. A meeting in another team's walled sight is not listed or counted.
- A timeline entry with an event links to it.

## Command

`card.save` (admins, managers, bankers) runs in one transaction through nested commands: `event.create` for a new event, `company.create` for a new company, then either `contact.create` (first email, role "other" at the company) or, for a chosen contact, `contactMethod.add` for each email or phone it does not already have, `contact.update` to fill an empty title, and `companyContact.add` to link a company. It never overwrites a value; a different title is added to the meeting's note as "Title on the card: <title>". Then `activity.log` writes the meeting (with `eventId`) and the follow-up task. Creating a second contact with an email that already exists is refused (409) unless the review page's explicit "Create a new contact" choice or "Create anyway" was submitted. Every text passes the sensitive screen: a number it refuses, in the pasted text or in the note, is refused with the usual message and nothing is saved.
