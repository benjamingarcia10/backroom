-- The pulse counts a person's unread live posts every 30 seconds on every open
-- page. Without this index that count read every post ever written. Posts with
-- no last day sit under NULL, so `expires_on IS NULL OR expires_on >= today`
-- is two searches of this index and past posts are never read.
CREATE INDEX announcement_expires_idx ON announcement (expires_on);
