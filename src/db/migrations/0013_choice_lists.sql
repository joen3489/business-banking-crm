-- Admin-managed choice lists. One row per value of each list in src/domain/vocab.ts. A value is
-- never deleted: archiving hides it from pickers and new records while old records keep it.
-- `locked` values are ones the code branches on: they can be relabelled and moved, not archived.
-- `value` is the stable stored key, made once from the label; `label` is what people see.
CREATE TABLE choice_values (
  id TEXT PRIMARY KEY,
  list TEXT NOT NULL,
  value TEXT NOT NULL CHECK (length(value) > 0),
  label TEXT NOT NULL CHECK (length(label) > 0),
  position INTEGER NOT NULL,
  locked INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0, 1)),
  archived_at TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (list, value),
  CHECK (locked = 0 OR archived_at IS NULL)
);

CREATE INDEX choice_values_list ON choice_values (list, position);

-- Company types
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('a76f51b0-7b74-4ab4-8d76-2213afaddf09', 'entity_type', 'llc', 'LLC', 0, 1, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('b9798810-2ad9-478f-8f6b-96efac1d5c0e', 'entity_type', 's_corp', 'S corporation', 1, 1, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('dff4ce43-dbea-44ed-baa8-f2f8e4b0a3a4', 'entity_type', 'c_corp', 'C corporation', 2, 1, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('d8a8e8e2-c77a-4201-8eff-b694be7388b8', 'entity_type', 'partnership', 'Partnership', 3, 1, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('bedab73a-0bde-45d7-afce-6d801fd20fed', 'entity_type', 'sole_proprietor', 'Sole proprietor', 4, 1, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('d9f7d324-6bc6-4062-8e93-2dc8890f8781', 'entity_type', 'nonprofit', 'Nonprofit', 5, 1, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('c307f5d6-3f9e-4474-906b-60e7da600e42', 'entity_type', 'trust', 'Trust', 6, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('01b6e898-926f-410a-8953-beb4b02c3ec1', 'entity_type', 'vendor', 'Vendor', 7, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('e79ce19e-c7e9-4fce-b28c-cfcef8e18b15', 'entity_type', 'other', 'Other', 8, 1, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
-- Roles at a company
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('7b9d5b9e-19ca-4070-811e-022d8d61fa8a', 'company_role', 'owner', 'Owner', 0, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('9414cf2a-6a49-4d23-ad54-e84f6a2837a8', 'company_role', 'officer', 'Officer', 1, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('772dd99d-541b-4067-a44a-da75c8227cb2', 'company_role', 'cfo', 'CFO', 2, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('97ab6afa-ec0b-403c-8c95-07373cd1e8b1', 'company_role', 'controller', 'Controller', 3, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('7caa4292-6b08-49a3-accd-c9bd78d1f057', 'company_role', 'bookkeeper', 'Bookkeeper', 4, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('84fbef9f-522f-46fa-a60e-d4ee3e8263f2', 'company_role', 'outside_cpa', 'Outside CPA', 5, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('463e8e55-aaab-40b5-8b18-a2baafc5f9bf', 'company_role', 'outside_attorney', 'Outside attorney', 6, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('aad72ba6-d88c-447c-8419-52aa0f8e843e', 'company_role', 'employee', 'Employee', 7, 1, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('c68101f3-b4f4-40b6-aa7f-7ebb80e0f6c7', 'company_role', 'other', 'Other', 8, 1, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
-- Deal roles
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('f083bee2-9067-4acc-a561-0ca8ba366508', 'deal_role', 'decision_maker', 'Decision maker', 0, 1, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('3d893c79-069b-44f1-b92c-6f6ca986e0fa', 'deal_role', 'borrower_signer', 'Borrower signer', 1, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('e806d109-a544-4af7-89bb-84f9c8d833aa', 'deal_role', 'guarantor', 'Guarantor', 2, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('3a9be038-6015-4f73-af53-718142d32e0e', 'deal_role', 'financial_contact', 'Financial contact', 3, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('526e6d85-658a-47a7-bd75-3ac80ac39d38', 'deal_role', 'outside_cpa', 'Outside CPA', 4, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('6bde0f9c-c2c3-4dbc-a6f8-df34eebecf81', 'deal_role', 'outside_attorney', 'Outside attorney', 5, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('a8d3e93a-5896-485c-9329-b22449d10cb7', 'deal_role', 'referrer', 'Referrer', 6, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('3697b22d-51bf-443c-ae95-f970a12fd1ef', 'deal_role', 'influencer', 'Influencer', 7, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('9fd29bdb-1a1a-4843-aaf9-f554a970bd5e', 'deal_role', 'borrower', 'Borrower', 8, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('698cbe6e-3d26-48b3-8aef-7fe211698b13', 'deal_role', 'broker', 'Broker', 9, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('02c420d3-6acb-4438-b915-f89ed3b04029', 'deal_role', 'other', 'Other', 10, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
-- Products
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('04a0edf3-cfb3-41de-8b82-d1312309adf5', 'product', 'term_loan', 'Term loan', 0, 1, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('ec711493-7714-407d-b816-3a8a51327bbf', 'product', 'line_of_credit', 'Line of credit', 1, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('b9991c57-e0f6-4a75-a14a-1f11f61cd864', 'product', 'commercial_real_estate', 'Commercial real estate', 2, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('f1e83d50-7264-495d-87d6-42dff896f54f', 'product', 'equipment', 'Equipment', 3, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('708e7fb5-fc8c-466d-b4bc-ab3f1a71c1a8', 'product', 'sba_7a', 'SBA 7(a)', 4, 1, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('48650a9d-7c0b-4a46-a53e-c1bdafdad0bd', 'product', 'sba_504', 'SBA 504', 5, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('0019071c-df1c-4ce9-88d2-078e9afbff42', 'product', 'deposits', 'Deposits', 6, 1, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('ab5d1056-cd43-4289-be8f-15a16ec65fc9', 'product', 'treasury_management', 'Treasury management', 7, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('410613a4-955b-4088-8029-b4b32c3b7bc1', 'product', 'other', 'Other', 8, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
-- Lost reasons
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('e6ad9708-1bda-4f08-b967-7c399d0ffbb1', 'lost_reason', 'chose_another_lender', 'Chose another lender', 0, 1, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('49f21adb-ad93-4073-886e-9faeadaf501d', 'lost_reason', 'withdrew', 'Withdrew', 1, 1, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('7097290e-ddb6-4931-a139-d9e21fe8b69f', 'lost_reason', 'referred_elsewhere', 'Referred elsewhere', 2, 1, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('8b05da44-0446-4c8d-943b-f703f91c300e', 'lost_reason', 'no_response', 'Stopped responding', 3, 1, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('0acb1290-65a4-44f2-bd1b-b89a36b1b3f9', 'lost_reason', 'duplicate_or_test', 'Duplicate or test', 4, 1, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('697dff15-fb4e-4bb5-b75d-b012de8f5cd6', 'lost_reason', 'other', 'Other', 5, 1, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
-- Referral source kinds
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('bd28c122-66b6-43f1-95f2-cb95aff9c63f', 'referral_kind', 'cpa', 'CPA', 0, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('ecdcb96d-6a71-4b68-8b9b-dd9e616c2e21', 'referral_kind', 'attorney', 'Attorney', 1, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('baec22cb-cfa6-4a3b-9d8a-2524bcbc7537', 'referral_kind', 'broker', 'Broker', 2, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('403f78d6-4b4b-474f-a862-49753973a06f', 'referral_kind', 'existing_member', 'Existing member', 3, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('9fcd24dd-4680-4c68-9152-5a1a7d62bb06', 'referral_kind', 'employee', 'Employee', 4, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('80fb3dfa-117b-44db-b823-7f8cc4dffa46', 'referral_kind', 'partner_lender', 'Partner lender', 5, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('ecfc26a5-ad60-4818-9aac-20c2da1845b0', 'referral_kind', 'website', 'Website', 6, 1, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('a0b10d79-ec47-4c03-b42f-a2b3e638933e', 'referral_kind', 'event', 'Event', 7, 1, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('03ff5211-efea-4552-af10-0627678df39d', 'referral_kind', 'campaign', 'Campaign', 8, 1, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('0ac2a39e-5731-47c5-82d2-c617dd77c16c', 'referral_kind', 'other', 'Other', 9, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
-- Task types
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('a08f2a85-45ec-444c-8a61-bd6aef4a9f17', 'task_type', 'call', 'Call', 0, 1, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('e7a51639-6bd2-4446-8db5-912c155edeef', 'task_type', 'email', 'Email', 1, 1, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('22c45289-9376-46bf-a285-4c0e29ad290d', 'task_type', 'follow_up', 'Follow-up', 2, 1, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('06f4c924-31d5-427f-b790-64b70e170d83', 'task_type', 'document_request', 'Document request', 3, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('92ffcbe8-a931-439c-a961-5774f2da4d44', 'task_type', 'annual_review', 'Annual review', 4, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('adbc1591-42f1-470f-8296-39f13de4370b', 'task_type', 'referral_thanks', 'Thank the referrer', 5, 1, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('d6db0773-de0b-42ba-a4f4-fc921af1a216', 'task_type', 'other', 'Other', 6, 1, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
-- Call outcomes
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('d75fcfeb-b028-439e-9fe1-d828a5fbc93f', 'call_outcome', 'connected', 'Connected', 0, 1, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('85c1f2c9-8b84-4832-b1bc-f3373507ae33', 'call_outcome', 'left_voicemail', 'Left voicemail', 1, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('83f88e25-0de4-4caf-bedc-b5734eabcb0e', 'call_outcome', 'no_answer', 'No answer', 2, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('e51b6b5b-ca49-4eb0-8606-16ef9756d282', 'call_outcome', 'wrong_number', 'Wrong number', 3, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
-- Payment frequencies
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('c2a01046-89e3-43e8-9898-1a72e75c657d', 'payment_frequency', 'monthly', 'Monthly', 0, 1, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('c17c46ee-051a-4762-9b32-3e699d04ec5a', 'payment_frequency', 'quarterly', 'Quarterly', 1, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('331257f8-d6d9-4bd0-8723-69475c059b95', 'payment_frequency', 'semiannual', 'Semiannual', 2, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('b7bb4ab4-04f5-4f08-a78a-95ac0c89987b', 'payment_frequency', 'annual', 'Annual', 3, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
INSERT INTO choice_values (id, list, value, label, position, locked, created_at, updated_at) VALUES ('9947e7fe-ffbf-473f-a6d1-56cb83de81ca', 'payment_frequency', 'at_maturity', 'At maturity', 4, 0, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z');
