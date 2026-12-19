-- P6A (D20): the chain reader's records. Append-only, like every migration here.

-- Each asset verification that actually ran (MVP-PLAN §10), with the block it ran at. Public chain data only:
-- no workspace, wallet or address. A mismatch disables the asset until the owner reviews it.
CREATE TABLE asset_checks (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36 AND substr(id, 1, 4) = 'chk_'),
  asset_id TEXT NOT NULL REFERENCES assets(asset_id),
  checked_at TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('verified', 'mismatch', 'unavailable', 'chain_mismatch')),
  block_number TEXT,
  block_hash TEXT,
  code_present INTEGER CHECK (code_present IS NULL OR code_present IN (0, 1)),
  decimals INTEGER,
  symbol TEXT CHECK (symbol IS NULL OR length(symbol) <= 64),
  detail TEXT CHECK (detail IS NULL OR length(detail) <= 120),
  source_id TEXT NOT NULL,
  effect TEXT NOT NULL CHECK (effect IN ('none', 'disabled', 'promoted'))
);
CREATE INDEX asset_checks_asset ON asset_checks(asset_id, checked_at);

-- Daily RPC counters for the provider-key trigger (MVP-PLAN §14: more than 1% of calls rate-limited or failing).
-- Counts only: no workspace, wallet, address or amount.
CREATE TABLE rpc_usage (
  day TEXT NOT NULL CHECK (length(day) = 10),
  source_id TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('ok', 'rpc_unavailable', 'rpc_rate_limited', 'rpc_invalid_response', 'chain_mismatch', 'cached')),
  reads INTEGER NOT NULL CHECK (reads >= 0),
  requests INTEGER NOT NULL CHECK (requests >= 0),
  PRIMARY KEY (day, source_id, outcome)
);

-- Reorg detection looks up stored observations by block number.
CREATE INDEX observations_block ON observations(workspace_id, block_number);
