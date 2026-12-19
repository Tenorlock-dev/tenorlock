-- Security review fixes before P5 (2026-12-18).
-- A hash-only mirror of every deletion and revocation record written to the control database (security
-- review, finding 2). If the control database is restored, reconcileControl re-derives its records from here,
-- including deleted workspaces and operator blocks whose ledger rows are gone. Global, not per workspace.
CREATE TABLE deleted_subjects (
  kind TEXT NOT NULL CHECK (kind IN ('workspace', 'agent_token', 'service_identity', 'operator')),
  subject_hash TEXT NOT NULL CHECK (length(subject_hash) = 64 AND subject_hash NOT GLOB '*[^0-9a-f]*'),
  at TEXT NOT NULL,
  PRIMARY KEY (kind, subject_hash)
);

-- Grant version per agent (security review, finding 3). Every grant change raises it here and in the control
-- database; a mismatch means one of them was restored, and the agent is refused until its grants are saved again.
ALTER TABLE agents ADD COLUMN grant_version INTEGER NOT NULL DEFAULT 0 CHECK (grant_version >= 0);
