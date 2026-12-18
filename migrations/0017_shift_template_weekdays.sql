-- The weekdays a usual shift is offered on, as the bit set 0007_tasks.sql
-- describes: bit 0 is Sunday and 127 is every day. Usual shifts made before
-- this offered themselves every day, so they keep doing so.
ALTER TABLE shift_template ADD COLUMN weekdays INTEGER NOT NULL DEFAULT 127 CHECK (weekdays BETWEEN 1 AND 127);
