// The running-balance chart: a hand-made SVG, built through an element factory so the same code draws the live
// chart with DOM APIs (createElementNS, setAttribute, text nodes; never markup strings) and the build-time sample as
// escaped static markup. No style attribute: colours and widths are presentation attributes plus classes from the
// lab stylesheet, so the CSP's style-src 'self' holds. Pixel positions use floating point for drawing only; every
// printed figure is an exact decimal string passed in by the caller.
import { effectiveDate, type Timeline, type Facts } from './insight.ts'

export const GATED_CHART = 'tenorlock-lab-gated:chart'
export const SVG_NS = 'http://www.w3.org/2000/svg'
export type H<N> = (tag: string, attrs: Record<string, string>, ...children: (N | string)[]) => N

// The browser factory: SVG elements and text nodes.
export const domSvg: H<Element> = (tag, attrs, ...children) => {
  const node = document.createElementNS(SVG_NS, tag)
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v)
  for (const c of children) node.append(typeof c === 'string' ? document.createTextNode(c) : c)
  return node
}

// The build-time factory: escaped markup, for the static sample only.
export type Markup = {markup: string}
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
export const markupSvg: H<Markup> = (tag, attrs, ...children) => ({markup: `<${tag}${Object.entries(attrs).map(([k, v]) => ` ${k}="${esc(v)}"`).join('')}>` +
  children.map(c => typeof c === 'string' ? esc(c) : c.markup).join('') + `</${tag}>`})

export const WIDTH = 360
export const PLOT_HEIGHT = 200
const LEFT = 8, RIGHT = 8, TOP = 22, BOTTOM = 30
const FONT = {'font-family': 'system-ui, -apple-system, Segoe UI, Roboto, sans-serif', 'font-size': '11'}
const INK = '#0c2b28', HOT = '#b8341a', MUTED = '#4d645e'
const n = (x: number) => (Math.round(x * 10) / 10).toString()

export type ChartWords = {fmt: (base: string) => string, title: string, desc: string}

