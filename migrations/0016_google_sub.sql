-- The Google account a person signs in with, by the `sub` id Google never
-- reuses. Their first sign-in records it, and another account that later holds
-- the same address is refused. Inviting a removed person again clears it, so
-- the address can be bound afresh. NULL until the next sign-in, which records it.
ALTER TABLE person ADD COLUMN google_sub TEXT;
