// The local MCP server: check_payment as everywhere, and beside it the tools for figures saved on this computer.
// check_payment uses nothing of the workspace, so it works whatever is wrong with the file.
import { createPublicServer, published } from '../public-mcp/server.ts'
import type { ToolResult } from '../public-mcp/check-payment.ts'
import { agentName, openStore, workspaceFile, type Store } from './store.ts'
import { INSTRUCTIONS, LOCAL_TOOLS, callTool, inputSchema, type Place } from './tools.ts'

const UNEXPECTED: ToolResult = {isError: true, content: [{type: 'text', text: 'Internal error. Nothing was saved.'}], structuredContent: {error: 'internal_error'}}

let store: Store | null = null                 // one for the whole program, also if an app connects twice
export function createLocalServer(version: string, env: Record<string, string | undefined>) {
  const at: Place = {get store() { return store ??= openStore({file: workspaceFile(env), agent: agentName(env)}) }}
  const server = createPublicServer(Date.now, {version, instructions: INSTRUCTIONS})
  for (const [name, tool] of Object.entries(LOCAL_TOOLS)) {
    server.registerTool(name, {title: tool.title, description: tool.description, annotations: tool.annotations, inputSchema: published(inputSchema(tool))},
      async (args: unknown) => { try { return await callTool(name, args, at, Date.now()) } catch { return UNEXPECTED } })
  }
  return server
}
