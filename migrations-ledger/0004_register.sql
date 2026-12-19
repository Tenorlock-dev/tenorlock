-- P5 register (2026-12-18, D19).

-- A guarded write starts its batch by inserting one row here: 1 when its precondition holds, 0 when it
-- does not. A 0 fails this CHECK and rolls the whole batch back, so a stale revision, a changed ledger
-- or an already applied import never leaves a partial write. The batch deletes its row before it ends,
-- so the table is always empty between batches. It holds no workspace data.
CREATE TABLE write_guard (
  ok INTEGER NOT NULL CONSTRAINT write_guard_failed CHECK (ok = 1)
);

CREATE INDEX obligations_wallet_asset ON obligations(workspace_id, wallet_id, asset_id, status);
CREATE INDEX observations_latest ON observations(workspace_id, wallet_id, asset_id, observed_at);
CREATE INDEX import_batches_status ON import_batches(workspace_id, status, created_at);
