// Shared cases for the records file, versions 1 to 3. Every program that opens or saves such a file runs all of them.
//
// valid:   files that can be read. "figures" are the results by account number, as people write them. available is null when
//          something is not entered. available_if_included appears when nobody could say whether a payment is in the balance:
//          then a program must show both, or say that the answer is unclear.
//          A program that does not support one of the "features" must refuse the file and name exactly the ones it lacks.
//          times_in_future: places of times ahead of NOW. The program opens the records and asks to check the computer's clock.
//          balance_needed: accounts whose balance still counts an undone payment. The program asks for the balance again.
//          With repeats, the entries that count at NOW are in the figures: withRepeats() in repeats.ts adds them.
// questions: a payment that is asked about in one of the files with repeats, and both outcomes: today, and up to the end of the period.
// refused: changes to a valid file that every program refuses, with the reason. Each change replaces the first match.
// All cases are read at the time NOW.
import { readFileSync } from 'node:fs'

export const NOW = '2027-03-10T12:00:00Z'
export const accountId = n => 'acc_' + String(n).padStart(32, '0')
const text = name => readFileSync(new URL(`./${name}.json`, import.meta.url), 'utf8')

const one = (available, extra = {}) => ({1: {available, ...extra}})
export const valid = [
  {name: 'empty', figures: {}},
  {name: 'nothing-entered', figures: one(null, {missing: ['balance', 'reserve']})},
  {name: 'plain', figures: one('150')},
  {name: 'plain-other-writing', figures: one('150'), sameAs: 'plain'},
  {name: 'paid-not-in-balance', figures: one('150')},
  {name: 'paid-in-balance', figures: one('150')},
  {name: 'payment-undone', figures: one('150')},
  {name: 'part-payment-undone', figures: one('700')},
  {name: 'payment-on-cancelled', figures: one('700')},
  {name: 'payment-above-balance', figures: one('-350')},
  {name: 'payment-above-commitment', figures: one('79.5'), decimals: 1},
  {name: 'payment-in-doubt', figures: one('150', {available_if_included: '850'}), features: ['payments_in_doubt']},
  {name: 'payment-without-commitment', figures: one('109.75'), features: ['payments_without_commitment'], decimals: 2},
  {name: 'settled-without-payment', figures: one('850'), features: ['settled_without_payment']},
  {name: 'decimals-6', figures: one('0.700001'), decimals: 6},
  {name: 'decimals-18', figures: one('0.876543210987654322'), decimals: 18},
  {name: 'largest-amount', figures: one('-0.000000000000000001'), decimals: 18},
  {name: 'dates', figures: one('985')},
  {name: 'undated', figures: one('100'), features: ['undated_commitments']},
  {name: 'several-accounts', features: ['payments_without_commitment', 'several_units', 'several_accounts_in_one_unit', 'closed_accounts'], figures: {
    1: {available: '150'}, 2: {available: null, missing: ['reserve']}, 3: {available: '-10'}, 4: {available: null, missing: ['balance']}}},
  {name: 'labels', figures: one('994')},
  {name: 'clock-was-ahead', figures: one('150'), times_in_future: ['accounts[0].reserve.recorded_at', 'commitments[0].created_at']},
  {name: 'budgets-and-holds', figures: one('490', {available_if_included: '510'}), features: ['holds', 'budgets']},
  {name: 'budget-alone', figures: one('150'), features: ['budgets']},
  {name: 'payment-after-hold', figures: one('700'), features: ['holds']},
  {name: 'undone-in-balance', figures: one('-550'), balance_needed: [accountId(1)]},
  {name: 'wallet', figures: {1: {available: '150'}, 2: {available: '0.4'}}, decimals: 1, features: ['payments_without_commitment', 'several_units', 'wallet_readings', 'payment_matches', 'payments_elsewhere']},
  {name: 'wallet-typed-on-testnet', figures: one('150'), features: ['wallet_readings']},
  {name: 'one-currency', figures: one('150'), features: ['payments_without_commitment', 'wallet_readings', 'payment_matches', 'payments_elsewhere', 'left_out']},
  {name: 'one-currency-typed', figures: one('150'), features: ['left_out']},
  {name: 'one-currency-of-a-trial', figures: one('150'), features: ['left_out', 'trial_network']},
  // Rent of 1000, due on 20 March, counts from 13 March.
  {name: 'repeat', figures: one('1300'), features: ['repeats']},
  // Counted: 300; the rent with 600 left of February and 1050 of March; the loan of February and, from 26 February, of 28 March; the insurance.
  {name: 'repeats', figures: one('2210'), features: ['budgets', 'repeats']},
  {name: 'repeat-and-wallet', figures: {1: {available: '145'}, 2: {available: '0.4'}}, decimals: 1, features: ['payments_without_commitment', 'several_units', 'wallet_readings', 'payment_matches', 'payments_elsewhere', 'repeats']}
].map(c => ({features: [], decimals: 0, times_in_future: [], balance_needed: [], ...c, text: text(c.name)}))

