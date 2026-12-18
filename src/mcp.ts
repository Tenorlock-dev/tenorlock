// Milestone 2: the demo MCP server over Streamable HTTP at /mcp. Stateless: a fresh server per request,
// no session and no Durable Object (MVP-PLAN §7). Tool logic lives in demo-tools.ts, which has no SDK import.
import { McpServer } from '@modelcontextprotocol/server'
import { createMcpHandler } from 'agents/mcp/server'
import { z } from 'zod'
import { tools } from './demo-tools.ts'
import type { Db } from './demo.ts'

export const SERVER_INFO = { name: 'tenorlock-demo', version: '0.2.0' }

export function createDemoServer(db: Db) {
  const server = new McpServer(SERVER_INFO, {
    instructions: 'Synthetic TENORLOCK demo. Call check_affordability before saying whether a new expense fits. ' +
      'Amounts are atomic-unit strings (1 DEMO = 1,000,000 units); display repeats them in DEMO and summary explains ' +
      'the calculation. Quote those figures instead of recomputing them. DEMO is fictional: never present it as real money. ' +
      'TENORLOCK reports arithmetic only: do not advise using the reserve, cancelling obligations or other spending changes.'
  })
  const commitments = tools.get_commitments
  server.registerTool('get_commitments', {
    title: commitments.title, description: commitments.description, annotations: commitments.annotations,
    inputSchema: z.object({})
  }, () => commitments.run(db))
  const check = tools.check_affordability
  server.registerTool('check_affordability', {
    title: check.title, description: check.description, annotations: check.annotations,
    inputSchema: z.object({ proposal: z.string().describe(check.proposalDescription) })
  }, ({ proposal }) => check.run(db, { proposal }))
  return server
}

export function handleMcp(request: Request, env: { DB: Db }, ctx: unknown): Promise<Response> {
  return createMcpHandler(() => createDemoServer(env.DB))(request, env, ctx as ExecutionContext)
}
