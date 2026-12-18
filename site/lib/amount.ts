// Parse a human amount ("150", "149.999999") into an atomic-unit integer string. No floating point.
// Same rule as the lab: up to 30 whole digits and up to `scale` fractional digits, above zero.
export type Parsed = { ok: true, atomic: string } | { ok: false, reason: 'format' | 'zero' }

export function parseAmount(input: string, scale = 6): Parsed {
  const value = input.trim()
  const pattern = new RegExp(`^[0-9]{1,30}(\\.[0-9]{1,${scale}})?$`)
  if (!pattern.test(value)) return { ok: false, reason: 'format' }
  const [whole, fraction = ''] = value.split('.')
  const atomic = BigInt(whole + fraction.padEnd(scale, '0'))
  if (atomic === 0n) return { ok: false, reason: 'zero' }
  return { ok: true, atomic: atomic.toString() }
}
