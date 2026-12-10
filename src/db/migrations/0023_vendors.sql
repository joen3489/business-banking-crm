-- Vendor relationships (B34): a company marked as a vendor carries one or more categories, a status
-- (approved, on watch, do not use), a review date and notes. A deal's engagements record each report or
-- service ordered from a vendor: when it was ordered and received, the fee and who the contact was.
CREATE TABLE vendors (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL UNIQUE REFERENCES companies (id),
  status TEXT NOT NULL DEFAULT 'approved' CHECK (status IN ('approved', 'on_watch', 'do_not_use')),
  review_on TEXT CHECK (review_on IS NULL OR review_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  notes TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);

-- The categories (the 'vendor_category' choice list) a vendor works in; changed with the vendor.
CREATE TABLE vendor_categories (
  vendor_id TEXT NOT NULL REFERENCES vendors (id),
  category TEXT NOT NULL CHECK (length(category) > 0),
  PRIMARY KEY (vendor_id, category)
);

CREATE TABLE deal_vendors (
  id TEXT PRIMARY KEY,
  deal_id TEXT NOT NULL REFERENCES deals (id),
  vendor_id TEXT NOT NULL REFERENCES vendors (id),
  category TEXT NOT NULL CHECK (length(category) > 0),
  contact_id TEXT REFERENCES contacts (id),
  ordered_on TEXT NOT NULL CHECK (ordered_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  received_on TEXT CHECK (received_on IS NULL OR received_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  fee_cents INTEGER CHECK (fee_cents IS NULL OR fee_cents >= 0),
  status TEXT NOT NULL DEFAULT 'ordered' CHECK (status IN ('ordered', 'received', 'cancelled')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  CHECK ((status = 'received') = (received_on IS NOT NULL)),
  CHECK (received_on IS NULL OR received_on >= ordered_on)
);

CREATE INDEX deal_vendors_deal ON deal_vendors (deal_id);
CREATE INDEX deal_vendors_vendor ON deal_vendors (vendor_id, status);
CREATE INDEX deal_vendors_open ON deal_vendors (status, ordered_on);

-- Vendor categories.
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('9ad8ee0f-3a12-4668-88dd-8715d2595f42', 'vendor_category', 'appraiser', 'Appraiser', 0, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('7481aca2-46f6-454c-aa33-89f07aaca061', 'vendor_category', 'environmental', 'Environmental', 1, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('686f67c2-5897-4b1a-aa39-3550caf4f237', 'vendor_category', 'title', 'Title', 2, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('6ecdcb62-48af-4586-85a9-541f3f4b2ed3', 'vendor_category', 'attorney', 'Attorney', 3, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('5af2a397-2ea4-4806-8be3-3afc2143d9f8', 'vendor_category', 'cpa', 'CPA', 4, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('4a56960a-d2c0-443a-89f7-20bedc1d7d11', 'vendor_category', 'insurance', 'Insurance', 5, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('1df864e6-0197-44af-bb4b-39caf78d971e', 'vendor_category', 'surveyor', 'Surveyor', 6, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('9e03472d-5b0b-4ec1-8205-27870d491dd2', 'vendor_category', 'other', 'Other', 7, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
