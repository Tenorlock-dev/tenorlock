// Monitoring of the scheduled cleanup (the Worker's cron handler). A durable status row in lab_status
// (migrations-lab/0002_lab_status.sql) records the last successful run and the run of failures since, and
// cleanupHealth turns it into one state for the run's log line. Nothing here holds or logs an address, a keyed
// code or any request data, and nothing is served over HTTP: the state reaches the operator through the Worker's
// logs and through the database, never through a public route.
export const CLEANUP_JOB = 'cleanup'
// The cron runs hourly. Three failed runs in a row, or a last success older than three hours as seen by a run that
// does happen, are worth an alert; one failure is not. A cron that stops firing writes nothing at all: only an alert
// on the absence of successful runs, outside the Worker, can see that.
export const CLEANUP_STALE_AFTER_MS = 3 * 3_600_000
export const CLEANUP_FAILING_AFTER = 3
const FAILURE_CAP = 100_000

export type CleanupStatus = { last_success_at: number | null, last_failure_at: number | null, consecutive_failures: number }
export type CleanupHealth = 'ok' | 'never' | 'stale' | 'failing'

export async function recordCleanupSuccess(db: D1Database, nowMs: number): Promise<void> {
  await db.prepare(`INSERT INTO lab_status (job, last_success_at, last_failure_at, consecutive_failures) VALUES (?, ?, NULL, 0)
    ON CONFLICT (job) DO UPDATE SET last_success_at = MAX(COALESCE(lab_status.last_success_at, 0), excluded.last_success_at),
      consecutive_failures = 0`).bind(CLEANUP_JOB, nowMs).run()
}

// Returns the status after the failure is counted, or throws if even that write fails.
export async function recordCleanupFailure(db: D1Database, nowMs: number): Promise<CleanupStatus> {
  const row = await db.prepare(`INSERT INTO lab_status (job, last_success_at, last_failure_at, consecutive_failures) VALUES (?, NULL, ?, 1)
    ON CONFLICT (job) DO UPDATE SET last_failure_at = MAX(COALESCE(lab_status.last_failure_at, 0), excluded.last_failure_at),
      consecutive_failures = MIN(lab_status.consecutive_failures + 1, ?)
    RETURNING last_success_at, last_failure_at, consecutive_failures`).bind(CLEANUP_JOB, nowMs, FAILURE_CAP).first<CleanupStatus>()
  if (!row) throw new Error('status_unwritten')
  return row
}

export async function readCleanupStatus(db: D1Database): Promise<CleanupStatus | null> {
  return db.prepare('SELECT last_success_at, last_failure_at, consecutive_failures FROM lab_status WHERE job = ?').bind(CLEANUP_JOB)
    .first<CleanupStatus>()
}

// 'failing' after CLEANUP_FAILING_AFTER failed runs in a row; otherwise 'never' before any success, 'stale' when the
// last success is older than CLEANUP_STALE_AFTER_MS, else 'ok'. Ages are whole seconds, null without a success.
export function cleanupHealth(status: CleanupStatus | null, nowMs: number): {health: CleanupHealth, last_success_age_s: number | null,
  consecutive_failures: number} {
  const failures = status?.consecutive_failures ?? 0
  const last = status?.last_success_at ?? null
  const age = last === null ? null : Math.max(0, Math.floor((nowMs - last) / 1000))
  const health: CleanupHealth = failures >= CLEANUP_FAILING_AFTER ? 'failing' : last === null ? 'never'
    : nowMs - last > CLEANUP_STALE_AFTER_MS ? 'stale' : 'ok'
  return {health, last_success_age_s: age, consecutive_failures: failures}
}
