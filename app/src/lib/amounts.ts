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
