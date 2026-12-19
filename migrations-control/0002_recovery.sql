-- Control database, migration 0002 (D18 amendments A, B and C). Append-only.
-- 1. deletion_ledger gains the 'operator' kind (a deleted operator stays blocked until re-invited).
--    SQLite cannot change a CHECK in place, so the table is rebuilt with its rows and IDs kept.
-- 2. control_meta holds the recovery epoch and state. The Worker serves private requests only while
--    state is 'open' and the epoch equals both its CONTROL_EPOCH setting and the ledger's copy.
-- 3. holds keeps workspaces closed after a recovery until an administrator releases each one.
-- 4. reinvitations lifts an operator block explicitly; a later deletion blocks again.
-- What each subject_hash covers (SHA-256 of 'tenorlock:<kind>:<subject>'; pseudonymous, not anonymous):
--   workspace        the internal wsp_ ID (random 128 bits)
--   agent_token      the internal agt_ ID (random 128 bits)
--   service_identity the Access service token Client ID (issued by Cloudflare)
--   operator         the Access user ID (sub). Never the email address.
CREATE TABLE deletion_ledger_v2 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('workspace', 'agent_token', 'service_identity', 'operator')),
  subject_hash TEXT NOT NULL CHECK (length(subject_hash) = 64 AND subject_hash NOT GLOB '*[^0-9a-f]*'),
  at TEXT NOT NULL
);
INSERT INTO deletion_ledger_v2 (id, kind, subject_hash, at) SELECT id, kind, subject_hash, at FROM deletion_ledger;
DROP TABLE deletion_ledger;
ALTER TABLE deletion_ledger_v2 RENAME TO deletion_ledger;
-- An operator can be deleted, re-invited and deleted again, so (kind, subject_hash) repeats only for operators.
CREATE UNIQUE INDEX deletion_ledger_subject ON deletion_ledger(kind, subject_hash) WHERE kind <> 'operator';
CREATE INDEX deletion_ledger_hash ON deletion_ledger(subject_hash);

CREATE TABLE control_meta (
  key TEXT PRIMARY KEY NOT NULL CHECK (key IN ('epoch', 'state', 'reconciled_epoch')),
  value TEXT NOT NULL
);
INSERT INTO control_meta (key, value) VALUES ('epoch', '1'), ('state', 'open');

CREATE TABLE holds (
  subject_hash TEXT PRIMARY KEY NOT NULL CHECK (length(subject_hash) = 64 AND subject_hash NOT GLOB '*[^0-9a-f]*'),
  epoch TEXT NOT NULL,
  at TEXT NOT NULL
);

CREATE TABLE reinvitations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subject_hash TEXT NOT NULL CHECK (length(subject_hash) = 64 AND subject_hash NOT GLOB '*[^0-9a-f]*'),
  after_id INTEGER NOT NULL,
  at TEXT NOT NULL
);
