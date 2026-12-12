-- Import pipeline and stage mappings. An admin maps a HubSpot pipeline to a CRM pipeline and a HubSpot
-- stage to a CRM stage; a stage mapping is stored under its CRM pipeline (`<pipeline id>|<stage text>`).
-- SQLite cannot change a CHECK, so the table is rebuilt with the wider list, then HubSpot's
-- out-of-the-box sales pipeline and stages are mapped to the nearest Commercial lending ones.
CREATE TABLE import_mappings_new (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('lost_reason', 'product', 'owner', 'contact_role', 'pipeline', 'stage')),
  source_value TEXT NOT NULL CHECK (length(source_value) > 0),
  target TEXT NOT NULL CHECK (length(target) > 0),
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (kind, source_value)
);

INSERT INTO import_mappings_new SELECT * FROM import_mappings;
DROP TABLE import_mappings;
ALTER TABLE import_mappings_new RENAME TO import_mappings;

INSERT INTO import_mappings (id, kind, source_value, target, created_at, updated_at) VALUES
  ('3a9c0350-48f5-4bf8-8010-8103e692a8a5', 'pipeline', 'sales pipeline', '21081ae9-7cc9-4906-aa9f-d57b005aae6e', '2026-12-12T00:00:00.000Z', '2026-12-12T00:00:00.000Z'),
  ('8e25fc26-9355-4181-969c-9c92a1077422', 'stage', '21081ae9-7cc9-4906-aa9f-d57b005aae6e|appointment scheduled', 'a90afb34-bc98-4adc-88fb-6dd534735723', '2026-12-12T00:00:00.000Z', '2026-12-12T00:00:00.000Z'),
  ('bb2a6a6c-7c1d-4780-942d-2e344e04a5de', 'stage', '21081ae9-7cc9-4906-aa9f-d57b005aae6e|qualified to buy', 'a623ae4f-8e19-46c6-aed7-4ec39c7271b7', '2026-12-12T00:00:00.000Z', '2026-12-12T00:00:00.000Z'),
  ('be749132-f646-4674-8843-9d443df5a93f', 'stage', '21081ae9-7cc9-4906-aa9f-d57b005aae6e|presentation scheduled', 'fc2771e2-2315-43d2-adb9-aa2bb7ffd4a3', '2026-12-12T00:00:00.000Z', '2026-12-12T00:00:00.000Z'),
  ('bc99867a-29f4-4255-abea-f6bef9c8b775', 'stage', '21081ae9-7cc9-4906-aa9f-d57b005aae6e|decision maker bought-in', '9a610ecb-98d0-43e7-8fcf-3babfad4dc09', '2026-12-12T00:00:00.000Z', '2026-12-12T00:00:00.000Z'),
  ('f0d3651a-5f9f-4eb8-aa97-5e9806922750', 'stage', '21081ae9-7cc9-4906-aa9f-d57b005aae6e|contract sent', '85437459-3834-42c4-a60b-e2649fa991f1', '2026-12-12T00:00:00.000Z', '2026-12-12T00:00:00.000Z'),
  ('f5c99f45-42b7-482a-a612-67a6e69a6826', 'stage', '21081ae9-7cc9-4906-aa9f-d57b005aae6e|closed won', 'ca0173e4-50a5-49a4-9466-1fabd62fef96', '2026-12-12T00:00:00.000Z', '2026-12-12T00:00:00.000Z'),
  ('4ee62815-735c-4818-ad18-edc6de6aa08f', 'stage', '21081ae9-7cc9-4906-aa9f-d57b005aae6e|closed lost', '9902ce38-b874-4511-8e37-a6d8300ae0b1', '2026-12-12T00:00:00.000Z', '2026-12-12T00:00:00.000Z');
