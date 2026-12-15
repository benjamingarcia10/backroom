-- A turn on a shared device ends TURN_MAX_MINUTES after the PIN was entered,
-- however busy the person keeps it. acting_until never passes it. A row with
-- none has nobody acting, so a turn begun before this column has ended.
ALTER TABLE device ADD COLUMN acting_turn_ends TEXT;
