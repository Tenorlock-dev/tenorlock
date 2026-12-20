// Which fields of an open obligation an edit changes, as the PATCH body for the existing amend route. Presentation
// logic only: amounts are converted exactly (no floating point) and every rule is still checked by the API.
// A due date shown as a day is sent only when the day changed, so a stored time of day is never rewritten by
// opening and saving the form. An emptied counterparty is sent as null, which the API treats as "none".
// No Vue import, so the dependency-free tests can run it.
type Row = Record<string, any>
export type EditForm = { label: string, due: string, counterparty: string, category: string, funding: string, outstanding: string, escrow: string }
type Parse = (text: string) => {ok: true, value: string} | {ok: false, message: string}

export function obligationChanges(row: Row, form: EditForm, parse: Parse): {ok: true, changes: Row} | {ok: false, message: string} {
  const changes: Row = {}
  const label = form.label.trim()
  if (!label) return {ok: false, message: 'Enter a label.'}
  if (label !== row.label) changes.label = label
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(form.due)) return {ok: false, message: 'Enter a due date.'}
  if (form.due !== String(row.due_at ?? '').slice(0, 10)) changes.due_at = form.due
  const counterparty = form.counterparty.trim() || null
  if (counterparty !== (row.counterparty ?? null)) changes.counterparty = counterparty
  if (form.category !== row.category) changes.category = form.category
  if (form.funding !== row.funding) changes.funding = form.funding
  let outstanding = '0'
  if (form.funding !== 'escrow_funded') {
    const o = parse(form.outstanding)
    if (!o.ok) return {ok: false, message: 'Outstanding: ' + o.message}
    outstanding = o.value
  }
  if (outstanding !== row.outstanding) changes.outstanding = outstanding
  let escrow: string | null = null
  if (form.funding !== 'unfunded') {
    const e = parse(form.escrow)
    if (!e.ok) return {ok: false, message: 'Amount in escrow: ' + e.message}
    escrow = e.value
  }
  if (escrow !== (row.escrow_funded_amount ?? null)) changes.escrow_funded_amount = escrow
  return {ok: true, changes}
}

// What closing (settling or cancelling) an open obligation does to the assessment, by its recorded funding.
// Words only, from the stored status and amount: nothing is recalculated. An open obligation is deducted by its
// outstanding amount (for a partly funded one, the part not in escrow); a fully escrow-funded one is already excluded.
export function closingEffect(funding: string, outstandingText: string): string {
  const back = ' Only reopening it, with a reason, brings it back.'
  if (funding === 'escrow_funded') return 'It is fully funded in escrow, so it is already excluded from deductions: this does not increase available funds.' + back
  if (funding === 'partially_funded') return `The remaining outstanding amount (${outstandingText}, the part not in escrow) stops reducing available funds.` + back
  if (funding === 'unfunded') return `Its outstanding amount (${outstandingText}) stops reducing available funds.` + back
  return 'Its effect on available funds could not be determined from its funding.' + back
}
