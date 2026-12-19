-- Ledger migration 0002 (D18 amendment A). Append-only.
-- The ledger's copy of how far the control database's deletion log has reached (deletion_seq) and of the
-- recovery epoch. If the control database is ever behind this copy, or the epochs differ, a rollback has
-- happened and the Worker refuses private requests until the recovery procedure has run.
CREATE TABLE control_sync (
  id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
  deletion_seq INTEGER NOT NULL CHECK (deletion_seq >= 0),
  epoch TEXT NOT NULL
);
INSERT INTO control_sync (id, deletion_seq, epoch) VALUES (1, 0, '1');
