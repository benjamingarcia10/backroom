-- The hours report reads every published shift in a pay period by date, at
-- every location and for everyone. No other index on shift starts with date.
CREATE INDEX shift_date_idx ON shift (date);
