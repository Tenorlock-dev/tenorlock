-- TENORLOCK private ledger, migration 0001 (MVP-PLAN §8). Append-only: later changes go in new files.
-- No business data is seeded here. The only rows inserted are the two public asset identifiers.
-- Every workspace-owned table has workspace_id NOT NULL, and cross-table references use the composite
-- key (workspace_id, id), so a row cannot point at another workspace's wallet or agent.
-- Times are UTC text (YYYY-MM-DDTHH:MM:SSZ). Amounts are canonical atomic decimal TEXT.

CREATE TABLE operators (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36 AND substr(id, 1, 4) = 'opr_'),
  access_sub TEXT NOT NULL UNIQUE CHECK (length(access_sub) BETWEEN 1 AND 200),
  email TEXT NOT NULL CHECK (length(email) BETWEEN 3 AND 254),
  created_at TEXT NOT NULL
);

CREATE TABLE workspaces (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36 AND substr(id, 1, 4) = 'wsp_'),
  operator_id TEXT NOT NULL UNIQUE REFERENCES operators(id),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deleting')),
  ledger_version INTEGER NOT NULL DEFAULT 0 CHECK (ledger_version >= 0),
  register_reviewed_at TEXT,
  created_at TEXT NOT NULL
);

-- Global, public identifiers. P6 promotes docs_listed to chain_verified after the gated live check.
CREATE TABLE assets (
  asset_id TEXT PRIMARY KEY NOT NULL,
  chain_id INTEGER NOT NULL CHECK (chain_id = 46630),
  kind TEXT NOT NULL CHECK (kind IN ('native', 'erc20')),
  contract_address TEXT,
  symbol TEXT NOT NULL,
  decimals INTEGER NOT NULL CHECK (decimals BETWEEN 0 AND 77),
  verification_source TEXT NOT NULL,
  verification_status TEXT NOT NULL CHECK (verification_status IN ('docs_listed', 'chain_verified', 'mismatch')),
  verified_at TEXT,
  verified_block TEXT
);
INSERT INTO assets VALUES
  ('eip155:46630/slip44:60', 46630, 'native', NULL, 'ETH', 18, 'robinhood-docs:gas-token', 'docs_listed', NULL, NULL),
  ('eip155:46630/erc20:0x7E955252E15c84f5768B83c41a71F9eba181802F', 46630, 'erc20',
   '0x7E955252E15c84f5768B83c41a71F9eba181802F', 'USDG', 6, 'paxos-docs:supported-assets', 'docs_listed', NULL, NULL);

-- Watched addresses. The address keeps the form it was entered in; address_lc is used for matching (D15).
CREATE TABLE wallets (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  id TEXT NOT NULL CHECK (length(id) = 36 AND substr(id, 1, 4) = 'wal_'),
  chain_id INTEGER NOT NULL CHECK (chain_id = 46630),
  address TEXT NOT NULL CHECK (length(address) = 42 AND substr(address, 1, 2) = '0x' AND substr(address, 3) NOT GLOB '*[^0-9a-fA-F]*'),
  address_lc TEXT NOT NULL CHECK (address_lc = lower(address)),
  label TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 120),
  ownership TEXT NOT NULL DEFAULT 'unverified' CHECK (ownership = 'unverified'),
  archived_at TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, id),
  UNIQUE (id),
  UNIQUE (workspace_id, chain_id, address_lc)
);

CREATE TABLE reserves (
  workspace_id TEXT NOT NULL,
  id TEXT NOT NULL,
  wallet_id TEXT NOT NULL,
  asset_id TEXT NOT NULL REFERENCES assets(asset_id),
  amount TEXT NOT NULL CHECK (length(amount) BETWEEN 1 AND 36 AND amount NOT GLOB '*[^0-9]*' AND (amount = '0' OR substr(amount, 1, 1) <> '0')),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  superseded_at TEXT,
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, wallet_id) REFERENCES wallets(workspace_id, id)
);
CREATE UNIQUE INDEX reserves_active ON reserves(workspace_id, wallet_id, asset_id) WHERE superseded_at IS NULL;

CREATE TABLE obligations (
  workspace_id TEXT NOT NULL,
  id TEXT NOT NULL CHECK (length(id) = 36 AND substr(id, 1, 4) = 'obl_'),
  wallet_id TEXT NOT NULL,
  asset_id TEXT NOT NULL REFERENCES assets(asset_id),
  source_kind TEXT NOT NULL CHECK (source_kind IN ('manual', 'import')),
  source_ns TEXT NOT NULL,
  source_id TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('promise', 'debt')),
  funding TEXT NOT NULL CHECK (funding IN ('unfunded', 'partially_funded', 'escrow_funded')),
  escrow_funded_amount TEXT CHECK (escrow_funded_amount IS NULL OR (length(escrow_funded_amount) BETWEEN 1 AND 36 AND escrow_funded_amount NOT GLOB '*[^0-9]*')),
  status TEXT NOT NULL CHECK (status IN ('open', 'settled', 'cancelled')),
  outstanding TEXT NOT NULL CHECK (length(outstanding) BETWEEN 1 AND 36 AND outstanding NOT GLOB '*[^0-9]*' AND (outstanding = '0' OR substr(outstanding, 1, 1) <> '0')),
  due_at TEXT NOT NULL,
  label TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 120),
  counterparty TEXT CHECK (counterparty IS NULL OR length(counterparty) BETWEEN 1 AND 120),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  last_batch_id TEXT,
  edited_since_import INTEGER NOT NULL DEFAULT 0 CHECK (edited_since_import IN (0, 1)),
  PRIMARY KEY (workspace_id, id),
  UNIQUE (workspace_id, source_ns, source_id),
  FOREIGN KEY (workspace_id, wallet_id) REFERENCES wallets(workspace_id, id)
);

