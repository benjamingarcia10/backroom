-- The business's Google account that owns every person's calendar. One row at
-- most, and none while the calendar is not connected. Both tokens are sealed
-- with AES-GCM under a key derived from TOKEN_KEY, never stored in the clear.
-- state 'reconnect' means Google refused the refresh token: sync waits for the
-- owner to connect again. paused_until is set while Google is down or rate
-- limiting, so ticks before it send nothing. left_behind is a JSON array of
-- accounts replaced by this one, whose calendars stay in those accounts until
-- the owner deletes them there.
CREATE TABLE calendar_account (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  email TEXT NOT NULL,
  refresh_token TEXT NOT NULL,
  access_token TEXT,
  access_expires_at TEXT,
  state TEXT NOT NULL DEFAULT 'connected' CHECK (state IN ('connected', 'reconnect')),
  connected_by TEXT REFERENCES person (id) ON DELETE SET NULL,
  connected_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  paused_until TEXT,
  left_behind TEXT NOT NULL DEFAULT '[]'
);

-- One person's calendar, made by the account named in account_email.
-- shared_with is the address that holds read access, or null while it is not
-- shared yet (or never, for the account's own owner). problem is why sharing
-- failed in a way only a person can fix.
CREATE TABLE calendar_link (
  person_id TEXT PRIMARY KEY REFERENCES person (id) ON DELETE CASCADE,
  account_email TEXT NOT NULL,
  calendar_id TEXT NOT NULL,
  summary TEXT NOT NULL,
  shared_with TEXT,
  problem TEXT CHECK (problem IN ('address_refused')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Where a shift's event may exist. A row is written before the call that
-- creates the event, so a crash never leaves an event the app does not know
-- about. body is what was last sent, or null while that is unknown. No foreign
-- key to shift: the row outlives a removed shift until its event is deleted.
CREATE TABLE calendar_event (
  shift_id TEXT NOT NULL,
  calendar_id TEXT NOT NULL,
  body TEXT,
  PRIMARY KEY (shift_id, calendar_id)
);

CREATE INDEX calendar_event_calendar_idx ON calendar_event (calendar_id);

-- One row per person or shift whose calendar may be out of date. A later
-- change to the same subject bumps generation instead of adding a row, so ten
-- edits cost one call. next_attempt_at '' means due now. claim marks the run
-- that holds the row until next_attempt_at, its lease. failed_at is set when
-- the row gave up after its last attempt: it is not sent again until a new
-- change to its subject, a reconnect or the owner's Resync.
CREATE TABLE sync_outbox (
  kind TEXT NOT NULL CHECK (kind IN ('person', 'shift')),
  subject_id TEXT NOT NULL,
  generation INTEGER NOT NULL DEFAULT 1,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL DEFAULT '',
  claim TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  failed_at TEXT,
  PRIMARY KEY (kind, subject_id)
);

-- Rows that stopped are left out, so a tick never reads them.
CREATE INDEX sync_outbox_due_idx ON sync_outbox (next_attempt_at) WHERE failed_at IS NULL;
