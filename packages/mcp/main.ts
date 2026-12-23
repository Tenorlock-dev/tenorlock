// The local MCP server over standard input and output: check_payment from src/public-mcp, and the tools of src/local-mcp
// for figures saved on this computer. Without a call to one of these, no file is opened or made.
// Standard output carries protocol messages only. Everything for a person goes to standard error, in fixed texts that
// repeat nothing from a message.
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { createLocalServer } from '../../src/local-mcp/server.ts'
import { version } from './package.json'

const say = (text: string) => process.stderr.write(`tenorlock-mcp: ${text}\n`)

if (process.stdin.isTTY) say(`version ${version} is running and waits for an AI app. It is meant to be started by the app. Press Ctrl+C to stop.`)
serveStdio(() => createLocalServer(version, process.env), {onerror: () => say('A message was unreadable or too large and got no answer.')})
