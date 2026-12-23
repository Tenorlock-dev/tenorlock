// The local MCP server: the tool in src/public-mcp over standard input and output.
// Standard output carries protocol messages only. Everything for a person goes to standard error, in fixed texts that
// repeat nothing from a message.
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { SERVER_INFO, createPublicServer } from '../../src/public-mcp/server.ts'

declare const process: {stdin: {isTTY?: boolean}, stderr: {write(text: string): void}}
const say = (text: string) => process.stderr.write(`tenorlock-mcp: ${text}\n`)

if (process.stdin.isTTY) say(`version ${SERVER_INFO.version} is running and waits for an AI app. It is meant to be started by the app. Press Ctrl+C to stop.`)
serveStdio(() => createPublicServer(Date.now), {onerror: () => say('A message was unreadable or too large and got no answer.')})
