// Exact formatting of atomic-unit integer strings. No floating point anywhere.
// Matches the lab's display: thousands separators, trailing zeros trimmed, at least two decimals.
export function formatUnits(atomic: string, scale: number): string {
  if (!/^-?(0|[1-9][0-9]*)$/.test(atomic)) throw new Error('atomic amount must be an integer string')
  if (!Number.isInteger(scale) || scale < 0 || scale > 36) throw new Error('invalid scale')
  const negative = atomic.startsWith('-')
  const digits = (negative ? atomic.slice(1) : atomic).padStart(scale + 1, '0')
  const whole = digits.slice(0, digits.length - scale)
  const fraction = scale ? digits.slice(-scale).replace(/0+$/, '').padEnd(Math.min(2, scale), '0') : ''
  const grouped = BigInt(whole).toLocaleString('en-US')
  return (negative ? '−' : '') + grouped + (fraction ? '.' + fraction : '')
}
