// Holder feature: the headline (when the plan stops fitting, how large a fall it survives, when the balance
// would run out), the timeline basis control, the running-balance chart, the due-date table and the exports in
// human units. Built as its own file (lab/dist/premium/timeline.js) and served only with a valid pass.
import { ScenarioError } from '../../../app/src/lib/scenarios.ts'
import { el, table } from './dom.ts'
import { chartSvg, domSvg } from './chart.ts'
import { timelineFor, factsOf, breakEvenFall, headlineOf, startSentence, shown, labCsv, labJson, MARGIN_BASIS,
  GATED_INSIGHT, defaultBasis, plannedOf, type Basis, type LabInput } from './insight.ts'
import { EXPORT_NOTICE } from '../copy.ts'

export const GATED = 'tenorlock-lab-gated:timeline'
export { labCsv, labJson }

const BASES: [Basis, string][] = [['as_entered', 'As entered'], ['with_whatif', 'With your what-if']]
// The visitor's own choice of basis, once made; until then the view follows defaultBasis (the what-if when there is
// one, so the headline and the break-even fall describe the same plan).
let chosen: Basis | null = null

function download(name: string, type: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], {type}))
  const link = el('a', {href: url, download: name}) as HTMLAnchorElement
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const engineError = (error: unknown) => el('p', {class: 'warn'},
  `The engine could not compute this (${error instanceof ScenarioError ? error.code : 'error'}). Check the simulator above.`)

// The parts that follow the basis: headline, start sentence, chart, table and exports.
export function headlineFor(input: LabInput, basis: Basis): string[] {
  const facts = factsOf(timelineFor(input, basis))
  const planned = (plannedOf(input.changes)?.amount ?? '0') !== '0'
  const head = headlineOf(facts, breakEvenFall(input), {basis, planned})
  return [head.stops, head.margin, ...(head.runOut ? [head.runOut] : [])]
}

function body(input: LabInput, basis: Basis): HTMLElement[] {
  const decimals = input.baseline.decimals
  const fmt = (b: string) => shown(b, decimals)
  const t = timelineFor(input, basis), facts = factsOf(t)
  const sentences = headlineFor(input, basis)
  const csv = el('button', {type: 'button', class: 'pill'}, 'Export CSV')
  const json = el('button', {type: 'button', class: 'pill'}, 'Export JSON')
  csv.addEventListener('click', () => download('scenario-lab.csv', 'text/csv', labCsv(input, basis, EXPORT_NOTICE)))
  json.addEventListener('click', () => download('scenario-lab.json', 'application/json', labJson(input, basis, EXPORT_NOTICE)))
  const title = `Balance over time, ${basis === 'as_entered' ? 'as entered' : 'with your what-if'}`
  return [
    el('div', {class: 'headline'}, ...sentences.map(s => el('p', {}, s))),
    el('p', {class: 'note'}, MARGIN_BASIS),
    el('p', {class: 'note'}, startSentence(t, decimals)),
    el('div', {class: 'chart-box'}, chartSvg(domSvg, t, facts, {fmt, title, desc: sentences.join(' ')}) as unknown as Node),
    t.points.length
      ? table('Due-date timeline', ['Due date', 'Item', 'Amount', 'Left after reserve'], t.points.map(p =>
        [p.date + (p.overdue ? ' (overdue)' : ''), p.label, fmt(p.amount), fmt(p.left_after)]))
      : el('p', {}, 'No payments entered.'),
    el('p', {class: 'actions'}, csv, ' ', json)
  ]
}

export function mount(target: HTMLElement, input: LabInput): void {
  const basis = () => chosen ?? defaultBasis(input)
  const out = el('div', {'data-gated': GATED_INSIGHT})
  // One status line, empty while the visitor types; it speaks once, when the visitor changes the basis.
  const status = el('p', {class: 'sr', role: 'status'})
  const render = () => {
    try { out.replaceChildren(...body(input, basis())) } catch (error) { out.replaceChildren(engineError(error)) }
  }
  const radios = BASES.map(([value, label]) => {
    const input_ = el('input', {type: 'radio', name: 'timeline-basis', id: `basis-${value}`, value}) as HTMLInputElement
    input_.checked = value === basis()
    input_.addEventListener('change', () => {
      if (!input_.checked) return
      chosen = value
      render()
      try { status.textContent = `${label}. ${headlineFor(input, value).join(' ')}` } catch { status.textContent = label }
    })
    return el('span', {class: 'choice'}, input_, el('label', {for: `basis-${value}`}, label))
  })
  const control = el('fieldset', {class: 'basis'}, el('legend', {}, 'Timeline basis'), ...radios,
    el('p', {class: 'note'}, '"As entered" uses your balance, reserve and payments as typed. "With your what-if" also applies your balance fall and adds the planned payment as a payment due today.'))
  target.dataset.gated = GATED
  target.replaceChildren(control, status, out)
  render()
}
