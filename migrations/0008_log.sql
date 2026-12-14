-- The shift log. A business defines its own fields; staff fill them in for
-- the day they work at a location. A date is in the business time zone, a
-- timestamp is UTC.

-- A field's kind never changes once it exists, so every entry recorded under
-- it stays readable. A field is archived, never deleted, so its entries keep
-- their field and show under its current label.
CREATE TABLE log_field (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('number', 'text', 'yes_no', 'times')),
  required INTEGER NOT NULL DEFAULT 0 CHECK (required IN (0, 1)),
  min REAL,
  max REAL,
  position INTEGER NOT NULL DEFAULT 0,
  archived_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- One person's value for one field on the day they worked at one location.
-- The value is JSON: a number, a string, true or false, or a list of UTC
-- timestamps in order. The key's first two columns serve a field's trend
-- over a range of dates.
CREATE TABLE log_entry (
  id TEXT PRIMARY KEY,
  field_id TEXT NOT NULL REFERENCES log_field (id),
  date TEXT NOT NULL,
  person_id TEXT NOT NULL REFERENCES person (id),
  location_id TEXT NOT NULL REFERENCES location (id) ON DELETE CASCADE,
  value TEXT NOT NULL CHECK (json_valid(value)),
  updated_by TEXT REFERENCES person (id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE UNIQUE INDEX log_entry_key_idx ON log_entry (field_id, date, person_id, location_id);
CREATE INDEX log_entry_date_idx ON log_entry (date);
