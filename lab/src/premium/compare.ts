// Holder feature: several scenarios side by side, with the exact break-even fall as a row. Built as its own file
// (lab/dist/premium/compare.js) and served only with a valid pass.
import { compareScenarios, type Change } from '../../../app/src/lib/scenarios.ts'
import { el, table, amountText } from './dom.ts'
import { breakEvenFall, bpsPercent, plannedOf, fallOf, MAX_BPS, type LabInput } from './insight.ts'

export const GATED = 'tenorlock-lab-gated:compare'

const RESULT: Record<string, string> = {fits: 'Fits', shortfall: 'Does not fit'}
const FIXED = [1000, 2500, 5000]
export const BREAK_EVEN_TAG = ' (the break-even fall)'
export const REMAINING_HEADER = 'Left after payments (and the planned payment, if any)'

// The rows, without any DOM. The visitor's own what-if first (named with its fall), then the planned payment with
// the balance unchanged (only when the visitor's what-if has a fall, otherwise it would repeat the first row),
// then the fixed falls that the visitor's fall does not already show, then the break-even fall. When the
// break-even fall equals a fall already shown, that row is tagged instead of repeated. "Fits" means the payments,
// the reserve and the planned payment (if any) are covered; with no planned payment it is about the payments and
// the reserve alone.
export function comparisonRows(input: LabInput) {
  const own = input.changes
  const planned = plannedOf(own)
  const plan: Change[] = planned ? [planned] : []
  const ownFall = fallOf(own)
  const at = (bps: number): Change[] => [...plan, {kind: 'balance_shock_bps', bps}]
  const scenarios: {name: string, bps: number, changes: Change[]}[] = [
    {name: ownFall > 0 ? `Your what-if (balance falls ${bpsPercent(ownFall).replace('.00%', '%')})` : 'Your what-if', bps: ownFall, changes: own}]
  if (ownFall > 0) scenarios.push({name: 'Balance unchanged', bps: 0, changes: plan})
  for (const bps of FIXED) if (bps !== ownFall) scenarios.push({name: `Balance falls ${bps / 100}%`, bps, changes: at(bps)})
  const be = breakEvenFall(input)
  if (be.kind !== 'none') {
    const bps = be.kind === 'all' ? MAX_BPS : be.bps
    const same = scenarios.find(r => r.bps === bps)
    if (same) same.name += BREAK_EVEN_TAG
    else scenarios.push({name: `At the break-even fall (${bpsPercent(bps)})`, bps, changes: at(bps)})
  }
  return compareScenarios(input.baseline, scenarios.map(({name, changes}) => ({name, changes}))).rows.map(r => ({...r,
    result: RESULT[r.arithmetic_result ?? ''] ?? ''}))
}
export const NOTE = 'Hypothetical. Each row applies the planned payment, if you entered one, to a different balance. "Fits" means your payments, your reserve and the planned payment (if any) are covered. Not advice.'

export function mount(target: HTMLElement, input: LabInput): void {
  const rows = comparisonRows(input).map(r => [r.name, r.result, amountText(input.baseline, r.remaining),
    amountText(input.baseline, r.available), amountText(input.baseline, r.delta_available)])
  target.dataset.gated = GATED
  target.replaceChildren(
    el('p', {class: 'note'}, NOTE),
    table('Comparison of scenarios', ['Scenario', 'Result', REMAINING_HEADER, 'Available', 'Change in available'], rows))
}
