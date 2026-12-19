-- A hard ceiling on outbound RPC attempts to the public testnet endpoint (D30, P8 procedure). Each attempt is
-- reserved here, in one atomic statement, before it is sent: concurrent requests, retries and reorg re-reads
-- each take one unit, and a refused or failed reservation sends nothing. A window has a fixed start and expiry
-- and names the only addresses it may read, so a Worker rollback to a build that still has CHAIN_RPC_URL set
-- cannot reopen a closed window. No row means no public reads. Local fixture endpoints (loopback) need none.
CREATE TABLE rpc_budget (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(id) BETWEEN 1 AND 64),
  source_id TEXT NOT NULL CHECK (source_id = 'public_rpc'),
  cap INTEGER NOT NULL CHECK (cap BETWEEN 0 AND 1000),
  used INTEGER NOT NULL DEFAULT 0 CHECK (used >= 0 AND used <= cap),
  starts_at TEXT NOT NULL,
  expires_at TEXT NOT NULL CHECK (expires_at > starts_at),
  -- Lower-case 0x addresses, and 'asset_verification' for the registry check.
  subjects TEXT NOT NULL CHECK (json_valid(subjects) AND json_type(subjects) = 'array'),
  created_at TEXT NOT NULL
);
