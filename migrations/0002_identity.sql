-- Named shifts a manager drops onto the schedule. A null location means the
-- template is offered at every location. ends at or below starts means the
-- shift ends after midnight.
CREATE TABLE shift_template (
  id TEXT PRIMARY KEY,
  location_id TEXT REFERENCES location (id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  starts INTEGER NOT NULL CHECK (starts BETWEEN 0 AND 1439),
  ends INTEGER NOT NULL CHECK (ends BETWEEN 0 AND 1439),
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- A date with its own hours or a closure. A null location means every
-- location. opens and closes are both null on a closed day.
CREATE TABLE special_day (
  id TEXT PRIMARY KEY,
  location_id TEXT REFERENCES location (id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  label TEXT NOT NULL,
  opens INTEGER CHECK (opens BETWEEN 0 AND 1439),
  closes INTEGER CHECK (closes BETWEEN 0 AND 1439),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK ((opens IS NULL) = (closes IS NULL))
);

CREATE INDEX special_day_date_idx ON special_day (date);
-- One entry per date for each location, and one for "every location".
CREATE UNIQUE INDEX special_day_place_idx ON special_day (date, coalesce(location_id, ''));
