-- Security review fixes before P5 (2026-12-18).
-- Grant version per agent (hash of the agent ID), compared with the ledger's on every agent request.
CREATE TABLE grant_versions (
  subject_hash TEXT PRIMARY KEY NOT NULL CHECK (length(subject_hash) = 64 AND subject_hash NOT GLOB '*[^0-9a-f]*'),
  version INTEGER NOT NULL CHECK (version >= 0)
);
