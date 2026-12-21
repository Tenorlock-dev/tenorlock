// Amounts on screen (P7). Exact: base-unit strings in, decimal strings out, never floating point. The rules are
// core's, so the dashboard, the API and the agents agree to the last digit.
import { ASSETS, DomainError, findAsset, formatUnits, parseHumanAmount } from '../../../src/core.ts'

export const ASSET_CHOICES = ASSETS.map(a => ({id: a.assetId, symbol: a.symbol, decimals: a.decimals}))
export const assetOf = (ref: string) => findAsset(ref)

// "1234.5" in USDG -> "1234500000". Returns an error message instead of throwing, for form fields.
export function toBaseUnits(text: string, assetRef: string): {ok: true, value: string} | {ok: false, message: string} {
  const asset = findAsset(assetRef)
  try { return {ok: true, value: parseHumanAmount(text.trim(), asset.decimals)} } catch (error) {
    const code = error instanceof DomainError ? error.code : 'invalid_amount'
    const message = {
      excess_precision: `${asset.symbol} has ${asset.decimals} decimal places at most.`,
      signed_amount: 'Enter the amount without a sign.',
      exponent_not_allowed: 'Write the amount in full, without an exponent.',
      ambiguous_separator: 'Use digits and one dot only, without thousands separators.'
    }[code] ?? 'Enter an amount such as 1250 or 1250.50.'
    return {ok: false, message}
  }
}

// "1234500000" in USDG -> "1,234.5 USDG". Grouping is for reading only; the digits are exact.
export function show(base: string | null | undefined, assetRef: string, {symbol = true} = {}): string {
  if (base === null || base === undefined) return 'Unknown'
  const asset = findAsset(assetRef)
  const [whole, fraction] = formatUnits(base, asset.decimals).split('.')
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return grouped + (fraction ? '.' + fraction : '') + (symbol ? ' ' + asset.symbol : '')
}

// A genuinely negative amount (for example what is available when obligations and the reserve exceed the balance) is
// written with a true minus sign, U+2212, and its exact digits: "−200 USDG". Zero is "0" whatever sign it arrives with,
// and a positive amount gets no sign. Only the glyph is presentation: the API, receipts and exports keep the ASCII
// signed string. Explain and Scenarios both use this one rule.
export const MINUS = '\u2212'
export function signed(base: string | null | undefined, assetRef: string, {symbol = true} = {}): string {
  if (base === null || base === undefined || !base.startsWith('-')) return show(base, assetRef, {symbol})
  const magnitude = base.slice(1)
  if (magnitude === '0') return show('0', assetRef, {symbol})
  // Anything but digits after the sign is malformed: core's formatter refuses it, as for any other bad amount.
  return /^[0-9]+$/.test(magnitude) ? MINUS + show(magnitude, assetRef, {symbol}) : show(base, assetRef, {symbol})
}
