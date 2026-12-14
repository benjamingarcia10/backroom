-- A shared store device, such as the tablet at the counter. It stays signed
-- in as its location until a manager revokes it. token_hash is a keyed hash
-- of the random token in the device's cookie, and becomes null on revoke.
-- acting_person_id is whoever entered their PIN last, until acting_until.
-- pin_failures counts wrong PINs in the window that ends at pin_window_ends,
-- which opens with the first wrong PIN; only time clears it.
CREATE TABLE device (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  location_id TEXT NOT NULL REFERENCES location (id) ON DELETE CASCADE,
  token_hash TEXT UNIQUE,
  enrolled_by TEXT REFERENCES person (id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  acting_person_id TEXT REFERENCES person (id) ON DELETE SET NULL,
  acting_until TEXT,
  pin_failures INTEGER NOT NULL DEFAULT 0,
  pin_window_ends TEXT,
  pin_locked_until TEXT
);

-- pin_hash already exists from 0001. Each person's PIN is hashed with a salt
-- of their own. pin_failures counts wrong tries since the last right one.
ALTER TABLE person ADD COLUMN pin_salt TEXT;
ALTER TABLE person ADD COLUMN pin_failures INTEGER NOT NULL DEFAULT 0;
ALTER TABLE person ADD COLUMN pin_locked_until TEXT;

-- The device an action was taken on, beside the person who took it.
ALTER TABLE audit_event ADD COLUMN device_id TEXT REFERENCES device (id) ON DELETE SET NULL;
