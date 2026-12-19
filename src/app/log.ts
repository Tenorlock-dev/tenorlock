// Request logs (MVP-PLAN §18): request ID, route template, status, error code, workspace ID, agent ID and
// duration only. Nothing else can be passed through: no address, amount, label, email, token or body.
// P6 adds the chain read's outcome code and its request count: no address, block or balance.
export const LOG_FIELDS = ['request_id', 'route', 'status', 'error', 'workspace_id', 'agent_id', 'duration_ms', 'rpc', 'rpc_requests'] as const
export type LogEntry = Partial<Record<typeof LOG_FIELDS[number], string | number | null>>
export function logLine(entry: LogEntry): string {
  return JSON.stringify(Object.fromEntries(LOG_FIELDS.filter(k => entry[k] !== undefined).map(k => [k, entry[k]])))
}
