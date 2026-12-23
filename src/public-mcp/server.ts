// The MCP server around check_payment, with the official SDK. It keeps nothing between two calls.
import { McpServer } from '@modelcontextprotocol/server'
import { TOOL, TOOL_NAME, checkPayment, type ToolResult } from './check-payment.ts'

export const SERVER_INFO = {name: 'tenorlock', title: 'TENORLOCK', version: '0.1.0'}
export const INSTRUCTIONS = 'TENORLOCK checks whether a payment fits after open commitments and a reserve. It knows only what is sent in the call: ' +
  'no saved commitments, no live balance. Ask the user for any missing figure before calling check_payment. Quote its figures and say that they ' +
  'depend on what the user supplied. Report the arithmetic only: do not present a result as approval or advice.'

// checkPayment checks the input itself, so that every refusal has a field and a fixed text and repeats no value. The SDK
// is given the schema to publish and passes the arguments on unchecked.
const inputSchema = {'~standard': {version: 1 as const, vendor: 'tenorlock',
  validate: (value: unknown) => ({value}),
  jsonSchema: {input: () => structuredClone(TOOL.inputSchema) as unknown as Record<string, unknown>, output: () => ({type: 'object'})}}}

const UNEXPECTED: ToolResult = {isError: true, content: [{type: 'text', text: 'Internal error. Nothing was calculated.'}],
  structuredContent: {error: 'internal_error'}}

export function createPublicServer(now: () => number) {
  const server = new McpServer(SERVER_INFO, {instructions: INSTRUCTIONS, capabilities: {tools: {listChanged: false}}})
  server.registerTool(TOOL_NAME, {title: TOOL.title, description: TOOL.description, annotations: TOOL.annotations, inputSchema},
    // An unexpected error would reach the caller with its raw text, because the SDK passes that on.
    (args: unknown) => { try { return checkPayment(args, now()) } catch { return UNEXPECTED } })
  return server
}
