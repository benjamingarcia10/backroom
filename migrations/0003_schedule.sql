-- One week of one location's schedule. A week with no row is an empty draft.
-- The id is the location id, an underscore and the week's first day, so two
-- requests that create the same week at once write the same row.
CREATE TABLE schedule_week (
  id TEXT PRIMARY KEY,
  location_id TEXT NOT NULL REFERENCES location (id) ON DELETE CASCADE,
  week_start TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'draft' CHECK (state IN ('draft', 'published')),
  published_at TEXT,
  published_by TEXT REFERENCES person (id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (location_id, week_start)
);

-- A shift belongs to the date it starts on. ends at or below starts means it
-- ends the next day. Hours are never stored: they come from starts and ends.
-- version goes up by one on every change, and a save names the version it read.
CREATE TABLE shift (
  id TEXT PRIMARY KEY,
  week_id TEXT NOT NULL REFERENCES schedule_week (id) ON DELETE CASCADE,
  person_id TEXT NOT NULL REFERENCES person (id),
  date TEXT NOT NULL,
  starts INTEGER NOT NULL CHECK (starts BETWEEN 0 AND 1439),
  ends INTEGER NOT NULL CHECK (ends BETWEEN 0 AND 1439),
  note TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (starts <> ends)
);

CREATE INDEX shift_week_idx ON shift (week_id);
CREATE INDEX shift_person_date_idx ON shift (person_id, date);
