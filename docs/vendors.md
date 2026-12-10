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
- `dealVendor.update` changes the category, contact, order date and fee of an engagement that is not cancelled. The category can only move to one the vendor works in (400 otherwise).

The contact must currently work at the vendor's company (an open company-contact role), or the command refuses with 400. Instead of choosing one, `newContactName` creates a contact at the vendor (role Other) and uses it; giving both is refused. The form lists vendor contacts as "Name (Vendor)" and has a field for a new contact. Each line has an **Edit** form until it is cancelled.

Any banker, manager or admin can work vendors on any deal, the same as other deal edits. Analysts read only.

## Lists and company page

- **Vendors** (`/vendors`) lists vendors with categories, status, review date and the scorecard below. Filters: category, status, and review due (review date today or earlier).
- **Vendor orders** (`/vendors/orders`) lists engagements across deals, unreceived first. Filters: overdue only, and my deals only.
- The company page Vendor section shows status, categories, review date, notes, the scorecard and the deals the vendor worked on.
- **Download CSV** on both lists (`/vendors.csv`, `/vendors/orders.csv`) exports every row the current filters match, not just the page. Orders export the fee in cents.

## Scorecard

Over engagements ordered in the last 12 months, computed in SQL: engagement count; received on time (received within 21 days of the order, as a percent of received); average and median turnaround in days (received minus ordered); average fee over engagements not cancelled that have a fee; cancelled count. Anything with no data shows a dash.

## Review reminders

The daily housekeeping run (at start and every 24 hours) opens a task "Review vendor <name>" (type Annual review, due on the review date, linked to the company) when a vendor's review date is within 14 days or past. The key `vendor_review:<vendor id>:<review date>` keeps it to one task per vendor per date. The owner is the manager or admin who added the vendor when still active, otherwise the first active manager. Vendors marked do not use get none. When a manager moves or clears the review date (or sets do not use), the open task for the old date is cancelled in the same command; the run also cancels any left over. The run is the command `vendor.reviewSweep`, which only the system actor may use.

## Today

When an order is more than 21 days old and not received, Today shows one line, "Vendor reports overdue: N", linking to Vendor orders filtered to overdue. Bankers count their own deals; managers and admins count every deal. The line is absent when the count is zero.

## Demo

`npm run demo` adds six vendors (one on watch and past its review date, one do not use) with engagements on demo deals, one of them overdue.

## Team visibility

Vendors are a shared directory, but engagements belong to a deal, so every engagement list, count and figure reads through `visibleSql` on `deal_vendors`. Another team's engagements never appear in the vendor list's overdue column, the scorecard, Vendor orders, the CSV files, the company page's vendor panel, Today's overdue line or turnaround. A deal the viewer cannot see answers 404, and so does an engagement route or command for it.