// The plot alone, as a group of WIDTH x PLOT_HEIGHT: the balance as a step line after each due date, the reserve
// and zero lines, due-date ticks, and the dates where the line crosses the reserve and zero, labelled in words.
export function plot<N>(h: H<N>, t: Timeline, facts: Facts, words: ChartWords): N {
  // Overdue points are drawn at the as-of date, so the line never runs backward in time.
  const day = (d: string) => Date.parse(effectiveDate(t, d.slice(0, 10)) + 'T00:00:00Z') / 86_400_000
  const startDay = day(t.asOf), days = t.points.map(p => day(p.date))
  const lastDay = Math.max(startDay + 1, ...days)
  const firstDay = Math.min(startDay, ...days)
  const x = (d: number) => LEFT + (d - firstDay) / (lastDay - firstDay) * (WIDTH - LEFT - RIGHT)
  const values = [t.balance, ...t.points.map(p => p.balance_after), t.reserve, '0'].map(v => Number(BigInt(v)))
  const hi = Math.max(...values), lo = Math.min(...values)
  const span = hi - lo || 1
  const plotBottom = PLOT_HEIGHT - BOTTOM
  const y = (v: string) => TOP + (hi - Number(BigInt(v))) / span * (plotBottom - TOP)

  // Step line: flat until each due date, then down by that payment.
  let path = `M${n(x(startDay))} ${n(y(t.balance))}`
  for (const p of t.points) path += ` H${n(x(day(p.date)))} V${n(y(p.balance_after))}`
  path += ` H${n(WIDTH - RIGHT)}`

  const line = (cls: string, value: string, stroke: string, dash: string | null) => h('line', {class: cls, x1: String(LEFT), x2: String(WIDTH - RIGHT),
    y1: n(y(value)), y2: n(y(value)), stroke, 'stroke-width': '1.5', ...(dash ? {'stroke-dasharray': dash} : {})})
  const text = (cls: string, at: [number, number], body: string, anchor = 'start', fill = INK) =>
    h('text', {class: cls, x: n(at[0]), y: n(at[1]), 'text-anchor': anchor, fill, ...FONT}, body)

  const reserveY = y(t.reserve), zeroY = y('0')
  // The reserve label sits above its line at the left end (crossing marks fall later in time, to the right), and the
  // zero label above its own line at the left, or under it in the middle when the two lines are close.
  const children: (N | string)[] = [
    line('chart-zero', '0', MUTED, null),
    line('chart-reserve', t.reserve, HOT, '5 4'),
    text('chart-label', [LEFT + 2, reserveY - 4], `Reserve ${words.fmt(t.reserve)}`, 'start', HOT),
    // When the reserve line sits just above zero, the zero label goes under its line, in the middle (the axis
    // dates are at the ends), so no line runs through it.
    zeroY - reserveY < 16 ? text('chart-label', [WIDTH / 2, zeroY + 13], 'Zero', 'middle', MUTED) : text('chart-label', [LEFT, zeroY - 4], 'Zero', 'start', MUTED),
    h('path', {class: 'chart-line', d: path, fill: 'none', stroke: INK, 'stroke-width': '2.5'}),
    text('chart-label', [LEFT, Math.max(TOP - 8, y(t.balance) - 6)], `Balance ${words.fmt(t.balance)}`),
    ...t.points.map(p => h('line', {class: 'chart-tick', x1: n(x(day(p.date))), x2: n(x(day(p.date))), y1: n(plotBottom), y2: n(plotBottom + 5), stroke: MUTED, 'stroke-width': '1'})),
    text('chart-axis', [LEFT, plotBottom + 18], t.asOf.slice(0, 10)),
    ...(t.points.length ? [text('chart-axis', [WIDTH - RIGHT, plotBottom + 18], t.points[t.points.length - 1].date, 'end')] : [])
  ]
  const mark = (date: string, value: string, cls: string, fill: string) =>
    h('circle', {class: cls, cx: n(x(day(date))), cy: n(y(value)), r: '4', fill, stroke: '#ffffff', 'stroke-width': '1.5'})
  const stops = facts.stops
  if (stops.kind === 'already') children.push(mark(t.asOf, t.balance, 'chart-mark', HOT))   // below the reserve at the start
  else if (stops.kind === 'date') {
    const p = t.points.find(q => effectiveDate(t, q.date) === stops.date && BigInt(q.left_after) < 0n)
    if (p) children.push(mark(p.date, p.balance_after, 'chart-mark', HOT))
  }
  if (facts.runOut) {
    const p = t.points.find(q => effectiveDate(t, q.date) === facts.runOut && BigInt(q.balance_after) < 0n)
    if (p) children.push(mark(p.date, p.balance_after, 'chart-mark-zero', INK))
  }
  // One legend line per crossing, under the axis dates; the caller sizes the picture with legendHeight().
  legendLines(facts).forEach((line, i) => children.push(text('chart-legend', [LEFT, PLOT_HEIGHT + 8 + i * LEGEND_LINE], line)))
  return h('g', {class: 'chart-plot'}, ...children)
}

export const LEGEND_LINE = 14
// The legend in words: at most two short lines, each well inside the 344 units between the margins.
export function legendLines(facts: Facts): string[] {
  const lines: string[] = []
  if (facts.stops.kind === 'already') lines.push(`Below the reserve from the start (${facts.stops.date})`)
  else if (facts.stops.kind === 'date') lines.push(`Below the reserve on ${facts.stops.date}`)
  if (facts.runOut) lines.push(`Below zero on ${facts.runOut}`)
  return lines
}
// The height the plot needs: the plot itself, then one line per legend entry.
export const plotHeight = (facts: Facts): number => PLOT_HEIGHT + Math.max(1, legendLines(facts).length) * LEGEND_LINE

// The live chart: an image with a title and a description that states the headline in words.
export function chartSvg<N>(h: H<N>, t: Timeline, facts: Facts, words: ChartWords): N {
  return h('svg', {xmlns: SVG_NS, class: 'chart', viewBox: `0 0 ${WIDTH} ${plotHeight(facts)}`, role: 'img', 'data-gated': GATED_CHART},
    h('title', {}, words.title), h('desc', {}, words.desc), plot(h, t, facts, words))
}

// Splits text into lines of at most `max` characters, at spaces (for SVG text, which does not wrap).
export function wrap(text: string, max: number): string[] {
  const lines: string[] = []
  let line = ''
  for (const word of text.split(' ')) {
    if (line && (line + ' ' + word).length > max) { lines.push(line); line = word }
    else line = line ? line + ' ' + word : word
  }
  if (line) lines.push(line)
  return lines
}
