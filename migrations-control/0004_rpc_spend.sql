-- The control copy of each RPC window's spend (D32). Every reservation takes a unit here first, then in the ledger's
-- rpc_budget (ledger migration 0007), and both must be under the cap. A restore of either database alone therefore
-- cannot reopen a consumed window: the store that was not restored still holds the higher count. A restore of both
-- to one older point is the dual-rollback case, which the recovery checkpoint (D32 item 2) is to detect. An expired
-- window cannot reopen at all: its fixed expiry is a time, and no restore changes the clock.
CREATE TABLE rpc_spend (
  budget_id TEXT PRIMARY KEY NOT NULL CHECK (length(budget_id) BETWEEN 1 AND 64),
  used INTEGER NOT NULL CHECK (used BETWEEN 1 AND 1000)
);
