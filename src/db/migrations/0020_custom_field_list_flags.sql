-- Two admin flags on a custom field: `filterable` adds it to the filter form of its record type's
-- list page, and `show_in_list` adds a column for it to that list.
ALTER TABLE custom_fields ADD COLUMN filterable INTEGER NOT NULL DEFAULT 0 CHECK (filterable IN (0, 1));
ALTER TABLE custom_fields ADD COLUMN show_in_list INTEGER NOT NULL DEFAULT 0 CHECK (show_in_list IN (0, 1));
