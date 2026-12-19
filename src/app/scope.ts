// WorkspaceScope (MVP-PLAN §7): every ledger query takes one, and only the auth layer creates them.
// The brand is a module-private symbol, so code outside this file cannot build a scope by hand.
declare const brand: unique symbol
export type WorkspaceScope = {
  readonly workspaceId: string
  readonly actor: string          // 'operator:<id>' or 'agent:<id>'
  readonly operatorId: string | null
  readonly agentId: string | null
  readonly [brand]: true
}
// Called only by src/app/auth.ts. A test checks that no other module imports it.
export function issueScope(workspaceId: string, operatorId: string | null, agentId: string | null): WorkspaceScope {
  const actor = agentId ? `agent:${agentId}` : `operator:${operatorId}`
  return Object.freeze({workspaceId, operatorId, agentId, actor}) as WorkspaceScope
}
