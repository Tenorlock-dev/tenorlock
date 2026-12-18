-- Disposable demo only. Adds UTC due dates measured from the fixed synthetic clock 2026-12-18T00:00:00Z.
-- Format is exactly YYYY-MM-DDTHH:MM:SSZ. NULL means no date was recorded; open rows without one make
-- the schedule fail explicitly (schedule_incomplete) instead of being guessed or dropped.
-- strftime() round-trips only a real calendar time in exactly that format (2026-02-30 fails). IS, not =,
-- so text strftime cannot parse (NULL) fails too. Hour 24 is excluded separately because some SQLite builds
-- keep 24:00:00 as is. D1 limits GLOB pattern length, so the format is not checked with one long GLOB.
ALTER TABLE demo_obligations ADD COLUMN due_at TEXT
  CHECK(due_at IS NULL OR (strftime('%Y-%m-%dT%H:%M:%SZ', due_at) IS due_at AND substr(due_at, 12, 2) < '24'));
UPDATE demo_obligations SET due_at = '2026-12-17T00:00:00Z' WHERE id = '01'; -- day -1, overdue
UPDATE demo_obligations SET due_at = '2026-12-18T00:00:00Z' WHERE id = '02'; -- day 0, window start
UPDATE demo_obligations SET due_at = '2026-12-25T00:00:00Z' WHERE id = '03'; -- day 7, 7-day window end
UPDATE demo_obligations SET due_at = '2026-12-26T00:00:00Z' WHERE id = '04'; -- day 8
UPDATE demo_obligations SET due_at = '2027-01-17T00:00:00Z' WHERE id = '05'; -- day 30, 30-day window end
