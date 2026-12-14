-- A person offers one of their shifts, to a named coworker or to anyone
-- (to_person_id null). A coworker accepts it (taker_id), and a manager
-- approves, which moves the shift to the taker. state changes only through
-- src/worker/schedule/trade.ts. shift_version is the shift's version when it
-- was offered: once the shift is edited, the trade has ended ('changed').
CREATE TABLE trade (
  id TEXT PRIMARY KEY,
  shift_id TEXT NOT NULL REFERENCES shift (id) ON DELETE CASCADE,
  shift_version INTEGER NOT NULL,
  from_person_id TEXT NOT NULL REFERENCES person (id) ON DELETE CASCADE,
  to_person_id TEXT REFERENCES person (id) ON DELETE CASCADE,
  taker_id TEXT REFERENCES person (id) ON DELETE SET NULL,
  note TEXT,
  state TEXT NOT NULL DEFAULT 'offered' CHECK (state IN ('offered', 'accepted', 'approved', 'declined', 'cancelled', 'expired', 'changed')),
  decided_by TEXT REFERENCES person (id) ON DELETE SET NULL,
  decided_at TEXT,
  decision_note TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (state NOT IN ('accepted', 'approved') OR taker_id IS NOT NULL)
);

-- A shift has at most one offer that is still open.
CREATE UNIQUE INDEX trade_open_shift_idx ON trade (shift_id) WHERE state IN ('offered', 'accepted');
CREATE INDEX trade_state_idx ON trade (state, updated_at);
-- My trades: the trades a person offered or took.
CREATE INDEX trade_from_idx ON trade (from_person_id);
CREATE INDEX trade_taker_idx ON trade (taker_id);
