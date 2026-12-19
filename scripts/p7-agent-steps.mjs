// P7: a scripted MCP agent with no model. It performs the agent's part of the local journey the way an agent
// would: discover its scope, read coverage, then check one amount, and phrases the answer from the returned
// figures only. Used by test/app-mcp.test.mjs and by the local journey; it sends nothing to a model provider.
import { formatUnits } from '../src/core.ts'

export async function runAgentSteps(client, {asset = 'USDG', proposal, walletId = null}) {
  const calls = []
  const use = async (name, args) => {
    const result = await client.callTool({name, arguments: args})
    calls.push({name, args, isError: !!result.isError})
    if (result.isError) throw new Error(`${name} failed: ${JSON.stringify(result.structuredContent)}`)
    return result.structuredContent
  }
  const balances = await use('get_balances', {})
  const wallet = walletId ?? balances.wallets[0]?.wallet_id
  if (!wallet) throw new Error('No wallet in scope')
  const coverage = await use('get_data_coverage', {wallet_id: wallet})
  const check = await use('check_affordability', {wallet_id: wallet, asset_id: asset, proposal})
  const fmt = v => `${formatUnits(v, check.decimals)} ${check.asset}`
  let text
  if (check.reliability === 'unavailable') text = `Cannot say: ${check.reasons.join(', ')}.`
  else if (check.arithmetic_result === 'fits') text = `Yes. ${fmt(check.proposal)} fits, leaving ${fmt(check.remaining)} after obligations and the reserve.`
  else text = `No. ${fmt(check.proposal)} is short by ${fmt(check.shortfall)} after obligations and the reserve.`
  text += ` Reliability ${check.reliability}, freshness ${check.freshness}. Coverage is ${coverage.coverage}: only declared commitments count. ` +
    'Ownership of the address is unverified. This is arithmetic, not an authorization to pay.'
  return {wallet, verdict: check.arithmetic_result, text, calls, receipt: check.replay_receipt}
}
