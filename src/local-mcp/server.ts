// The local MCP server: check_payment as everywhere, and beside it the tools for figures saved on this computer.
// check_payment uses nothing of the workspace, so it works whatever is wrong with the file.
import { createPublicServer, published } from '../public-mcp/server.ts'
import type { ToolResult } from '../public-mcp/check-payment.ts'
import { agentName, openStore, workspaceFile, type Store } from './store.ts'
import { openWallet, type Outside } from './network.ts'
import { INSTRUCTIONS, LOCAL_TOOLS, WALLET_INSTRUCTIONS, WALLET_TOOLS, callTool, inputSchema, type Place } from './tools.ts'

const UNEXPECTED: ToolResult = {isError: true, content: [{type: 'text', text: 'Internal error. Nothing was saved.'}], structuredContent: {error: 'internal_error'}}

let store: Store | null = null                 // one for the whole program, also if an app connects twice
// Without a wallet in the settings nothing of the reading is there: no tool, no text and no connection. outside: only for tests.
export function createLocalServer(version: string, env: Record<string, string | undefined>, outside: Outside = {}) {
  const wallet = openWallet(env, outside)
  const at: Place = {wallet, kept: new Map(), transfers: new Map(), get store() { return store ??= openStore({file: workspaceFile(env), agent: agentName(env)}) }}
  const server = createPublicServer(Date.now, {version, instructions: INSTRUCTIONS + (wallet ? WALLET_INSTRUCTIONS : '')})
  for (const [name, tool] of Object.entries({...LOCAL_TOOLS, ...(wallet ? WALLET_TOOLS : {})})) {
    server.registerTool(name, {title: tool.title, description: tool.description, annotations: tool.annotations, inputSchema: published(inputSchema(tool, wallet !== null))},
      async (args: unknown) => { try { return await callTool(name, args, at, Date.now()) } catch { return UNEXPECTED } })
  }
  return server
}