// All amounts as people write them. upcoming: due day, label, amount, the day from which it counts. later: due after the period.
const RENT = ['2027-03-20', 'Rent', '1000', '2027-03-13'], entry = (letter, month) => `obl_${letter.repeat(24)}${month.replace('-', '')}00`
const COMING = [['2027-04-03', 'Rent', '900', '2027-03-27'], ['2027-04-10', 'Gym', '25', '2027-04-03']], LATER = [['2027-04-28', 'Loan', '50', '2027-03-29'], ['2027-09-15', 'Domain', '12', '2027-08-16'], ['2028-03-31', 'Insurance', '240', '2028-03-01']]
export const questions = [
  {why: 'fits today, and after the rent 500 are missing', name: 'repeat', amount: '800', verdict: 'fits', left_today: '500', outcome: 'shortfall', left_at_end: '-500', short_by: '500', first_short_on: '2027-03-20', upcoming: [RENT], later: []},
  {why: 'covered to the last unit', name: 'repeat', amount: '300', verdict: 'fits', left_today: '1000', outcome: 'covered', left_at_end: '0', short_by: '0', first_short_on: null, upcoming: [RENT], later: []},
  {why: 'does not fit today either', name: 'repeat', amount: '1301', verdict: 'does_not_fit', left_today: '-1', outcome: 'shortfall', left_at_end: '-1001', short_by: '1001', first_short_on: '2027-03-10', upcoming: [RENT], later: []},
  {why: 'the rent itself, before it counts: it is subtracted once', name: 'repeat', amount: '1000', commitment_id: entry('b', '2027-03'), verdict: 'fits', left_today: '300', outcome: 'covered', left_at_end: '300', short_by: '0', first_short_on: null, upcoming: [], later: [['2027-04-20', 'Rent', '1000', '2027-04-13']]},
  {why: 'nothing is paid', name: 'repeats', amount: '0', verdict: null, left_today: '2210', outcome: 'covered', left_at_end: '1285', short_by: '0', first_short_on: null, upcoming: COMING, later: LATER},
  {why: 'the changed rent of April is the first that is too much', name: 'repeats', amount: '2000', verdict: 'fits', left_today: '210', outcome: 'shortfall', left_at_end: '-715', short_by: '715', first_short_on: '2027-04-03', upcoming: COMING, later: LATER},
  {why: 'only the last one, due on the last day of the period', name: 'repeats', amount: '1300', verdict: 'fits', left_today: '910', outcome: 'shortfall', left_at_end: '-15', short_by: '15', first_short_on: '2027-04-10', upcoming: COMING, later: LATER},
  {why: 'the overdue rent of February: it counts already, so paying it changes nothing', name: 'repeats', amount: '600', commitment_id: entry('b', '2027-02'), verdict: 'fits', left_today: '2210', outcome: 'covered', left_at_end: '1285', short_by: '0', first_short_on: null, upcoming: COMING, later: LATER}
]

