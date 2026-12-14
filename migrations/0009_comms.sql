-- A post from a manager to the whole team. body is Markdown. expires_on is
-- the last date, in the business time zone, on which staff see the post. A
-- null expires_on means the post stays until someone deletes it.
CREATE TABLE announcement (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  expires_on TEXT,
  author_person_id TEXT REFERENCES person (id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX announcement_feed_idx ON announcement (pinned DESC, created_at DESC);

-- One row per person who has read a post. The key makes a second press of
-- the button a no-op.
CREATE TABLE announcement_ack (
  announcement_id TEXT NOT NULL REFERENCES announcement (id) ON DELETE CASCADE,
  person_id TEXT NOT NULL REFERENCES person (id) ON DELETE CASCADE,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (announcement_id, person_id)
);

CREATE INDEX announcement_ack_person_idx ON announcement_ack (person_id);

-- A procedure or policy. body is Markdown. position orders the contents.
-- revision counts saves, so an editor can tell its copy has gone stale.
CREATE TABLE handbook_page (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 0,
  updated_by_person_id TEXT REFERENCES person (id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX handbook_page_position_idx ON handbook_page (position);
