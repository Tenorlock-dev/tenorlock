-- The lab's operational status, for monitoring the scheduled cleanup. One row per job; no address, keyed code,
-- signature, message or IP. Written only by the Worker's scheduled handler: a success advances last_success_at and
-- clears the failure count, a failure advances last_failure_at and adds one to it (capped). Both times only move
-- forward: a run whose clock is behind leaves them as they are.
CREATE TABLE lab_status (
  job TEXT PRIMARY KEY NOT NULL CHECK (job IN ('cleanup')),
  last_success_at INTEGER CHECK (last_success_at IS NULL OR last_success_at >= 0),
  last_failure_at INTEGER CHECK (last_failure_at IS NULL OR last_failure_at >= 0),
  consecutive_failures INTEGER NOT NULL DEFAULT 0 CHECK (consecutive_failures BETWEEN 0 AND 100000)
);