const cut = (name, share) => { const t = text(name); return t.slice(0, Math.floor(t.length * share)) }
const change = (name, from, to) => {
  const t = text(name)
  if (!t.includes(from)) throw new Error(`case is out of date: ${name} does not contain ${from}`)
  return t.replace(from, () => to)
}
const LEFT = '"left_out": [\n    "CHF"\n  ]'
const ACC2 = accountId(2), BIG = '1' + '0'.repeat(36)
export const refused = [
  // not a whole file of this kind
  {why: 'empty text', text: '', code: 'not_json'},
  {why: 'cut in the middle', text: cut('several-accounts', 0.5), code: 'not_json'},
  {why: 'only the last bracket is missing', text: text('plain').trimEnd().slice(0, -1), code: 'not_json'},
  {why: 'two files in one', text: text('plain') + text('plain'), code: 'not_json'},
  {why: 'another format', text: change('plain', '"tenorlock-records"', '"tenorlock.obligations/v1"'), code: 'not_records'},
  {why: 'a list', text: '[]', code: 'not_records'},
  {why: 'just null', text: 'null', code: 'not_records'},
  {why: 'made by a newer version', text: change('plain', '"version": 1', '"version": 4,\n  "goals": []'), code: 'newer_version', field: 'version'},
  // version 2: what came from a wallet
  {why: 'a file about a wallet that calls itself version 1', text: change('wallet', '"version": 2', '"version": 1'), code: 'unknown_field', field: 'accounts[0].network'},
  {why: 'version 2 without a wallet', text: change('plain', '"version": 1', '"version": 2'), code: 'contradiction', field: 'version'},
  {why: 'repeats in version 1', text: change('repeat', '"version": 3', '"version": 1'), code: 'unknown_field', field: 'repeats'},
  {why: 'repeats in version 2', text: change('repeat', '"version": 3', '"version": 2'), code: 'unknown_field', field: 'repeats'},
  {why: 'version 3 without a repeat', text: change('plain', '"version": 1', '"version": 3'), code: 'contradiction', field: 'version'},
  {why: 'an unknown network', text: change('wallet', '"network": "robinhood"', '"network": "Robinhood Chain"'), code: 'invalid_value', field: 'accounts[0].network'},
  {why: 'two networks in one file', text: change('wallet', '"network": "robinhood"', '"network": "robinhood-testnet"'), code: 'contradiction', field: 'accounts[1].network'},
  {why: 'a network for a currency that is on none', text: change('wallet', '"USDG"', '"USD"'), code: 'contradiction', field: 'accounts[0].network'},
  {why: 'another source of a balance', text: change('wallet', '"source": "wallet"', '"source": "bank"'), code: 'invalid_value', field: 'accounts[0].balance.source'},
  {why: 'read from a wallet, but no network', text: change('wallet', '"network": "robinhood",\n      "wallet_unit": "USDG",\n      ', ''), code: 'contradiction', field: 'accounts[0].balance.source'},
  {why: 'read from a wallet, but no time', text: change('wallet', '"as_of": "2027-03-10T10:59:58Z"', '"as_of": null'), code: 'contradiction', field: 'accounts[0].balance.source'},
  {why: 'a failed reading after a balance that was typed', text: change('wallet', ',\n        "source": "wallet"', ''), code: 'contradiction', field: 'accounts[0].failed_reading'},
  {why: 'a reason nobody knows', text: change('wallet', '"rpc_rate_limited"', '"https://node.example/key"'), code: 'invalid_value', field: 'accounts[0].failed_reading.reason'},
  {why: 'a match with the time of its block', text: change('wallet', '"day": "2027-03-09"', '"day": "2027-03-09T10:00:00Z"'), code: 'invalid_time', field: 'payments[0].match.day'},
  {why: 'a match that names its transaction', text: change('wallet', '"day": "2027-03-09"', '"day": "2027-03-09", "transaction": "0x1"'), code: 'unknown_field', field: 'payments[0].match.transaction'},
  {why: 'a match of a payment that was undone', text: change('wallet', '"status": "recorded"', '"status": "voided"'), code: 'contradiction', field: 'payments[0].match'},
  {why: 'paid from elsewhere and matched as well', text: change('wallet', '"paid_elsewhere": true', '"paid_elsewhere": true, "match": {"day": "2027-03-09"}'), code: 'contradiction', field: 'payments[1].paid_elsewhere'},
  {why: 'paid from elsewhere, but still subtracted', text: change('wallet', '"in_balance": "yes",\n      "conflict": null,\n      "status": "recorded",\n      "revision": 1', '"in_balance": "no",\n      "conflict": null,\n      "status": "recorded",\n      "revision": 1'), code: 'contradiction', field: 'payments[1].paid_elsewhere'},
  {why: 'paid from elsewhere, said as false', text: change('wallet', '"paid_elsewhere": true', '"paid_elsewhere": false'), code: 'invalid_value', field: 'payments[1].paid_elsewhere'},
  // version 2: only one of several currencies, and the currency that a wallet was read in
  {why: 'a part that calls itself version 1', text: change('one-currency-typed', '"version": 2', '"version": 1'), code: 'unknown_field', field: 'left_out'},
  {why: 'version 1 with the currency of a wallet', text: change('plain', '"unit": "', '"wallet_unit": "USDG",\n      "unit": "'), code: 'unknown_field', field: 'accounts[0].wallet_unit'},
  {why: 'what is left out as a text', text: change('one-currency-typed', LEFT, '"left_out": "CHF"'), code: 'invalid_list', field: 'left_out'},
  {why: 'an empty list of what is left out', text: change('one-currency-typed', LEFT, '"left_out": []'), code: 'invalid_value', field: 'left_out'},
  {why: 'left out: no currency code', text: change('one-currency-typed', LEFT, '"left_out": ["chf"]'), code: 'invalid_unit', field: 'left_out[0]'},
  {why: 'left out: the same twice', text: change('one-currency-typed', LEFT, '"left_out": ["CHF", "CHF"]'), code: 'contradiction', field: 'left_out[1]'},
  {why: 'left out: the currency that is in the file', text: change('one-currency', '"ETH",', '"USDG",'), code: 'contradiction', field: 'left_out[0]'},
  {why: 'left out: a hundred currencies', text: change('one-currency-typed', LEFT, `"left_out": ${JSON.stringify(Array.from({length: 100}, (_, i) => 'C' + i))}`), code: 'too_many_rows', field: 'left_out'},
  {why: 'something left out, but two currencies', text: change('wallet', '"accounts": [', '"left_out": ["EUR"],\n  "accounts": ['), code: 'contradiction', field: 'left_out'},
  {why: 'something left out, and no account', text: change('empty', '"version": 1', '"version": 2,\n  "left_out": ["EUR"]'), code: 'contradiction', field: 'left_out'},
  {why: 'a trial in version 1', text: change('plain', '"accounts": [', '"trial_network": "robinhood-testnet",\n  "accounts": ['), code: 'unknown_field', field: 'trial_network'},
  {why: 'a trial on the main network', text: change('one-currency-of-a-trial', '"robinhood-testnet"', '"robinhood"'), code: 'invalid_value', field: 'trial_network'},
  {why: 'a trial that an account says as well', text: change('wallet-typed-on-testnet', '"accounts": [', '"trial_network": "robinhood-testnet",\n  "accounts": ['), code: 'contradiction', field: 'trial_network'},
  {why: 'a wallet without the currency it was read in', text: change('one-currency', '\n      "wallet_unit": "USDG",', ''), code: 'missing_field', field: 'accounts[0].wallet_unit'},
  {why: 'the currency of a wallet, but no network', text: change('one-currency', '\n      "network": "robinhood",', ''), code: 'contradiction', field: 'accounts[0].wallet_unit'},
  {why: 'a wallet in another currency', text: change('one-currency', '"wallet_unit": "USDG"', '"wallet_unit": "EUR"'), code: 'invalid_value', field: 'accounts[0].wallet_unit'},
  {why: 'USDG that was renamed to ETH', text: change('one-currency', '"unit": "USDG"', '"unit": "ETH"').replace('"ETH",\n    "EUR"', '"EUR"'), code: 'contradiction', field: 'accounts[0].wallet_unit'},
  {why: 'version as text', text: change('plain', '"version": 1', '"version": "1"'), code: 'invalid_version', field: 'version'},
  {why: 'another scale', text: change('plain', '"scale": 18', '"scale": 6'), code: 'invalid_value', field: 'scale'},
  // fields
  {why: 'unknown field at the top', text: change('plain', '"scale": 18', '"scale": 18, "goals": []'), code: 'unknown_field', field: 'goals'},
  {why: 'unknown field in a row', text: change('plain', '"category"', '"counterparty": "A", "category"'), code: 'unknown_field', field: 'commitments[0].counterparty'},
  {why: 'a field named __proto__', text: change('plain', '"category"', '"__proto__": null, "category"'), code: 'unknown_field', field: 'commitments[0].__proto__'},
  {why: 'missing list of payments', text: change('plain', ',\n  "payments": []', ''), code: 'missing_field', field: 'payments'},
  {why: 'missing balance, which is not the same as null', text: change('nothing-entered', '"balance": null,', ''), code: 'missing_field', field: 'accounts[0].balance'},
  {why: 'the same field twice', text: change('plain', '"outstanding": "700', '"outstanding": "1", "outstanding": "700'), code: 'duplicate_field', field: 'outstanding'},
  {why: 'the same field twice, written differently', text: change('plain', '"outstanding": "700', '"outstandin\\u0067": "1", "outstanding": "700'), code: 'duplicate_field', field: 'outstanding'},
  {why: 'a list in place of an entry', text: change('plain', '"payments": []', '"payments": [[]]'), code: 'invalid_object', field: 'payments[0]'},
  {why: 'an entry in place of a list', text: change('plain', '"payments": []', '"payments": {}'), code: 'invalid_list', field: 'payments'},
  // amounts
  {why: 'an amount as a number', text: change('plain', '"outstanding": "700000000000000000000"', '"outstanding": 700'), code: 'invalid_amount', field: 'commitments[0].outstanding'},
  {why: 'an amount with a dot', text: change('plain', '"700000000000000000000"', '"700.50"'), code: 'invalid_amount', field: 'commitments[0].outstanding'},
  {why: '19 decimal places', text: change('decimals-18', '"123456789012345678"', '"0.1234567890123456789"'), code: 'invalid_amount', field: 'commitments[0].outstanding'},
  {why: 'a zero in front', text: change('plain', '"700000000000000000000"', '"0700"'), code: 'invalid_amount', field: 'commitments[0].outstanding'},
  {why: 'a negative balance', text: change('plain', '"amount": "1000', '"amount": "-1000'), code: 'invalid_amount', field: 'accounts[0].balance.amount'},
  {why: '37 digits', text: change('plain', '"700000000000000000000"', `"${BIG}"`), code: 'amount_out_of_range', field: 'commitments[0].outstanding'},
  {why: 'an open commitment over nothing', text: change('plain', '"700000000000000000000"', '"0"'), code: 'zero_amount', field: 'commitments[0].outstanding'},
  {why: 'a payment of nothing', text: change('paid-not-in-balance', '"amount": "700000000000000000000"', '"amount": "0"'), code: 'zero_amount', field: 'payments[0].amount'},
  // dates
  {why: '29 February in a year without one', text: change('dates', '2028-02-29', '2027-02-29'), code: 'invalid_time', field: 'commitments[0].due_at'},
  {why: 'a time zone other than UTC', text: change('dates', '2027-03-30T22:00:00Z', '2027-03-31T00:00:00+02:00'), code: 'invalid_time', field: 'commitments[2].due_at'},
  {why: 'no time zone', text: change('plain', '2027-03-31T23:59:59Z', '2027-03-31T23:59:59'), code: 'invalid_time', field: 'commitments[0].due_at'},
  {why: 'a date without a time', text: change('plain', '2027-03-31T23:59:59Z', '2027-03-31'), code: 'invalid_time', field: 'commitments[0].due_at'},
  {why: 'parts of a second', text: change('plain', '2027-03-31T23:59:59Z', '2027-03-31T23:59:59.000Z'), code: 'invalid_time', field: 'commitments[0].due_at'},
  {why: 'an empty date', text: change('plain', '2027-03-31T23:59:59Z', ''), code: 'invalid_time', field: 'commitments[0].due_at'},
  {why: 'a balance newer than the moment it was entered', text: change('plain', '"as_of": "2027-03-08', '"as_of": "2027-03-09'), code: 'contradiction', field: 'accounts[0].balance.as_of'},
  // IDs, links and states
  {why: 'an ID of the wrong kind', text: change('plain', '"id": "obl_', '"id": "acc_'), code: 'invalid_id', field: 'commitments[0].id'},
  {why: 'the same commitment twice', text: change('payment-above-commitment', 'obl_00000000000000000000000000000002', 'obl_00000000000000000000000000000001'), code: 'duplicate_id', field: 'commitments[1].id'},
  {why: 'a commitment of an unknown account', text: change('plain', `"account_id": "${accountId(1)}"`, `"account_id": "${ACC2}"`), code: 'unknown_reference', field: 'commitments[0].account_id'},
  {why: 'a payment for an unknown commitment', text: change('paid-not-in-balance', '"commitment_id": "obl_00000000000000000000000000000001"', '"commitment_id": "obl_00000000000000000000000000000009"'), code: 'unknown_reference', field: 'payments[0].commitment_id'},
  {why: 'the same account twice', text: change('several-accounts', `"id": "${ACC2}"`, `"id": "${accountId(1)}"`), code: 'duplicate_id', field: 'accounts[1].id'},
  {why: 'the same payment twice', text: change('part-payment-undone', 'pay_00000000000000000000000000000002', 'pay_00000000000000000000000000000001'), code: 'duplicate_id', field: 'payments[1].id'},
  {why: 'revision zero', text: change('plain', '"revision": 7', '"revision": 0'), code: 'invalid_value', field: 'revision'},
  {why: 'a revision with decimal places that would be lost', text: change('plain', '"revision": 7', '"revision": 7.0000000000000000001'), code: 'invalid_value', field: 'revision'},
  {why: 'a revision written as 7.0', text: change('plain', '"revision": 7', '"revision": 7.0'), code: 'invalid_value', field: 'revision'},
  {why: 'a revision after which no save would be possible', text: change('plain', '"revision": 7', '"revision": 1000000000001'), code: 'invalid_value', field: 'revision'},
  {why: 'half a revision', text: change('plain', '"revision": 7', '"revision": 7.5'), code: 'invalid_value', field: 'revision'},
  {why: 'an unknown status', text: change('plain', '"category": "promise",\n      "status": "open"', '"category": "promise",\n      "status": "paid"'), code: 'invalid_value', field: 'commitments[0].status'},
  {why: 'a unit in small letters', text: change('plain', '"USD"', '"usd"'), code: 'invalid_unit', field: 'accounts[0].unit'},
  {why: 'in the balance, but no balance', text: change('payment-in-doubt', /"balance": \{[^}]*\}/.exec(text('payment-in-doubt'))[0], '"balance": null').replace('"unknown"', '"yes"'), code: 'contradiction', field: 'payments[0].in_balance'},
  {why: 'perhaps in the balance, but no balance', text: change('payment-in-doubt', /"balance": \{[^}]*\}/.exec(text('payment-in-doubt'))[0], '"balance": null'), code: 'contradiction', field: 'payments[0].in_balance'},
  {why: 'more taken off than paid', text: change('paid-not-in-balance', '"covered": "700', '"covered": "701'), code: 'contradiction', field: 'payments[0].covered'},
  {why: 'a commitment, but not how much was taken off', text: change('paid-not-in-balance', '"covered": "700000000000000000000"', '"covered": null'), code: 'contradiction', field: 'payments[0].covered'},
  {why: 'taken off a closed commitment', text: change('payment-on-cancelled', '"covered": "0"', '"covered": "1"'), code: 'contradiction', field: 'payments[0].conflict'},
  {why: 'two default accounts of one unit', text: change('several-accounts', '"is_default": false', '"is_default": true'), code: 'contradiction', field: 'accounts[2].is_default'},
  // labels
  {why: 'an empty label', text: change('plain', '"Rent"', '""'), code: 'invalid_label', field: 'commitments[0].label'},
  {why: 'a label of 61 characters', text: change('labels', 'x'.repeat(60), 'x'.repeat(61)), code: 'invalid_label', field: 'commitments[4].label'},
  {why: 'a label that changes the writing direction', text: change('plain', '"Rent"', '"Rent \\u202e 001"'), code: 'invalid_label', field: 'commitments[0].label'},
  {why: 'a wallet address in a label', text: change('plain', '"Rent"', `"to 0x${'ab'.repeat(20)}"`), code: 'invalid_label', field: 'commitments[0].label'},
  {why: 'a label damaged by a wrong text encoding', text: change('plain', '"Rent"', '"Miete f\ufffdr M\ufffdrz"'), code: 'invalid_label', field: 'commitments[0].label'},
  {why: 'a label that looks empty', text: change('plain', '"Rent"', '"\u3164"'), code: 'invalid_label', field: 'commitments[0].label'},
  // kept for later
  {why: 'an account at a wallet address', text: change('plain', '"unit": "USD"', '"unit": "USD", "chain_id": 46630, "address": "0x1"'), code: 'unsupported', names: ['wallet_accounts']},
  {why: 'a balance read from a chain', text: change('plain', '"as_of"', '"source": "chain", "block_number": "5", "block_hash": "0x1", "block_time": "1", "finality": "finalized", "as_of"'), code: 'unsupported', names: ['wallet_accounts']},
  {why: 'a payment reference and an import source', text: change('paid-not-in-balance', '"in_balance"', '"external_ref": "A-1", "in_balance"').replace('"category"', '"source_ns": "books", "source_id": "1", "category"'), code: 'unsupported', names: ['payment_references', 'import_sources']}
].map(c => ({field: null, names: [], ...c}))
// What a program without budgets and holds refuses by name, whatever is inside: it cannot judge the contents.
export const unknown = [
  {why: 'holds', text: change('plain', '"payments": []', '"payments": [], "holds": [{"id": "hld_1"}]'), code: 'unsupported', names: ['holds']},
  {why: 'budgets', text: change('plain', '"payments": []', '"payments": [], "budgets": [{"id": "bud_1"}]'), code: 'unsupported', names: ['budgets']},
  {why: 'a commitment made from a hold, on a budget', text: change('plain', '"category"', '"from_hold": "hld_1", "budget_id": "bud_1", "budget_period": "all", "category"'), code: 'unsupported', names: ['holds', 'budgets']},
  {why: 'a payment later than its hold', text: change('payment-on-cancelled', '"already_settled"', '"late"'), code: 'unsupported', names: ['holds']}
].map(c => ({field: null, ...c}))
// Faults inside budgets and holds, for programs that use them. Every other program names what it lacks instead.
const both = (from, to) => change('budgets-and-holds', from, to), BUD1 = 'bud_' + '1'.padStart(32, '0'), BUD9 = 'bud_' + '9'.padStart(32, '0'), OBL9 = 'obl_' + '9'.padStart(32, '0')
export const refusedInside = [
  {why: 'the same budget twice', text: both('"id": "bud_00000000000000000000000000000002"', `"id": "${BUD1}"`), code: 'duplicate_id', field: 'budgets[1].id'},
  {why: 'a commitment on an unknown budget', text: both(`"budget_id": "${BUD1}"`, `"budget_id": "${BUD9}"`), code: 'unknown_reference', field: 'commitments[0].budget_id'},
  {why: 'a budget, but not where it counts', text: both(/,\s*"budget_period": "2027-03"/.exec(text('budgets-and-holds'))[0], ''), code: 'contradiction', field: 'commitments[0].budget_period'},
  {why: 'a month other than that of the due date', text: both('"budget_period": "2027-03"', '"budget_period": "2027-04"'), code: 'contradiction', field: 'commitments[0].budget_period'},
  {why: 'a month that does not exist', text: both('"budget_period": "2027-03"', '"budget_period": "2027-13"'), code: 'invalid_value', field: 'commitments[0].budget_period'},
  {why: 'a month on a budget without months', text: both('"period": "month"', '"period": "once"'), code: 'contradiction', field: 'commitments[0].budget_period'},
  {why: 'a budget for each week', text: both('"period": "month"', '"period": "week"'), code: 'invalid_value', field: 'budgets[0].period'},
  {why: 'a budget in another currency', text: both(/"id": "bud_0*1",\s*"unit": "USD"/.exec(text('budgets-and-holds'))[0], `"id": "${BUD1}", "unit": "EUR"`), code: 'contradiction', field: 'commitments[0].budget_id'},
  {why: 'a limit as a number', text: both('"limit_amount": "80000000000000000000"', '"limit_amount": 80'), code: 'invalid_amount', field: 'budgets[1].limit_amount'},
  {why: 'money on hold for an unknown commitment', text: both(/"commitment_id": "obl_0*1",\s*"budget_id"/.exec(text('budgets-and-holds'))[0], `"commitment_id": "${OBL9}", "budget_id"`), code: 'unknown_reference', field: 'holds[0].commitment_id'},
  {why: 'a hold that has ended', text: both('"state": "active"', '"state": "expired"'), code: 'invalid_value', field: 'holds[0].state'},
  {why: 'more time left than asked for', text: both('"left_ms": 1800000', '"left_ms": 3600001'), code: 'contradiction', field: 'holds[0].left_ms'},
  {why: 'a hold without time that still counts', text: both('"left_ms": 1800000', '"left_ms": 0'), code: 'contradiction', field: 'holds[0].left_ms'},
  {why: 'a hold for more than 24 hours', text: both('"ttl_ms": 86400000', '"ttl_ms": 86400001'), code: 'invalid_value', field: 'holds[1].ttl_ms'},
  {why: 'a hold over nothing', text: both('"amount": "50000000000000000000"', '"amount": "0"'), code: 'zero_amount', field: 'holds[1].amount'},
  {why: 'in doubt, although no payment was started', text: both('"newer_balance": false', '"newer_balance": true'), code: 'contradiction', field: 'holds[0].newer_balance'},
  {why: 'who made the hold', text: both('"newer_balance": false', '"agent": "A", "newer_balance": false'), code: 'unknown_field', field: 'holds[0].agent'},
  {why: 'a payment that names a hold', text: both('"in_balance": "no"', '"hold_id": "hld_00000000000000000000000000000009", "in_balance": "no"'), code: 'unknown_reference', field: 'payments[0].hold_id'},
  {why: 'a payment without a month', text: change('budgets-and-holds', text('budgets-and-holds').slice(text('budgets-and-holds').indexOf('"payments"')), text('budgets-and-holds').slice(text('budgets-and-holds').indexOf('"payments"')).replace('"budget_period": "2027-03"', '"budget_period": "undated"')), code: 'contradiction', field: 'payments[0].budget_period'}
].map(c => ({names: [], ...c}))

