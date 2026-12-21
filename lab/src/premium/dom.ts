// A tiny DOM builder for the gated modules: elements and text nodes only, never HTML strings.
import { signed } from '../../../app/src/lib/amounts.ts'
import type { Baseline } from '../../../app/src/lib/scenarios.ts'

export function el(tag: string, attrs: Record<string, string> = {}, ...children: (Node | string)[]): HTMLElement {
  const node = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v)
  node.append(...children)
  return node
}

// A table in a labelled scroll region that the keyboard can reach. Under 560 px the stylesheet stacks each row as a
// card, with every cell named by its column (data-label), so the result is visible without sideways scrolling.
export function table(caption: string, head: string[], rows: (string | Node)[][]): HTMLElement {
  return el('div', {class: 'scroll', tabindex: '0', role: 'region', 'aria-label': caption}, el('table', {class: 'stack'}, el('caption', {class: 'sr'}, caption),
    el('thead', {}, el('tr', {}, ...head.map(h => el('th', {scope: 'col'}, h)))),
    el('tbody', {}, ...rows.map(r => el('tr', {}, el('th', {scope: 'row'}, r[0]), ...r.slice(1).map((c, i) => el('td', {'data-label': head[i + 1]}, c)))))))
}

export const amountText = (baseline: Baseline, base: string | null | undefined) => signed(base, baseline.input.assetId, {symbol: false})
