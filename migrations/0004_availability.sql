-- When a person can work, by weekday. A weekday with no row is available all
-- day. 'unavailable' rules out the whole day. 'window' gives the hours the
-- person can work, and an end at or below the start runs past midnight.
CREATE TABLE availability_rule (
  person_id TEXT NOT NULL REFERENCES person (id) ON DELETE CASCADE,
  weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  kind TEXT NOT NULL CHECK (kind IN ('unavailable', 'window')),
  starts INTEGER CHECK (starts BETWEEN 0 AND 1439),
  ends INTEGER CHECK (ends BETWEEN 0 AND 1439),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (person_id, weekday),
  CHECK (
    (kind = 'unavailable' AND starts IS NULL AND ends IS NULL)
    OR (kind = 'window' AND starts IS NOT NULL AND ends IS NOT NULL AND starts <> ends)
  )
);

-- Whole days away, first_day to last_day inclusive, in the business time
-- zone. state changes only through src/worker/schedule/timeoff.ts.
CREATE TABLE time_off (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES person (id) ON DELETE CASCADE,
  first_day TEXT NOT NULL,
  last_day TEXT NOT NULL,
  note TEXT,
  state TEXT NOT NULL DEFAULT 'requested' CHECK (state IN ('requested', 'approved', 'declined', 'cancelled')),
  decided_by TEXT REFERENCES person (id) ON DELETE SET NULL,
  decided_at TEXT,
  decision_note TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (last_day >= first_day)
);

CREATE INDEX time_off_person_idx ON time_off (person_id, first_day);
CREATE INDEX time_off_state_idx ON time_off (state, last_day);
