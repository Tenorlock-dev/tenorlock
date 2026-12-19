// MCP for agents on the private app (MVP-PLAN §11, P7): Streamable HTTP at POST /mcp, stateless, a fresh
// server per request and no Durable Object. app.ts authenticates the agent before this module runs, so an
// unauthenticated request never reaches the SDK. Only the tools the agent is granted are registered, every
// one read-only, and each calls the same function as the REST mirror (agent.ts).
// Loaded lazily by app.ts, so the dependency-free tests of the rest of the app need no SDK.
import { McpServer } from '@modelcontextprotocol/server'
import { createMcpHandler } from 'agents/mcp/server'
import { z } from 'zod'
import { TOOLS, type AgentCtx, type ToolName } from './agent.ts'
import { toHttpError, errorBody } from './http.ts'

export const SERVER_INFO = {name: 'tenorlock', version: '0.7.0'}
const INSTRUCTIONS = 'TENORLOCK reports arithmetic on commitments declared by the operator and one observed testnet balance. ' +
  'Amounts are base-unit decimal strings: quote them, do not recompute them. A shortfall is a normal result. ' +
  'Ownership of every address is unverified, coverage is operator-declared and never complete, and nothing here authorizes ' +
  'or executes a payment. Call get_balances first to see which wallets you may read.'

export function createAgentServer(ctx: AgentCtx, granted: ReadonlySet<string>) {
  const server = new McpServer(SERVER_INFO, {instructions: INSTRUCTIONS})
  for (const name of Object.keys(TOOLS) as ToolName[]) {
    if (!granted.has(name)) continue
    const tool = TOOLS[name]
    const shape = Object.fromEntries(tool.params.map(p => [p.name, p.required ? z.string().describe(p.description) : z.string().optional().describe(p.description)]))
    server.registerTool(name, {
      title: tool.title, description: tool.description, inputSchema: z.strictObject(shape),
      annotations: {readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false}
    }, async (args: Record<string, string | undefined>) => {
      try {
        const body = await tool.run(ctx, args)
        return {content: [{type: 'text' as const, text: tool.summary(body)}], structuredContent: body}
      } catch (error) {
        const e = toHttpError(error)
        const body = errorBody(e)
        return {isError: true, content: [{type: 'text' as const, text: `Error ${e.code}${e.field ? ` (${e.field})` : ''}.`}], structuredContent: body}
      }
    })
  }
  return server
}

// `request` has had its body read already (size limit), so it is rebuilt from `body`.
export function serveMcp(request: Request, body: string, ctx: AgentCtx, granted: ReadonlySet<string>): Promise<Response> {
  // The SDK checks Host against the allowed hostnames (a DNS-rebinding defence for local servers). In a Worker the
  // URL comes from Host already; Node's Request drops the header, so it is set from the URL here.
  const headers = new Headers(request.headers)
  headers.set('host', new URL(request.url).host)
  const rebuilt = new Request(request.url, {method: 'POST', headers, body})
  return createMcpHandler(() => createAgentServer(ctx, granted), {corsOptions: false, allowedHostnames: [new URL(request.url).hostname]}).fetch(rebuilt)
}
