-- Which copy this database was set up for, by the name of its Worker. The
-- setup and deploy scripts write it once, before the copy first serves, and
-- read it before they migrate, deploy or re-bind: a database marked for one
-- copy is never touched on behalf of another. The Worker itself neither reads
-- nor writes it; what the Worker checks is the fingerprint in `deployment`.
-- One row at most.
CREATE TABLE database_owner (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  worker TEXT NOT NULL,
  stamped_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