CREATE TABLE obligation_revisions (
  workspace_id TEXT NOT NULL,
  obligation_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  kind TEXT NOT NULL CHECK (kind IN ('create', 'amend', 'partial_payment', 'category_change', 'settle', 'cancel', 'reopen', 'import_update', 'conflict_resolution')),
  fields TEXT NOT NULL,
  reason TEXT,
  actor TEXT NOT NULL,
  batch_id TEXT,
  at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, obligation_id, revision),
  FOREIGN KEY (workspace_id, obligation_id) REFERENCES obligations(workspace_id, id)
);

CREATE TABLE import_batches (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  id TEXT NOT NULL CHECK (length(id) = 36 AND substr(id, 1, 4) = 'imp_'),
  format TEXT NOT NULL CHECK (format IN ('json', 'csv')),
  schema_version TEXT NOT NULL,
  source_ns TEXT NOT NULL,
  content_sha256 TEXT NOT NULL CHECK (length(content_sha256) = 64),
  row_count INTEGER NOT NULL CHECK (row_count BETWEEN 0 AND 500),
  status TEXT NOT NULL CHECK (status IN ('previewed', 'applied', 'discarded', 'expired')),
  base_ledger_version INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  applied_at TEXT,
  summary TEXT NOT NULL,
  PRIMARY KEY (workspace_id, id)
);
CREATE UNIQUE INDEX import_batches_applied ON import_batches(workspace_id, content_sha256) WHERE status = 'applied';

CREATE TABLE import_rows (
  workspace_id TEXT NOT NULL,
  batch_id TEXT NOT NULL,
  row_no INTEGER NOT NULL CHECK (row_no >= 1),
  source_id TEXT,
  action TEXT NOT NULL CHECK (action IN ('create', 'update', 'unchanged', 'conflict', 'reject', 'missing')),
  reason_code TEXT,
  normalized TEXT,
  resolution TEXT CHECK (resolution IS NULL OR resolution IN ('keep_register', 'take_import')),
  PRIMARY KEY (workspace_id, batch_id, row_no),
  FOREIGN KEY (workspace_id, batch_id) REFERENCES import_batches(workspace_id, id)
);

CREATE TABLE observations (
  workspace_id TEXT NOT NULL,
  id TEXT NOT NULL CHECK (length(id) = 36 AND substr(id, 1, 4) = 'obs_'),
  wallet_id TEXT NOT NULL,
  asset_id TEXT NOT NULL REFERENCES assets(asset_id),
  status TEXT NOT NULL CHECK (status IN ('ok', 'unavailable', 'chain_mismatch', 'asset_mismatch', 'superseded')),
  amount TEXT CHECK (amount IS NULL OR (length(amount) BETWEEN 1 AND 78 AND amount NOT GLOB '*[^0-9]*')),
  block_number TEXT,
  block_hash TEXT,
  block_time TEXT,
  observed_at TEXT NOT NULL,
  finality TEXT NOT NULL CHECK (finality IN ('soft', 'posted', 'final', 'unknown')),
  source_id TEXT NOT NULL,
  error_code TEXT,
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, wallet_id) REFERENCES wallets(workspace_id, id)
);

-- Agent credentials. The secret is never stored: token_hash is SHA-256 of the whole bearer.
CREATE TABLE agents (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  id TEXT NOT NULL CHECK (length(id) = 36 AND substr(id, 1, 4) = 'agt_'),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  token_hash TEXT NOT NULL UNIQUE CHECK (length(token_hash) = 64 AND token_hash NOT GLOB '*[^0-9a-f]*'),
  token_prefix TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  last_used_at TEXT,
  PRIMARY KEY (workspace_id, id),
  UNIQUE (id)
);

-- Default deny: an agent with no grants can do nothing.
CREATE TABLE agent_grants (
  workspace_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('wallet', 'tool')),
  value TEXT NOT NULL,
  PRIMARY KEY (workspace_id, agent_id, kind, value),
  FOREIGN KEY (workspace_id, agent_id) REFERENCES agents(workspace_id, id)
);

-- Maps the service identity in a signed Access JWT (common_name) to exactly one workspace (§9).
CREATE TABLE operator_service_tokens (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  operator_id TEXT NOT NULL REFERENCES operators(id),
  access_service_identity TEXT NOT NULL UNIQUE CHECK (length(access_service_identity) BETWEEN 1 AND 200),
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  PRIMARY KEY (workspace_id, access_service_identity)
);

-- Operator write actions only. IDs and action names, never content.
CREATE TABLE audit_events (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  id TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target_id TEXT,
  at TEXT NOT NULL,
  request_id TEXT NOT NULL,
  PRIMARY KEY (workspace_id, id)
);
