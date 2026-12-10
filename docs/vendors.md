# Vendors

Vendors are third parties the business group uses on deals: appraisers, environmental firms, title companies, attorneys, CPAs, insurance agents and surveyors. A vendor is a company, and the people who work there are contacts as usual.

## Marking a company as a vendor

A manager or admin opens a company page and uses **Mark as a vendor** in the Vendor section. A vendor has:

- One or more categories from the admin-managed choice list "Vendor categories" (seeded: Appraiser, Environmental, Title, Attorney, CPA, Insurance, Surveyor, Other).
- A status: Approved, On watch or Do not use.
- An optional review date and notes.

Bankers and managers edit categories and notes (`vendor.update`). Only managers and admins change status and review date (`vendor.setStatus`). Analysts read only. Commands: `vendor.create`, `vendor.update`, `vendor.setStatus`, all versioned and audited with the categories in the audit snapshot.

## Vendors on a deal

The deal page has a **Vendors** panel. **Add a vendor** (`dealVendor.add`) lists each approved or on-watch vendor once per category, as "Category: Vendor". Do not use vendors are not listed and the command refuses them with 409; a category the vendor does not work in is refused with 400. On-watch vendors are labelled with a warning and show an On watch pill on the deal.

An engagement holds the vendor, category, optional contact, order date, optional fee in cents, and a status:

- Ordered, then **Mark received** with a received date not before the order date (`dealVendor.receive`, which may also set the final fee).
- Ordered, then **Cancel order** (`dealVendor.cancel`).
- `dealVendor.update` changes the contact, order date and fee of an engagement that is not cancelled.

Any banker, manager or admin can work vendors on any deal, the same as other deal edits. Analysts read only.

## Lists and company page

- **Vendors** (`/vendors`) lists vendors with categories, status, review date, engagements, received count and average turnaround. Filters: category, status, and review due (review date today or earlier).
- **Vendor orders** (`/vendors/orders`) lists engagements across deals, unreceived first. Filters: overdue only, and my deals only.
- The company page Vendor section shows status, categories, review date, notes, the deals the vendor worked on, the count received and the average turnaround in days.

Turnaround is the average of received date minus order date over received engagements, computed in SQL.

## Today

When an order is more than 21 days old and not received, Today shows one line, "Vendor reports overdue: N", linking to Vendor orders filtered to overdue. Bankers count their own deals; managers and admins count every deal. The line is absent when the count is zero.

## Demo

`npm run demo` adds six vendors (one on watch and past its review date, one do not use) with engagements on demo deals, one of them overdue.
