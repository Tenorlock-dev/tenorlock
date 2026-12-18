// The two milestone 2 MCP tools, without the SDK. src/mcp.ts registers them with the MCP server, and the
// offline tests call them directly. Tool results follow the MCP CallToolResult shape.
import { units, formatUnits } from './core.ts'
import { DEMO, checkAffordability, getCommitments, type Db } from './demo.ts'

export type ToolResult = {
  content: { type: 'text', text: string }[]
  structuredContent: Record<string, unknown>
  isError?: true
}

export const NOTICE = 'Synthetic TENORLOCK demo. DEMO is a fictional unit, not money. Nothing is reserved, paid or authorized.'
const human = (atomic: string) => formatUnits(atomic, DEMO.decimals) + ' DEMO'
// Human-unit copies of the computed amounts, so a client never has to redo the arithmetic.
const display = (data: Record<string, unknown>) => Object.fromEntries([['unit', DEMO.asset],
  ...['balance', 'committed', 'reserve', 'available', 'proposal', 'after', 'shortfall']
    .filter(key => typeof data[key] === 'string').map(key => [key, formatUnits(data[key] as string, DEMO.decimals)])])
const fail = (error: string, text: string): ToolResult =>
  ({content: [{type: 'text', text}], structuredContent: {error}, isError: true})
const READ_ONLY = {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false} as const

export const tools = {
  get_commitments: {
    title: 'Get demo commitments',
    description: 'Read the synthetic TENORLOCK demo wallet: balance, open obligations, safety reserve, committed total ' +
      'and the amount still available after all of them. Amounts in structuredContent are atomic-unit strings ' +
      '(1 DEMO = 1,000,000 units). DEMO is a fictional unit, not dollars or any real asset. Read-only.',
    annotations: READ_ONLY,
    async run(db: Db): Promise<ToolResult> {
      let data
      try { data = await getCommitments(db) } catch { return fail('snapshot_unavailable', 'The demo snapshot is unavailable. No figures were computed.') }
      const rows = data.obligations.map(o => `${o.label} ${human(o.amount)}`).join('; ')
      const text = `${NOTICE} Wallet balance ${human(data.balance)}. ${data.obligations.length} open obligations total ` +
        `${human(data.committed)}: ${rows}. Safety reserve ${human(data.reserve)}. Available after obligations and reserve: ` +
        `${human(data.balance)} - ${human(data.committed)} - ${human(data.reserve)} = ${human(data.available)}.`
      return {content: [{type: 'text', text}], structuredContent: {...data, display: display(data), summary: text, notice: NOTICE}}
    }
  },
  check_affordability: {
    title: 'Check demo affordability',
    description: 'Simulate whether one proposed new expense fits the synthetic TENORLOCK demo wallet after its existing ' +
      'open obligations and safety reserve. Read-only: it never reserves, pays or authorizes anything, and two checks can ' +
      'compete for the same funds. A shortfall is a normal result, not an error. DEMO is a fictional unit, not dollars: ' +
      'if a user names an amount in a currency, use the same number of DEMO and say the figures are synthetic. ' +
      'Report the returned figures (display holds them in DEMO, summary explains them) instead of recomputing totals.',
    annotations: READ_ONLY,
    proposalDescription: 'Proposed expense as a positive integer string in atomic DEMO units, 1 to 36 digits with no ' +
      'leading zeros or decimal point. 1 DEMO = 1,000,000 units, so 200 DEMO is "200000000".',
    async run(db: Db, args: {proposal?: unknown}): Promise<ToolResult> {
      const proposal = args?.proposal
      try { if (!units(proposal)) throw new Error('zero') }
      catch { return fail('invalid_proposal', 'Invalid proposal: send one positive integer string in atomic DEMO units, for example "200000000" for 200 DEMO. Nothing was computed.') }
      let data
      try { data = await checkAffordability(db, proposal as string) } catch { return fail('snapshot_unavailable', 'The demo snapshot is unavailable. No affordability result was computed.') }
      const verdict = data.fits
        ? `Proposal ${human(data.proposal)} fits. ${human(data.after)} would remain unallocated.`
        : `Proposal ${human(data.proposal)} does not fit: short by ${human(data.shortfall)}.`
      const text = `${NOTICE} ${verdict} Available = balance ${human(data.balance)} - committed ${human(data.committed)} ` +
        `(${data.obligations.length} open obligations) - reserve ${human(data.reserve)} = ${human(data.available)}. ` +
        `After the proposal: ${human(data.after)}.`
      return {content: [{type: 'text', text}], structuredContent: {...data, display: display(data), summary: text, notice: NOTICE}}
    }
  }
}
