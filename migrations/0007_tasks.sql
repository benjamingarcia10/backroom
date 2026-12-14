-- Weekdays are a bit set: bit 0 is Sunday and bit 6 is Saturday, so 127 is
-- every day. A date is in the business time zone, a timestamp is UTC.

-- A checklist a location runs on chosen weekdays. The business names the
-- kind, such as Opening or Closing.
CREATE TABLE checklist_template (
  id TEXT PRIMARY KEY,
  location_id TEXT NOT NULL REFERENCES location (id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  weekdays INTEGER NOT NULL DEFAULT 127 CHECK (weekdays BETWEEN 0 AND 127),
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX checklist_template_location_idx ON checklist_template (location_id);

CREATE TABLE checklist_item (
  id TEXT PRIMARY KEY,
  template_id TEXT NOT NULL REFERENCES checklist_template (id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  position INTEGER NOT NULL
);

CREATE INDEX checklist_item_template_idx ON checklist_item (template_id, position);

-- One day's copy of a template. Its name and items are copied when it is
-- created, so a later edit to the template never changes it. The id is the
-- template id, an underscore and the date, so creating a day twice writes
-- the same row.
CREATE TABLE checklist_run (
  id TEXT PRIMARY KEY,
  template_id TEXT REFERENCES checklist_template (id) ON DELETE SET NULL,
  location_id TEXT NOT NULL REFERENCES location (id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  name TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE UNIQUE INDEX checklist_run_day_idx ON checklist_run (template_id, date);
CREATE INDEX checklist_run_date_idx ON checklist_run (date);

-- done_by and done_at are both set when the item is ticked and both null when it is not.
CREATE TABLE checklist_run_item (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES checklist_run (id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  position INTEGER NOT NULL,
  done_by TEXT REFERENCES person (id) ON DELETE SET NULL,
  done_at TEXT
);

CREATE INDEX checklist_run_item_run_idx ON checklist_run_item (run_id, position);

-- A task that is created again on chosen weekdays.
CREATE TABLE recurring_task (
  id TEXT PRIMARY KEY,
  location_id TEXT NOT NULL REFERENCES location (id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  weekdays INTEGER NOT NULL CHECK (weekdays BETWEEN 1 AND 127),
  created_by TEXT REFERENCES person (id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  removed_at TEXT
);

-- One thing to do on one date at one location, and optionally on one shift.
-- A task made by a recurring task has the id of that task, an underscore and
-- the date. A removed task keeps its row, so a rerun does not bring it back.
CREATE TABLE task (
  id TEXT PRIMARY KEY,
  location_id TEXT NOT NULL REFERENCES location (id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  title TEXT NOT NULL,
  shift_id TEXT REFERENCES shift (id) ON DELETE SET NULL,
  recurring_task_id TEXT REFERENCES recurring_task (id) ON DELETE SET NULL,
  done_by TEXT REFERENCES person (id) ON DELETE SET NULL,
  done_at TEXT,
  created_by TEXT REFERENCES person (id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  removed_at TEXT
);

CREATE INDEX task_date_idx ON task (date);
CREATE INDEX task_shift_idx ON task (shift_id);
CREATE UNIQUE INDEX task_recurring_day_idx ON task (recurring_task_id, date);