// Faults inside repeats, for programs that use them. Every other program names what it lacks.
const inside = (from, to, name = 'repeats') => change(name, from, to), only = (from, to) => change('repeat', from, to)
export const refusedRepeats = [
  {why: 'an empty list of repeats', text: only(/"repeats": \[[^\]]*\]/.exec(text('repeat'))[0], '"repeats": []'), code: 'contradiction', field: 'version'},
  {why: 'an ID of the wrong kind', text: only('"rep_', '"obl_'), code: 'invalid_id', field: 'repeats[0].id'},
  {why: 'another month in the ID', text: only('bbb20270300', 'bbb20270400'), code: 'contradiction', field: 'repeats[0].first'},
  {why: 'the same rule twice', text: inside('"rep_bbbbbbbbbbbbbbbbbbbbbbbb20270300"', '"rep_bbbbbbbbbbbbbbbbbbbbbbbb20270100"'), code: 'duplicate_id', field: 'repeats[1].id'},
  {why: 'two rules of one repeat for the same month', text: inside('"last": "2027-02"', '"last": "2027-03"'), code: 'contradiction', field: 'repeats[1].first'},
  {why: 'two rules of one repeat without an end', text: inside('"last": "2027-02"', '"last": null'), code: 'contradiction', field: 'repeats[1].first'},
  {why: 'two rules of one repeat with another rhythm', text: inside(/"every_months": 1,\s*"day": 3,/.exec(text('repeats'))[0], '"every_months": 3, "day": 3,'), code: 'contradiction', field: 'repeats[1].every_months'},
  {why: 'two rules of one repeat in two accounts', text: change('repeat-and-wallet', '"repeats": [', `"repeats": [${JSON.stringify({id: 'rep_' + 'c'.repeat(24) + '20270100', account_id: accountId(2), category: 'promise', amount: '5', label: null, every_months: 1, day: 1, first: '2027-01', last: '2027-02', days_before: 7, revision: 1, created_at: '2027-01-01T09:00:00Z'})},`), code: 'contradiction', field: 'repeats[1].account_id'},
  {why: 'every two months', text: only('"every_months": 1', '"every_months": 2'), code: 'invalid_value', field: 'repeats[0].every_months'},
  {why: 'the 32nd', text: only('"day": 20', '"day": 32'), code: 'invalid_value', field: 'repeats[0].day'},
  {why: 'the day as a text', text: only('"day": 20', '"day": "20"'), code: 'invalid_value', field: 'repeats[0].day'},
  {why: 'a month that does not exist', text: only('"first": "2027-03"', '"first": "2027-13"'), code: 'invalid_time', field: 'repeats[0].first'},
  {why: 'a date in place of a month', text: only('"last": null', '"last": "2027-05-20"'), code: 'invalid_time', field: 'repeats[0].last'},
  {why: 'an end before the start', text: only('"last": null', '"last": "2027-02"'), code: 'contradiction', field: 'repeats[0].last'},
  {why: 'an end in a month that is none of its months', text: inside(/"day": 15,\s*"first": "2027-09",\s*"last": null/.exec(text('repeats'))[0], '"day": 15, "first": "2027-09", "last": "2028-08"'), code: 'contradiction', field: 'repeats[6].last'},
  {why: 'counts from the moment before: no number of days', text: only('"days_before": 7', '"days_before": 0'), code: 'invalid_value', field: 'repeats[0].days_before'},
  {why: 'more days than a month has', text: only('"days_before": 7', '"days_before": 31'), code: 'invalid_value', field: 'repeats[0].days_before'},
  {why: 'counts later than its rhythm says', text: inside('"counts_from": "2027-02-26"', '"counts_from": "2027-03-01"'), code: 'contradiction', field: 'repeats[3].counts_from'},
  {why: 'counts earlier than so many days before', text: inside('"counts_from": "2027-02-26"', '"counts_from": "2027-02-25"'), code: 'contradiction', field: 'repeats[3].counts_from'},
  {why: 'counts from a day that does not exist', text: inside('"counts_from": "2027-02-26"', '"counts_from": "2027-02-30"'), code: 'invalid_time', field: 'repeats[3].counts_from'},
  {why: 'an amount of nothing', text: only('"amount": "1000000000000000000000"', '"amount": "0"'), code: 'zero_amount', field: 'repeats[0].amount'},
  {why: 'an amount as a number', text: only('"amount": "1000000000000000000000"', '"amount": 1000'), code: 'invalid_amount', field: 'repeats[0].amount'},
  {why: 'an unknown account', text: only('"account_id": "' + accountId(1), '"account_id": "' + accountId(2)), code: 'unknown_reference', field: 'repeats[0].account_id'},
  {why: 'an unknown budget', text: inside(/"days_before": 7,\s*"budget_id": "bud_0*1"/.exec(text('repeats'))[0], '"days_before": 7, "budget_id": "bud_00000000000000000000000000000009"'), code: 'unknown_reference', field: 'repeats[0].budget_id'},
  {why: 'an entry in another account than its repeat', text: inside('"id": "obl_bbbbbbbbbbbbbbbbbbbbbbbb20270100"', '"id": "obl_cccccccccccccccccccccccc20270300"', 'repeats').replaceAll('obl_bbbbbbbbbbbbbbbbbbbbbbbb20270100', 'obl_cccccccccccccccccccccccc20270300').replace(/"repeats": \[[^]*$/, `"repeats": [${JSON.stringify({id: 'rep_' + 'c'.repeat(24) + '20270300', account_id: accountId(2), category: 'promise', amount: '5', label: null, every_months: 1, day: 1, first: '2027-03', last: null, days_before: 7, revision: 1, created_at: '2027-03-01T09:00:00Z'})}]\n}`), code: 'unknown_reference', field: 'repeats[0].account_id'},
  {why: 'an entry without a month', text: inside('"id": "obl_dddddddddddddddddddddddd20270100"', '"id": "obl_dddddddddddddddddddddddd20271300"'), code: 'contradiction', field: 'commitments[4].id'},
  {why: 'a last payment, which the file does not know', text: only('"last": null', '"times": 3, "last": null'), code: 'unknown_field', field: 'repeats[0].times'},
  {why: 'an amount that nobody knows', text: only('"amount": "1000000000000000000000"', '"amount": null'), code: 'invalid_amount', field: 'repeats[0].amount'},
  {why: 'a label that looks empty', text: only('"Rent"', '"\u3164"'), code: 'invalid_label', field: 'repeats[0].label'}
].map(c => ({names: [], ...c}))
