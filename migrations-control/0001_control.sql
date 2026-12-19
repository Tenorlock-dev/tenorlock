-- TENORLOCK control database, migration 0001 (MVP-PLAN §18). Kept apart from the ledger and never restored
-- with it. It records deletions and revocations as hashes only, so a ledger restore cannot revive a
-- deleted workspace or a revoked credential: the Worker checks it on every request and the ledger is
-- re-cleaned from it after any restore.
CREATE TABLE deletion_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('workspace', 'agent_token', 'service_identity')),
  subject_hash TEXT NOT NULL CHECK (length(subject_hash) = 64 AND subject_hash NOT GLOB '*[^0-9a-f]*'),
  at TEXT NOT NULL,
  UNIQUE (kind, subject_hash)
);
