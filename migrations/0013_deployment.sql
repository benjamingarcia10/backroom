-- Which Backroom copy this database belongs to. The first Worker to serve
-- the database stores a fingerprint made from its own SESSION_KEY; a Worker
-- whose key makes another fingerprint is refused everything, so a second
-- copy bound to this database by mistake can neither read nor change it.
-- One row at most. A database with no row is claimed by the next Worker to
-- serve it, which is also how a database made before this table is adopted.
CREATE TABLE deployment (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  fingerprint TEXT NOT NULL,
  claimed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
