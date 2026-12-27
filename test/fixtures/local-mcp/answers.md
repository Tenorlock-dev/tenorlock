## Nothing is saved

> get_overview {}
Nothing is saved on this computer yet. Commitments, a balance and a reserve can be saved with add_commitment, set_balance and set_reserve.

> list_commitments {}
Nothing is saved on this computer yet. Commitments, a balance and a reserve can be saved with add_commitment, set_balance and set_reserve.

> list_payments {}
Nothing is saved on this computer yet. Commitments, a balance and a reserve can be saved with add_commitment, set_balance and set_reserve.

> list_checks {}
Nothing is saved on this computer yet. Commitments, a balance and a reserve can be saved with add_commitment, set_balance and set_reserve.

> export_records {}
Nothing is saved on this computer yet. Commitments, a balance and a reserve can be saved with add_commitment, set_balance and set_reserve.

> records_info {}
Nothing is saved on this computer yet. The file will be <folder>/w/workspace.db.

> check_with_records {"unit":"USD","amount":"5"}
Unknown whether 5 USD fits: no balance and no reserve saved in USD. Ask the user for both. <notice>

## Commitments

> add_commitment {"unit":"USD","amount":"700","due":"2027-01-05","label":"Rent","request_key":"rent-key"}
Saved: commitment of 700 USD, due 2027-01-05, open. Available in USD is unknown: no balance and no reserve saved. Committed 700 USD (1 commitment).

> add_commitment {"unit":"USD","amount":"700","due":"2027-01-05","label":"Rent","request_key":"rent-key"}
Already saved on 2026-12-23 at 12:00 UTC, not saved again: commitment of 700 USD, due 2027-01-05, open. Available in USD is unknown: no balance and no reserve saved. Committed 700 USD (1 commitment).

> add_commitment {"unit":"USD","amount":"700","due":"2027-01-05","label":"Rent"}
[refused] Not done. separate: The same was saved a moment ago, see below, and nothing was saved again. If the user means another one, send separate true. Listed: commitment obl-1 of 700, open, revision 1. No balance is saved.

> add_commitment {"unit":"USD","amount":"1","request_key":"rent-key"}
[refused] Not done. request_key: This key was already used for something else, so nothing was saved now. Send a new key for a new action. Listed: commitment obl-1 of 700, open, revision 1. No balance is saved.

> add_commitment {"unit":"USD","amount":"55.5","category":"debt"}
Saved: commitment of 55.5 USD, without a due date, open. Available in USD is unknown: no balance and no reserve saved. Committed 755.5 USD (2 commitments).

> add_commitment {"unit":"USD","amount":"20","due":"2026-12-01","label":"Old"}
Saved: commitment of 20 USD, due 2026-12-01, open. Available in USD is unknown: no balance and no reserve saved. Committed 775.5 USD (3 commitments).

> add_commitment {"unit":"USD","amount":"30","due":"2026-12-28"}
Saved: commitment of 30 USD, due 2026-12-28, open. Available in USD is unknown: no balance and no reserve saved. Committed 805.5 USD (4 commitments).

> update_commitment {"commitment_id":"obl-2","revision":1,"amount":"50","due":"2027-06-30","label":"Loan"}
Saved: commitment of 50 USD, due 2027-06-30, revision 2. Available in USD is unknown: no balance and no reserve saved. Committed 800 USD (4 commitments).

> update_commitment {"commitment_id":"obl-2","revision":1,"amount":"1"}
[refused] Not done. revision: This commitment was changed in the meantime. Nothing was changed now. Look at it below, then send its revision. Listed: commitment obl-2 of 50, open, revision 2. No balance is saved.

> update_commitment {"commitment_id":"obl-2","revision":2,"remove":["due","label"]}
Saved: commitment of 50 USD, without a due date, revision 3. The old label is gone from the file and its backups, but not from records files made earlier. Available in USD is unknown: no balance and no reserve saved. Committed 800 USD (4 commitments).

> update_commitment {"commitment_id":"obl-2","revision":3}
[refused] Not done. input: Send at least one thing to change.

> update_commitment {"commitment_id":"obl-2","revision":3,"remove":["due"],"due":"2027-01-01"}
[refused] Not done. remove: The same thing is both changed and removed.

> set_commitment_status {"commitment_id":"obl-3","revision":1,"status":"cancelled"}
Saved: the commitment of 20 USD is cancelled. Available in USD is unknown: no balance and no reserve saved. Committed 780 USD (3 commitments).

> set_commitment_status {"commitment_id":"obl-3","revision":2,"status":"cancelled"}
[refused] Not done. status: The commitment is already in this state. Listed: commitment obl-3 of 20, cancelled, revision 2. No balance is saved.

> update_commitment {"commitment_id":"obl-3","revision":2,"amount":"3"}
[refused] Not done. commitment_id: This commitment is paid or cancelled. Only its label can be removed. If it was paid and the amount or the day is wrong, take the payment back with undo_payment and record it again. If it was cancelled, open it again with set_commitment_status first. Listed: commitment obl-3 of 20, cancelled, revision 2. No balance is saved.

> update_commitment {"commitment_id":"obl-3","revision":2,"remove":["label"]}
Saved: the label of this cancelled commitment is removed, revision 3. The old label is gone from the file and its backups, but not from records files made earlier. Available in USD is unknown: no balance and no reserve saved. Committed 780 USD (3 commitments).

> list_commitments {}
3 open commitments: 30 USD due 2026-12-28 (obl-4, revision 1); 700 USD due 2027-01-05 "Rent" (obl-1, revision 1); 50 USD without a due date (obl-2, revision 3). 1 more is paid or cancelled: ask with status all.

> list_commitments {"status":"cancelled"}
1 cancelled commitment: 20 USD due 2026-12-01 (obl-3, revision 3).

> list_commitments {"status":"settled"}
0 settled commitments.

> list_commitments {"status":"all"}
4 saved commitments: 20 USD due 2026-12-01 cancelled (obl-3, revision 3); 30 USD due 2026-12-28 open (obl-4, revision 1); 700 USD due 2027-01-05 "Rent" open (obl-1, revision 1); 50 USD without a due date open (obl-2, revision 3).

> list_commitments {"unit":"EUR"}
0 open commitments.

## Balance, reserve and checks

> check_with_records {"unit":"USD","amount":"5"}
Unknown whether 5 USD fits: no balance and no reserve saved. Ask the user. Available in USD is unknown: no balance and no reserve saved. Committed 780 USD (3 commitments). <notice>

> get_overview {"unit":"EUR"}
Nothing is saved in EUR.

> get_overview {}
Available in USD is unknown: no balance and no reserve saved. Committed 780 USD (3 commitments). Due in USD, without overlap: overdue 0; due in days 0 to 7 30; due in days 8 to 30 700; due after day 30 0; without due date 50. <notice>

> set_reserve {"unit":"USD","amount":"100"}
Saved: reserve of 100 USD. Available in USD is unknown: no balance saved. Committed 780 USD (3 commitments).

> set_reserve {"unit":"USD"}
[refused] Not done. amount: Send either amount, or remove true.

> set_balance {"unit":"USD","amount":"1000","date":"2026-12-22","request_key":"balance-key"}
Saved: balance of 1000 USD. Available = balance 1000 USD (from 2026-12-22) - committed 780 USD (3 commitments) - reserve 100 USD = 120 USD.

> set_balance {"unit":"USD","amount":"1000","request_key":"balance-key"}
[refused] Not done. request_key: This key was already used for something else, so nothing was saved now. Send a new key for a new action. Saved now: balance 1000 USD, date 2026-12-22, balance_number 1.

> set_balance {"unit":"USD","amount":"900"}
[refused] Not done. balance_number: A balance is already saved, see below. Send its balance_number. For a payment, also ask the user whether that balance already contains it, and send in_balance. Saved now: balance 1000 USD, date 2026-12-22, balance_number 1.

> set_balance {"unit":"USD","amount":"900","balance_number":7}
[refused] Not done. balance_number: Another balance was saved in the meantime. Nothing was changed. Compare it with the figures below, then send its balance_number. Saved now: balance 1000 USD, date 2026-12-22, balance_number 1.

> check_with_records {"unit":"USD","amount":"120"}
The payment of 120 USD fits: 0 USD would be left above the reserve. Available = balance 1000 USD (from 2026-12-22) - committed 780 USD (3 commitments) - reserve 100 USD = 120 USD. <notice>

> check_with_records {"unit":"USD","amount":"120.01"}
The payment of 120.01 USD does not fit: short by 0.01 USD. Available = balance 1000 USD (from 2026-12-22) - committed 780 USD (3 commitments) - reserve 100 USD = 120 USD. <notice>

> check_with_records {"commitment_id":"obl-1","amount":"700"}
Paying 700 USD for this commitment fits: 200 USD would be left above the reserve, before the other open commitments. Available = balance 1000 USD (from 2026-12-22) - committed 780 USD (3 commitments) - reserve 100 USD = 120 USD. <notice>

> check_with_records {"commitment_id":"obl-1","amount":"901"}
Paying 901 USD for this commitment does not fit: short by 1 USD. Afterwards the other commitments and the reserve are short by 81 USD. Available = balance 1000 USD (from 2026-12-22) - committed 780 USD (3 commitments) - reserve 100 USD = 120 USD. <notice>

> check_with_records {"commitment_id":"obl-1","amount":"850"}
Paying 850 USD for this commitment does not fit: 150 USD of it is more than the commitment, and that is not available. Afterwards the other commitments and the reserve are short by 30 USD. Available = balance 1000 USD (from 2026-12-22) - committed 780 USD (3 commitments) - reserve 100 USD = 120 USD. <notice>

> check_with_records {"commitment_id":"obl-3","amount":"1"}
[refused] Not done. commitment_id: This commitment was cancelled. Do not pay. Nothing was changed. Tell the user. If it is to be paid after all, open it again with set_commitment_status first. Listed: commitment obl-3 of 20, cancelled, revision 3. Saved now: balance 1000 USD, date 2026-12-22, balance_number 1.

> check_with_records {"commitment_id":"obl-1","unit":"EUR","amount":"1"}
[refused] Not done. unit: The commitment, hold or budget named here is in another currency. Listed: commitment obl-1 of 700, open, revision 1. Saved now: balance 1000 USD, date 2026-12-22, balance_number 1.

> check_with_records {"amount":"1"}
[refused] Not done. unit: This is missing. Ask the user for it; do not assume a value.

> list_checks {"limit":1}
1 earlier check, not updated since: 2026-12-23T12:00:00Z 850 USD does not fit.

> list_checks {}
6 earlier checks, not updated since: 2026-12-23T12:00:00Z 850 USD does not fit; 2026-12-23T12:00:00Z 901 USD does not fit; 2026-12-23T12:00:00Z 700 USD fits; 2026-12-23T12:00:00Z 120.01 USD does not fit; 2026-12-23T12:00:00Z 120 USD fits; 2026-12-23T12:00:00Z 5 USD unknown.

## Payments

> record_payment {"commitment_id":"obl-1","amount":"700"}
[refused] Not done. balance_number: A balance is already saved, see below. Send its balance_number. For a payment, also ask the user whether that balance already contains it, and send in_balance. Saved now: balance 1000 USD, date 2026-12-22, balance_number 1.

> record_payment {"commitment_id":"obl-1","amount":"700","balance_number":1}
[refused] Not done. in_balance: Ask the user whether the saved balance already contains this payment: "yes", "no" or "unknown". Saved now: balance 1000 USD, date 2026-12-22, balance_number 1.

> record_payment {"commitment_id":"obl-1","amount":"200","date":"2026-12-23","request_key":"first-pay","in_balance":"no","balance_number":1}
Recorded: payment of 200 USD. 500 USD of the commitment is still open. Available = balance 1000 USD (from 2026-12-22) - committed 580 USD (3 commitments) - paid but not in the balance 200 USD - reserve 100 USD = 120 USD.

> record_payment {"commitment_id":"obl-1","amount":"200","date":"2026-12-23","request_key":"first-pay","in_balance":"no","balance_number":1}
Already recorded on 2026-12-23 at 12:00 UTC, not recorded again: payment of 200 USD. 500 USD of the commitment is still open. Available = balance 1000 USD (from 2026-12-22) - committed 580 USD (3 commitments) - paid but not in the balance 200 USD - reserve 100 USD = 120 USD.

> record_payment {"commitment_id":"obl-1","amount":"200","in_balance":"no","balance_number":1}
[refused] Not done. separate: The same was saved a moment ago, see below, and nothing was saved again. If the user means another one, send separate true. Listed: payment pay-1 of 200 (2026-12-23 or 2026-12-24). Saved now: balance 1000 USD, date 2026-12-22, balance_number 1.

> record_payment {"commitment_id":"obl-1","amount":"500","in_balance":"unknown","balance_number":1}
Recorded: payment of 500 USD. The commitment is settled. Available = balance 1000 USD (from 2026-12-22) - committed 80 USD (2 commitments) - paid but not in the balance 700 USD - reserve 100 USD = 120 USD. It is up to 620 USD if the balance already contains the payments in doubt.

> record_payment {"commitment_id":"obl-1","amount":"10","in_balance":"no","balance_number":1}
Recorded: payment of 10 USD. The commitment was already settled, so it did not change. Ask the user whether it was paid twice. If this entry was a mistake, use undo_payment. Available = balance 1000 USD (from 2026-12-22) - committed 80 USD (2 commitments) - paid but not in the balance 710 USD - reserve 100 USD = 110 USD. It is up to 610 USD if the balance already contains the payments in doubt.

> check_with_records {"unit":"USD","amount":"300"}
Unclear: 300 USD fits only if the balance already contains the payments in doubt. Ask the user for a new balance. Available = balance 1000 USD (from 2026-12-22) - committed 80 USD (2 commitments) - paid but not in the balance 710 USD - reserve 100 USD = 110 USD. It is up to 610 USD if the balance already contains the payments in doubt. <notice>

> check_with_records {"commitment_id":"obl-4","amount":"300"}
Unclear: 300 USD fits only if the balance already contains the payments in doubt. Ask the user for a new balance. Available = balance 1000 USD (from 2026-12-22) - committed 80 USD (2 commitments) - paid but not in the balance 710 USD - reserve 100 USD = 110 USD. It is up to 610 USD if the balance already contains the payments in doubt. <notice>

> check_with_records {"unit":"GBP","amount":"3"}
Unknown whether 3 GBP fits: no balance and no reserve saved in GBP. Ask the user for both. <notice>

> list_checks {"limit":2}
2 earlier checks, not updated since: 2026-12-23T12:00:00Z 3 GBP unknown; 2026-12-23T12:00:00Z 300 USD unclear.

> get_overview {}
Available = balance 1000 USD (from 2026-12-22) - committed 80 USD (2 commitments) - paid but not in the balance 710 USD - reserve 100 USD = 110 USD. It is up to 610 USD if the balance already contains the payments in doubt. Due in USD, without overlap: overdue 0; due in days 0 to 7 30; due in days 8 to 30 0; due after day 30 0; without due date 50. <notice>

> set_commitment_status {"commitment_id":"obl-1","revision":3,"status":"open"}
[refused] Not done. status: This commitment was settled by a payment. To open it again, find that payment with list_payments and this commitment_id, then use undo_payment. Listed: commitment obl-1 of 0, settled, revision 3. Saved now: balance 1000 USD, date 2026-12-22, balance_number 1.

> undo_payment {}
[refused] Not done. payment_id: This is missing. Find the payment with list_payments, and ask the user which one is meant.

> undo_payment {"payment_id":"pay-3"}
Undone: payment of 10 USD. The commitment of 0 USD is settled. Available = balance 1000 USD (from 2026-12-22) - committed 80 USD (2 commitments) - paid but not in the balance 700 USD - reserve 100 USD = 120 USD. It is up to 620 USD if the balance already contains the payments in doubt.

> undo_payment {"payment_id":"pay-3"}
Already undone: payment of 10 USD. The commitment of 0 USD is settled. Available = balance 1000 USD (from 2026-12-22) - committed 80 USD (2 commitments) - paid but not in the balance 700 USD - reserve 100 USD = 120 USD. It is up to 620 USD if the balance already contains the payments in doubt.

> record_payment {"commitment_id":"obl-1","amount":"10","in_balance":"no","balance_number":1,"date":"2026-12-29"}
[refused] Not done. date: This date has not come yet. Send today or an earlier day. A payment still to be made is a commitment.

> list_payments {}
2 recorded payments: 500 USD, date not stated, for commitment "Rent" (obl-1), in the balance: not known (pay-2); 200 USD, paid 2026-12-23 or 2026-12-24, for commitment "Rent" (obl-1), in the balance: no (pay-1).

> list_payments {"status":"undone"}
1 undone payment: 10 USD, date not stated, for commitment "Rent" (obl-1), undone (pay-3).

> list_payments {"status":"all","commitment_id":"obl-1"}
3 payments, recorded and undone: 10 USD, date not stated, for commitment "Rent" (obl-1), undone (pay-3); 500 USD, date not stated, for commitment "Rent" (obl-1), in the balance: not known (pay-2); 200 USD, paid 2026-12-23 or 2026-12-24, for commitment "Rent" (obl-1), in the balance: no (pay-1).

> record_payment {"commitment_id":"obl-1","amount":"200","date":"2026-12-23","in_balance":"no","balance_number":1}
[refused] Not done. separate: A payment with the same commitment and amount is already recorded, perhaps for the same day, see below. It may have been entered through another AI app or in an earlier session. Nothing was saved now. Ask the user whether this is a second payment. Only if it is, send separate true. Listed: payment pay-1 of 200 (2026-12-23 or 2026-12-24, recorded on 2026-12-23).

> set_balance {"unit":"USD","amount":"300","balance_number":1}
[refused] Not done. payments: Say for each payment listed below whether the new balance already contains it: "yes", "no" or "unknown". Ask the user. Listed: payment pay-1 of 200 (2026-12-23 or 2026-12-24); payment pay-2 of 500 (date not stated). Saved now: balance 1000 USD, date 2026-12-22, balance_number 1.

> set_balance {"unit":"USD","amount":"300","balance_number":1,"date":"2026-12-21","payments":[{"payment_id":"pay-2","in_balance":"yes"},{"payment_id":"pay-1","in_balance":"yes"}]}
[refused] Not done. date: The balance is from before a payment that it is said to contain. Check both dates with the user. If an earlier answer about a payment was wrong, send correction true and place every payment again. Listed: payment pay-1 of 200 (2026-12-23 or 2026-12-24). Saved now: balance 1000 USD, date 2026-12-22, balance_number 1.

> set_balance {"unit":"USD","amount":"300","balance_number":1,"date":"2026-12-23","payments":[{"payment_id":"pay-2","in_balance":"yes"},{"payment_id":"pay-1","in_balance":"yes"}]}
Saved: balance of 300 USD. Available = balance 300 USD (from 2026-12-23 or 2026-12-24) - committed 80 USD (2 commitments) - reserve 100 USD = 120 USD.

> set_balance {"unit":"USD","amount":"310","balance_number":2,"date":"2026-12-23"}
[refused] Not done. still_included: The payments listed below were part of the old balance or are said to be part of the new one, but the dates do not show it. Ask the user whether the new balance is from after them. Only if it is, send still_included true. Listed: payment pay-1 of 200 (2026-12-23 or 2026-12-24); payment pay-2 of 500 (date not stated). Saved now: balance 300 USD, date 2026-12-23 or 2026-12-24, balance_number 2.

> set_balance {"unit":"USD","amount":"310","balance_number":2,"payments":[{"payment_id":"pay-1","in_balance":"no"}]}
[refused] Not done. payments: These payments were already part of the balance. Only if the user says that this was wrong: send correction true and place every payment again. Listed: payment pay-1 of 200 (2026-12-23 or 2026-12-24). Saved now: balance 300 USD, date 2026-12-23 or 2026-12-24, balance_number 2.

> undo_payment {"payment_id":"pay-1"}
Undone: payment of 200 USD. The commitment of 200 USD is open. Available = balance 300 USD (from 2026-12-23 or 2026-12-24) - committed 280 USD (3 commitments) - reserve 100 USD = -80 USD. Commitments and reserve are higher than the balance. The saved balance still counts a payment that was undone. Ask the user for a new balance. Until then, the available amount shown may be too low.

> record_payment {"commitment_id":"obl-1","amount":"200","date":"2026-12-23","request_key":"first-pay","in_balance":"no","balance_number":1}
Already recorded on 2026-12-23 at 12:00 UTC, not recorded again: payment of 200 USD, undone since. 200 USD of the commitment is still open. Available = balance 300 USD (from 2026-12-23 or 2026-12-24) - committed 280 USD (3 commitments) - reserve 100 USD = -80 USD. Commitments and reserve are higher than the balance. The saved balance still counts a payment that was undone. Ask the user for a new balance. Until then, the available amount shown may be too low.

> set_reserve {"unit":"USD","remove":true}
Saved: the reserve in USD is not set. Available in USD is unknown: no reserve saved. Committed 280 USD (3 commitments). Balance 300 USD (from 2026-12-23 or 2026-12-24). The saved balance still counts a payment that was undone. Ask the user for a new balance.

> get_overview {}
Available in USD is unknown: no reserve saved. Committed 280 USD (3 commitments). Balance 300 USD (from 2026-12-23 or 2026-12-24). The saved balance still counts a payment that was undone. Ask the user for a new balance. Due in USD, without overlap: overdue 0; due in days 0 to 7 30; due in days 8 to 30 200; due after day 30 0; without due date 50. <notice>

## Files

> export_records {}
Written: <folder>/w/exports/tenorlock-records-2026-12-23-12-00-00.json with 4 commitments and 3 payments in USD. The file is not encrypted.

> import_records {"path":"<folder>/w/exports/tenorlock-records-2026-12-23-12-00-00.json"}
[refused] Not done. input: A records file can only be opened while nothing is saved here. Nothing was changed.

> import_records {"path":"<folder>/nothing.json"}
[refused] Not done. path: The file could not be read.

> import_records {"path":"<folder>"}
[refused] Not done. path: This is not an ordinary file. Ask the user for the path of the records file.

> import_records {"path":"<folder>/cut.json"}
[refused] Not done. path: The file was not opened, and nothing was saved. It is damaged, incomplete or not a records file. Ask the user for another copy.

> import_records {"path":"<folder>/newer.json"}
[refused] Not done. path: The file was not opened, and nothing was saved. It was made by a newer version of TENORLOCK. Tell the user that this package needs an update first. Reason: newer_version, at version.

> import_records {"path":"<folder>/holds.json"}
[refused] Not done. path: The file was not opened, and nothing was saved. It contains something that is not valid. Do not repair or change the file. Ask the user for another copy, or to save the file again with the program that made it. Reason: missing_field, at holds[0].id.

> import_records {"path":"<folder>/field.json"}
[refused] Not done. path: The file was not opened, and nothing was saved. It contains something that is not valid. Do not repair or change the file. Ask the user for another copy, or to save the file again with the program that made it. Reason: unknown_field, at more.

> import_records {"path":"<folder>/w/exports/tenorlock-records-2026-12-23-12-00-00.json"}
Opened: 3 open, 0 settled and 1 cancelled commitments, 1 recorded payments. Available in USD is unknown: no reserve saved. Committed 280 USD (3 commitments). Balance 300 USD (from 2026-12-23 or 2026-12-24). The saved balance still counts a payment that was undone. Ask the user for a new balance.

> records_info {}
Saved in <folder>/w/workspace.db: 4 commitments, 3 payments and 9 checks in USD. The file is not encrypted, and TENORLOCK has no copy. To delete everything, stop the AI apps that use it. Then delete the files in <folder>/w whose names begin with workspace.db, and the files in its folder exports whose names begin with tenorlock-records-. Leave all other files there alone.

> import_records {"path":"<folder>/time.json"}
Opened: 3 open, 0 settled and 1 cancelled commitments, 1 recorded payments. Available in USD is unknown: no reserve saved. Committed 280 USD (3 commitments). Balance 300 USD (from 2026-12-23 or 2026-12-24). The saved balance still counts a payment that was undone. Ask the user for a new balance. Dates or times in the future: 8. They were kept as they are. Ask the user to check the clock of this computer.

> list_commitments {}
3 open commitments: 30 USD due 2026-12-28 (obl-4, revision 1); 200 USD due 2027-01-05T10:00:00Z "Rent" (obl-1, revision 4); 50 USD without a due date (obl-2, revision 3). 1 more is paid or cancelled: ask with status all.

> list_checks {}
No check was saved yet.

> export_records {}
Written: <folder>/w/exports/tenorlock-records-2026-12-23-12-00-00.json with 4 commitments and 3 payments in USD. The file is not encrypted. Dates or times in the future: 8. They were kept as they are. Ask the user to check the clock of this computer.

> export_records {}
[refused] Not done. input: The records could not be written as a file. No file was written. Reason: invalid_label, at commitments[0].label.

> set_reserve {"unit":"USD","amount":"1"}
Saved: reserve of 1 USD. Available in USD is unknown: no balance saved. Committed 0 USD (0 commitments).

> get_overview {}
Available in USD is unknown: no balance saved. Committed 0 USD (0 commitments). <notice>

> record_payment {"unit":"USD","amount":"1"}
Recorded: payment of 1 USD. Available in USD is unknown: no balance saved. Committed 0 USD (0 commitments). Recorded payments that no balance contains yet: 1 USD. When the user states a balance, ask which of them it already contains.

> list_payments {"skip":5}
1 recorded payment.

> add_commitment {"unit":"USD","amount":"1"}
Saved: commitment of 1 USD, without a due date, open. Available in USD is unknown: no balance saved. Committed 1 USD (1 commitment). Recorded payments that no balance contains yet: 1 USD. When the user states a balance, ask which of them it already contains.

> export_records {}
Written: <folder>/w/exports/tenorlock-records-2026-12-23-12-00-00.json with 1 commitment and 1 payment in USD. The file is not encrypted.

> record_payment {"unit":"USD","amount":"1","in_balance":"yes"}
[refused] Not done. in_balance: No balance is saved yet, so it cannot contain the payment. Leave in_balance out. No balance is saved.

> records_info {}
Saved in <folder>/w/workspace.db: 0 commitments, 0 payments and 0 checks. The file is not encrypted, and TENORLOCK has no copy. To delete everything, stop the AI apps that use it. Then delete the files in <folder>/w whose names begin with workspace.db, and the files in its folder exports whose names begin with tenorlock-records-. Leave all other files there alone.

> export_records {}
Written: <folder>/w/exports/tenorlock-records-2026-12-23-12-00-00.json with 0 commitments and 0 payments. The file is not encrypted.

> get_overview {}
Nothing is saved on this computer yet.

## Money held by another program, and an old balance

> record_payment {"commitment_id":"obl-4","amount":"30","in_balance":"no","balance_number":2}
Recorded: payment of 30 USD. The commitment is settled. Money is still on hold for this commitment, see list_holds. Available in USD is unknown: no reserve saved. Committed 250 USD (2 commitments). Balance 300 USD (from 2026-12-23 or 2026-12-24). Paid but not in the balance: 30 USD. On hold: 5 USD. The saved balance still counts a payment that was undone. Ask the user for a new balance.

> set_commitment_status {"commitment_id":"obl-4","revision":2,"status":"cancelled"}
[refused] Not done. status: The commitment is already in this state. Listed: commitment obl-4 of 0, settled, revision 2. Saved now: balance 300 USD, date 2026-12-23 or 2026-12-24, balance_number 2.

> export_records {}
Written: <folder>/w/exports/tenorlock-records-2026-12-23-12-00-00-2.json with 4 commitments and 4 payments in USD. The file is not encrypted. It contains 1 live hold. Version 0.2.0 of this package and other TENORLOCK programs that do not know these refuse to open it. If the file is opened elsewhere, these holds exist twice. Then only one of the two places may pay.

> get_overview {}
Available = balance 300 USD (from 2026-12-23 or 2026-12-24) - committed 250 USD (2 commitments) - paid but not in the balance 30 USD - reserve 1 USD = 19 USD. This balance is more than 7 days old: ask the user whether it is still right. The saved balance still counts a payment that was undone. Ask the user for a new balance. Until then, the available amount shown may be too low. Due in USD, without overlap: overdue 0; due in days 0 to 7 200; due in days 8 to 30 0; due after day 30 0; without due date 50. <notice>

> add_commitment {}
[refused] Not done. unit: This is missing. Ask the user for it; do not assume a value. amount: This is missing. Ask the user for it; do not assume a value.

> add_commitment {"unit":"U$","amount":"1,5","due":"2027-02-30","label":"","category":"gift","colour":"red"}
[refused] Not done. unit: Send a code of 1 to 10 letters or digits that starts with a letter, such as "USD". amount: Use digits and one dot only, without thousands separators. due: Send a real date as YYYY-MM-DD, or leave it out if it is unknown. category: Send one of the values listed for this field. input: This tool does not know this field. Nothing was saved.

## What if

> try_scenario {"unit":"USD","payment":"300"}
What-if, not the saved state. A payment of 300 USD would fit, and 700 USD would be left. Saved now: Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 3000 USD (2 commitments) - reserve 1000 USD = 1000 USD. This is a what-if on a copy, not the saved state: nothing was saved, paid or put on hold. It is arithmetic on figures that were given to this tool; TENORLOCK did not check them and does not receive them. Commitments that were not saved are not counted, and this is not advice.

> try_scenario {"unit":"USD","change":"balance_falls","percent":20,"payment":"600"}
What-if, not the saved state. If the balance fell by 20 percent, a payment of 600 USD would not fit: 600 USD would be missing. What-if: Available = balance 4000 USD (date not stated, saved 2026-12-23) - committed 3000 USD (2 commitments) - reserve 1000 USD = 0 USD. Saved now: Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 3000 USD (2 commitments) - reserve 1000 USD = 1000 USD. This is a what-if on a copy, not the saved state: nothing was saved, paid or put on hold. It is arithmetic on figures that were given to this tool; TENORLOCK did not check them and does not receive them. Commitments that were not saved are not counted, and this is not advice.

> try_scenario {"unit":"USD","change":"balance_falls","amount":"1500"}
What-if, not the saved state. If the balance fell by 1500 USD, not everything would be covered: 500 USD would be missing. What-if: Available = balance 3500 USD (date not stated, saved 2026-12-23) - committed 3000 USD (2 commitments) - reserve 1000 USD = -500 USD. Saved now: Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 3000 USD (2 commitments) - reserve 1000 USD = 1000 USD. This is a what-if on a copy, not the saved state: nothing was saved, paid or put on hold. It is arithmetic on figures that were given to this tool; TENORLOCK did not check them and does not receive them. Commitments that were not saved are not counted, and this is not advice.

> try_scenario {"unit":"USD","change":"balance_rises","amount":"250.5"}
What-if, not the saved state. If the balance rose by 250.5 USD, everything saved would be covered, and 1250.5 USD would be available. What-if: Available = balance 5250.5 USD (date not stated, saved 2026-12-23) - committed 3000 USD (2 commitments) - reserve 1000 USD = 1250.5 USD. Saved now: Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 3000 USD (2 commitments) - reserve 1000 USD = 1000 USD. This is a what-if on a copy, not the saved state: nothing was saved, paid or put on hold. It is arithmetic on figures that were given to this tool; TENORLOCK did not check them and does not receive them. Commitments that were not saved are not counted, and this is not advice.

> try_scenario {"unit":"USD","change":"set_reserve","amount":"0"}
What-if, not the saved state. If the reserve were 0 USD, everything saved would be covered, and 2000 USD would be available. What-if: Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 3000 USD (2 commitments) - reserve 0 USD = 2000 USD. Saved now: Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 3000 USD (2 commitments) - reserve 1000 USD = 1000 USD. This is a what-if on a copy, not the saved state: nothing was saved, paid or put on hold. It is arithmetic on figures that were given to this tool; TENORLOCK did not check them and does not receive them. Commitments that were not saved are not counted, and this is not advice.

> try_scenario {"unit":"USD","change":"add_commitment","amount":"700"}
What-if, not the saved state. If there were one more commitment of 700 USD, without a due date, everything saved would be covered, and 300 USD would be available. What-if: Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 3700 USD (3 commitments) - reserve 1000 USD = 300 USD. What-if, due in USD, without overlap: overdue 0; due in days 0 to 7 0; due in days 8 to 30 2500; due after day 30 0; without due date 1200. Saved now: Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 3000 USD (2 commitments) - reserve 1000 USD = 1000 USD. This is a what-if on a copy, not the saved state: nothing was saved, paid or put on hold. It is arithmetic on figures that were given to this tool; TENORLOCK did not check them and does not receive them. Commitments that were not saved are not counted, and this is not advice.

> try_scenario {"unit":"USD","change":"add_commitment","amount":"1200","due":"2026-12-30"}
What-if, not the saved state. If there were one more commitment of 1200 USD, due 2026-12-30, not everything would be covered: 200 USD would be missing. What-if: Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 4200 USD (3 commitments) - reserve 1000 USD = -200 USD. What-if, due in USD, without overlap: overdue 0; due in days 0 to 7 0; due in days 8 to 30 3700; due after day 30 0; without due date 500. Saved now: Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 3000 USD (2 commitments) - reserve 1000 USD = 1000 USD. This is a what-if on a copy, not the saved state: nothing was saved, paid or put on hold. It is arithmetic on figures that were given to this tool; TENORLOCK did not check them and does not receive them. Commitments that were not saved are not counted, and this is not advice.

> try_scenario {"commitment_id":"obl-6","change":"pay_commitment"}
What-if, not the saved state. If the commitment "Rent" of 2500 USD were paid, everything saved would be covered, and 1000 USD would be available. What-if: Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 500 USD (1 commitment) - paid but not in the balance 2500 USD - reserve 1000 USD = 1000 USD. What-if, due in USD, without overlap: overdue 0; due in days 0 to 7 0; due in days 8 to 30 0; due after day 30 0; without due date 500. Saved now: Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 3000 USD (2 commitments) - reserve 1000 USD = 1000 USD. This is a what-if on a copy, not the saved state: nothing was saved, paid or put on hold. It is arithmetic on figures that were given to this tool; TENORLOCK did not check them and does not receive them. Commitments that were not saved are not counted, and this is not advice.

> try_scenario {"commitment_id":"obl-6","change":"pay_commitment","amount":"500"}
What-if, not the saved state. If 500 USD of the commitment "Rent" of 2500 USD were paid, everything saved would be covered, and 1000 USD would be available. What-if: Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 2500 USD (2 commitments) - paid but not in the balance 500 USD - reserve 1000 USD = 1000 USD. What-if, due in USD, without overlap: overdue 0; due in days 0 to 7 0; due in days 8 to 30 2000; due after day 30 0; without due date 500. Saved now: Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 3000 USD (2 commitments) - reserve 1000 USD = 1000 USD. This is a what-if on a copy, not the saved state: nothing was saved, paid or put on hold. It is arithmetic on figures that were given to this tool; TENORLOCK did not check them and does not receive them. Commitments that were not saved are not counted, and this is not advice.

> try_scenario {"commitment_id":"obl-7","change":"cancel_commitment","payment":"1500"}
What-if, not the saved state. If the commitment of 500 USD were cancelled, a payment of 1500 USD would fit, and 0 USD would be left. What-if: Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 2500 USD (1 commitment) - reserve 1000 USD = 1500 USD. What-if, due in USD, without overlap: overdue 0; due in days 0 to 7 0; due in days 8 to 30 2500; due after day 30 0; without due date 0. Saved now: Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 3000 USD (2 commitments) - reserve 1000 USD = 1000 USD. This is a what-if on a copy, not the saved state: nothing was saved, paid or put on hold. It is arithmetic on figures that were given to this tool; TENORLOCK did not check them and does not receive them. Commitments that were not saved are not counted, and this is not advice.

> try_scenario {"commitment_id":"obl-6","change":"move_due_date","due":"2027-03-01"}
What-if, not the saved state. If the commitment "Rent" of 2500 USD were due 2027-03-01, everything saved would be covered, and 1000 USD would be available. What-if: Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 3000 USD (2 commitments) - reserve 1000 USD = 1000 USD. What-if, due in USD, without overlap: overdue 0; due in days 0 to 7 0; due in days 8 to 30 0; due after day 30 2500; without due date 500. Saved now: Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 3000 USD (2 commitments) - reserve 1000 USD = 1000 USD. This is a what-if on a copy, not the saved state: nothing was saved, paid or put on hold. It is arithmetic on figures that were given to this tool; TENORLOCK did not check them and does not receive them. Commitments that were not saved are not counted, and this is not advice.

> try_scenario {}
[refused] Not done. change: Send one change, one payment, or both.

> try_scenario {"unit":"USD","change":"balance_falls"}
[refused] Not done. amount: Send either amount or percent.

> try_scenario {"unit":"USD","change":"balance_falls","percent":120}
[refused] Not done. percent: Send a whole number from 1 to 100.

> try_scenario {"unit":"USD","change":"balance_falls","amount":"9000"}
[refused] Not done. amount: The saved balance is smaller than this. Saved now: balance 5000 USD, date not stated, balance_number 1.

> try_scenario {"commitment_id":"obl-6","change":"pay_commitment","amount":"2501"}
[refused] Not done. amount: This is more than the open amount of the commitment. Listed: commitment obl-6 of 2500, open, revision 1. Saved now: balance 5000 USD, date not stated, balance_number 1.

> try_scenario {"commitment_id":"obl-6","change":"cancel_commitment","due":"2027-01-01"}
[refused] Not done. due: This field does not belong to this change. Leave it out.

> try_scenario {"commitment_id":"obl-6","payment":"2500"}
[refused] Not done. commitment_id: This field belongs to a change. Leave it out, or name the change. Whether paying a saved commitment fits is answered by check_with_records with commitment_id.

> try_scenario {"unit":"USD","payment":"5","due":"2027-01-05"}
[refused] Not done. due: This field belongs to a change. Leave it out, or name the change.

> try_scenario {"unit":"USD","change":"pay_commitment"}
[refused] Not done. commitment_id: This is missing. Find the commitment with list_commitments, and ask the user which one is meant.

> try_scenario {"unit":"EUR","payment":"1"}
What-if, not the saved state. The result is unknown: no balance and no reserve saved in EUR. Ask the user for both. This is a what-if on a copy, not the saved state: nothing was saved, paid or put on hold. It is arithmetic on figures that were given to this tool; TENORLOCK did not check them and does not receive them. Commitments that were not saved are not counted, and this is not advice.

> try_scenario {"unit":"USD","payment":"950"}
What-if, not the saved state. It is not clear whether a payment of 950 USD would fit. It depends on whether the balance already contains the payments in doubt. Saved now: Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 3000 USD (2 commitments) - paid but not in the balance 100 USD - reserve 1000 USD = 900 USD. It is up to 1000 USD if the balance already contains the payments in doubt. This is a what-if on a copy, not the saved state: nothing was saved, paid or put on hold. It is arithmetic on figures that were given to this tool; TENORLOCK did not check them and does not receive them. Commitments that were not saved are not counted, and this is not advice.

> try_scenario {"unit":"USD","change":"balance_falls","amount":"950"}
What-if, not the saved state. If the balance fell by 950 USD, it is not clear whether everything saved would be covered. It depends on whether the balance already contains the payments in doubt. What-if: Available = balance 4050 USD (date not stated, saved 2026-12-23) - committed 3000 USD (2 commitments) - paid but not in the balance 100 USD - reserve 1000 USD = -50 USD. It would be up to 50 USD if the balance already contains the payments in doubt. Saved now: Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 3000 USD (2 commitments) - paid but not in the balance 100 USD - reserve 1000 USD = 900 USD. It is up to 1000 USD if the balance already contains the payments in doubt. This is a what-if on a copy, not the saved state: nothing was saved, paid or put on hold. It is arithmetic on figures that were given to this tool; TENORLOCK did not check them and does not receive them. Commitments that were not saved are not counted, and this is not advice.

> try_scenario {"commitment_id":"obl-6","change":"pay_commitment"}
[refused] Not done. commitment_id: Money is on hold for this commitment, and this payment would need a part of it. If it is the payment the hold was made for, the available amount stays as it is. Listed: commitment obl-6 of 2500, open, revision 1; hold hld-1 of 2500 USD, active, ends in 60 minutes, made in this session. Saved now: balance 5000 USD, date not stated, balance_number 1.

> try_scenario {"commitment_id":"obl-6","change":"cancel_commitment"}
[refused] Not done. commitment_id: Money is on hold for this commitment, so it could not be cancelled now. Nothing was changed, and a what-if is no reason to release a hold. Listed: commitment obl-6 of 2500, open, revision 1; hold hld-1 of 2500 USD, active, ends in 60 minutes, made in this session. Saved now: balance 5000 USD, date not stated, balance_number 1.

> try_scenario {"commitment_id":"obl-6","change":"move_due_date","due":"2027-03-01"}
What-if, not the saved state. If the commitment "Rent" of 2500 USD were due 2027-03-01, everything saved would be covered, and 900 USD would be available. What-if: Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 3000 USD (2 commitments) - paid but not in the balance 100 USD - reserve 1000 USD = 900 USD. It would be up to 1000 USD if the balance already contains the payments in doubt. What-if, due in USD, without overlap: overdue 0; due in days 0 to 7 0; due in days 8 to 30 0; due after day 30 2500; without due date 500. Money is on hold for this commitment: hold hld-1 of 2500 USD, active, ends in 60 minutes, made in this session. Saved now: Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 3000 USD (2 commitments) - paid but not in the balance 100 USD - reserve 1000 USD = 900 USD. It is up to 1000 USD if the balance already contains the payments in doubt. This is a what-if on a copy, not the saved state: nothing was saved, paid or put on hold. It is arithmetic on figures that were given to this tool; TENORLOCK did not check them and does not receive them. Commitments that were not saved are not counted, and this is not advice. Budgets are not part of a what-if.

> try_scenario {"commitment_id":"obl-6","change":"pay_commitment"}
[refused] Not done. commitment_id: Money is on hold for this commitment, and this payment would need a part of it. If it is the payment the hold was made for, the available amount stays as it is. A payment for it was already started and may have been made. Ask the user. Listed: commitment obl-6 of 2500, open, revision 1; hold hld-1 of 2500 USD, paying (its payment was started), made in this session. Saved now: balance 5000 USD, date not stated, balance_number 1.

> try_scenario {"unit":"USD","payment":"1"}
What-if, not the saved state. A payment of 1 USD would fit, and 899 USD would be left. Saved now: Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 3000 USD (2 commitments) - paid but not in the balance 100 USD - reserve 1000 USD = 900 USD. It is up to 1000 USD if the balance already contains the payments in doubt. This is a what-if on a copy, not the saved state: nothing was saved, paid or put on hold. It is arithmetic on figures that were given to this tool; TENORLOCK did not check them and does not receive them. Commitments that were not saved are not counted, and this is not advice. Budgets are not part of a what-if.

## Budgets

> list_budgets {}
Nothing is saved on this computer yet. Commitments, a balance and a reserve can be saved with add_commitment, set_balance and set_reserve.

> list_holds {}
Nothing is saved on this computer yet. Commitments, a balance and a reserve can be saved with add_commitment, set_balance and set_reserve.

> hold_funds {"unit":"USD","amount":"5"}
Not held. Unknown whether 5 USD fits: no balance and no reserve saved in USD. Ask the user for both. <notice>

> set_budget {"unit":"USD","amount":"300"}
[refused] Not done. period: This is missing. Ask the user for it; do not assume a value.

> set_budget {"unit":"USD","amount":"300","period":"month","label":"Travel"}
Saved: budget "Travel" (bud-1) of 300 USD for each month, open. Available in USD is unknown: no balance and no reserve saved. Committed 0 USD (0 commitments). Budget "Travel" for 2026-12: 0 of 300 USD used, 300 left.

> set_budget {"unit":"USD","amount":"300","period":"month","label":"Travel"}
[refused] Not done. separate: An open budget with this currency, period and label is already saved, see below. It may have been saved through another AI app. Nothing was saved now. Use its budget_id. Only if the user wants a second one, send separate true. Listed: budget bud-1 "Travel" of 300 USD, open, revision 1. No balance is saved.

> list_budgets {}
1 open budget: Budget "Travel" for 2026-12: 0 of 300 USD used, 300 left (bud-1, monthly, revision 1).

> hold_funds {"budget_id":"bud-1","amount":"50"}
Not held. Unknown whether 50 USD fits: no balance and no reserve saved. Ask the user. In the budget "Travel" for 2026-12, 250 USD would be left. Available in USD is unknown: no balance and no reserve saved. Committed 0 USD (0 commitments). Budget "Travel" for 2026-12: 0 of 300 USD used, 300 left. <notice>

> hold_funds {"budget_id":"bud-1","amount":"50","budget_only":true,"minutes":1}
Held: hold hld-2 of 50 USD, active, ends in 1 minute. The payment of 50 USD fits the budget "Travel" for 2026-12: 250 USD would be left. No balance is saved, so this is compared with the budget alone. Available in USD is unknown: no balance and no reserve saved. Committed 0 USD (0 commitments). On hold: 50 USD. Budget "Travel" for 2026-12: 50 of 300 USD used, 250 left. <hold notice>

> check_with_records {"budget_id":"bud-1","amount":"350"}
The payment of 350 USD does not fit the budget "Travel" for 2026-12: short by 100 USD. Whether the balance is enough is unknown: no balance and no reserve saved. Available in USD is unknown: no balance and no reserve saved. Committed 0 USD (0 commitments). On hold: 50 USD. Budget "Travel" for 2026-12: 50 of 300 USD used, 250 left. <notice>

> check_with_records {"unit":"EUR","budget_id":"bud-1","amount":"350"}
[refused] Not done. budget_id: The commitment, hold or budget named here is in another currency. Listed: budget bud-1 "Travel" of 300 USD, open, revision 1. No balance is saved.

> check_with_records {"unit":"USD","amount":"1","budget_only":true}
[refused] Not done. budget_id: To compare with a budget alone, send budget_id for new spending, without commitment_id. No balance is saved.

> set_reserve {"unit":"USD","amount":"100"}
Saved: reserve of 100 USD. Available in USD is unknown: no balance saved. Committed 0 USD (0 commitments). On hold: 50 USD.

> set_balance {"unit":"USD","amount":"1000"}
Saved: balance of 1000 USD. Available = balance 1000 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - held 50 USD - reserve 100 USD = 850 USD.

> hold_funds {"budget_id":"bud-1","amount":"50","budget_only":true}
[refused] Not done. separate: The same was saved a moment ago, see below, and nothing was saved again. If the user means another one, send separate true. Listed: hold hld-2 of 50 USD, active, ends in 1 minute, made by "Planner" in this session. Saved now: balance 1000 USD, date not stated, balance_number 1.

> set_budget {"budget_id":"bud-1","revision":1,"amount":"250"}
Saved: budget "Travel" of 250 USD for each month, open, revision 2. Available = balance 1000 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - held 50 USD - reserve 100 USD = 850 USD. Budget "Travel" for 2026-12: 50 of 250 USD used, 200 left.

> set_budget {"budget_id":"bud-1","revision":1,"amount":"1"}
[refused] Not done. revision: This budget was changed in the meantime. Nothing was changed now. Look at it below, then send its revision. Listed: budget bud-1 "Travel" of 250 USD, open, revision 2. Saved now: balance 1000 USD, date not stated, balance_number 1.

> set_budget {"budget_id":"bud-1","revision":2,"period":"once"}
[refused] Not done. period: The currency and the period of a budget never change. Close this budget and save a new one instead. Nothing was changed.

> set_budget {"budget_id":"bud-1","revision":2}
[refused] Not done. input: Send at least one thing to change.

> set_budget {"budget_id":"bud-1","revision":2,"label":"Trips","remove_label":true}
[refused] Not done. remove_label: The same thing is both changed and removed.

## Several agents and one hold

> hold_funds {"budget_id":"bud-1","amount":"200","label":"Train","minutes":30,"request_key":"train-key"}
Held: hold hld-3 of 200 USD "Train", active, ends in 30 minutes. The payment of 200 USD fits: 700 USD would be left above the reserve. In the budget "Travel" for 2026-12, 50 USD would be left. Available = balance 1000 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - held 200 USD - reserve 100 USD = 700 USD. Budget "Travel" for 2026-12: 200 of 250 USD used, 50 left. <hold notice>

> hold_funds {"budget_id":"bud-1","amount":"200","label":"Train","minutes":30,"request_key":"train-key"}
Already answered, nothing new was held: hold hld-3 of 200 USD "Train", active, ends in 30 minutes. Available = balance 1000 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - held 200 USD - reserve 100 USD = 700 USD. Budget "Travel" for 2026-12: 200 of 250 USD used, 50 left. <hold notice>

> hold_funds {"budget_id":"bud-1","amount":"200","label":"Train","minutes":30}
[refused] Not done. separate: The same was saved a moment ago, see below, and nothing was saved again. If the user means another one, send separate true. Listed: hold hld-3 of 200 USD "Train", active, ends in 30 minutes, made by "Planner" in this session. Saved now: balance 1000 USD, date not stated, balance_number 1.

> hold_funds {"budget_id":"bud-1","amount":"200","label":"Train","minutes":30,"request_key":"train-key"}
[refused] Not done. request_key: This request_key was already used by another agent or in an earlier session, for the hold below. Nothing new was held, and that hold may belong to someone else. If it is not yours, send a new random request_key. Listed: hold hld-3 of 200 USD "Train", active, ends in 30 minutes, made by "Planner". Saved now: balance 1000 USD, date not stated, balance_number 1.

> check_with_records {"budget_id":"bud-1","amount":"20"}
The payment of 20 USD fits: 680 USD would be left above the reserve. In the budget "Travel" for 2026-12, 30 USD would be left. Available = balance 1000 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - held 200 USD - reserve 100 USD = 700 USD. Budget "Travel" for 2026-12: 200 of 250 USD used, 50 left. <notice>

> hold_funds {"budget_id":"bud-1","amount":"60"}
Not held. The payment of 60 USD does not fit the budget "Travel" for 2026-12: short by 10 USD. Available = balance 1000 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - held 200 USD - reserve 100 USD = 700 USD. Budget "Travel" for 2026-12: 200 of 250 USD used, 50 left. <notice>

> hold_funds {"budget_id":"bud-1","amount":"900"}
Not held. The payment of 900 USD does not fit: short by 200 USD. It also exceeds the budget "Travel" for 2026-12 by 850 USD. Available = balance 1000 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - held 200 USD - reserve 100 USD = 700 USD. Budget "Travel" for 2026-12: 200 of 250 USD used, 50 left. <notice>

> list_holds {}
1 live hold: hold hld-3 of 200 USD "Train", active, ends in 30 minutes, made by "Planner". <hold notice>

> release_hold {"hold_id":"hld-3"}
[refused] Not done. hold_id: This hold was made by another agent or in an earlier session, which may still need it. Nothing was changed. Only if the user agrees that it is no longer needed, send other_agent true. Listed: hold hld-3 of 200 USD "Train", active, ends in 30 minutes, made by "Planner". Saved now: balance 1000 USD, date not stated, balance_number 1.

> extend_hold {"hold_id":"hld-3","minutes":10}
Not changed, it already lasts longer: hold hld-3 of 200 USD "Train", active, ends in 30 minutes. Available = balance 1000 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - held 200 USD - reserve 100 USD = 700 USD. Budget "Travel" for 2026-12: 200 of 250 USD used, 50 left. <hold notice>

> extend_hold {"hold_id":"hld-3","minutes":60}
Extended: hold hld-3 of 200 USD "Train", active, ends in 60 minutes. Available = balance 1000 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - held 200 USD - reserve 100 USD = 700 USD. Budget "Travel" for 2026-12: 200 of 250 USD used, 50 left. <hold notice>

> extend_hold {"hold_id":"hld-3","minutes":1441}
[refused] Not done. minutes: Send a whole number of minutes from 1 to 1440. A hold lasts at most 24 hours.

> start_payment {"hold_id":"hld-3"}
[refused] Not done. request_key: This is missing. Make up a new random text for this one payment, and send the same text again only to repeat this call.

> start_payment {"hold_id":"hld-3","request_key":"booker-pays"}
Started: hold hld-3 of 200 USD "Train", paying. It stays on hold until the payment is recorded or the hold is released. This hold was made by another agent or in an earlier session. If the user has agreed to this payment, it can be made now, once, outside of TENORLOCK. Then use record_payment with this hold_id, or release_hold if nothing was paid. Available = balance 1000 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - held 200 USD - reserve 100 USD = 700 USD. Budget "Travel" for 2026-12: 200 of 250 USD used, 50 left. <hold notice>

> start_payment {"hold_id":"hld-3","request_key":"booker-pays"}
Already started by this same call: hold hld-3 of 200 USD "Train", paying. This hold was made by another agent or in an earlier session. The payment may have been made already. Pay only if the user has agreed to this payment and it has not been made yet, and only once. Then use record_payment with this hold_id, or release_hold if nothing was paid. Available = balance 1000 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - held 200 USD - reserve 100 USD = 700 USD. Budget "Travel" for 2026-12: 200 of 250 USD used, 50 left. <hold notice>

> start_payment {"hold_id":"hld-3","request_key":"booker-pays"}
[refused] Not done. hold_id: The payment for this hold was already started by another call, another agent or an earlier session. Do not pay. Nothing was changed. Ask the user whether that payment was made: then record it with record_payment and this hold_id, or release the hold if it was not. Listed: hold hld-3 of 200 USD "Train", paying (its payment was started), made by "Planner" in this session. Saved now: balance 1000 USD, date not stated, balance_number 1.

> release_hold {"hold_id":"hld-3"}
[refused] Not done. hold_id: This hold was made by another agent or in an earlier session, which may still need it. Nothing was changed. Only if the user agrees that it is no longer needed, send other_agent true. Listed: hold hld-3 of 200 USD "Train", paying (its payment was started), made by "Planner". Saved now: balance 1000 USD, date not stated, balance_number 1.

> extend_hold {"hold_id":"hld-3","minutes":5}
[refused] Not done. hold_id: The payment for this hold was already started, so it does not end by itself. Record the payment, or release the hold if nothing was paid. Listed: hold hld-3 of 200 USD "Train", paying (its payment was started), made by "Planner". Saved now: balance 1000 USD, date not stated, balance_number 1.

> commit_hold {"hold_id":"hld-3"}
[refused] Not done. hold_id: The payment for this hold was already started, so it does not end by itself. Record the payment, or release the hold if nothing was paid. Listed: hold hld-3 of 200 USD "Train", paying (its payment was started), made by "Planner". Saved now: balance 1000 USD, date not stated, balance_number 1.

> get_overview {}
Available = balance 1000 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - held 200 USD - reserve 100 USD = 700 USD. Budget "Travel" for 2026-12: 200 of 250 USD used, 50 left. <notice>

> set_balance {"unit":"USD","amount":"800","balance_number":1}
Saved: balance of 800 USD. Available = balance 800 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - held 200 USD - reserve 100 USD = 500 USD. It is up to 700 USD if the balance already contains the payments in doubt. Started before this balance was saved, so perhaps already in it: 200 USD (hold hld-3). Ask the user whether it was paid, then use record_payment with the hold_id, or release_hold.

> check_with_records {"unit":"USD","amount":"700"}
Unclear: 700 USD fits only if the balance already contains the payments in doubt. Ask the user whether they were made. Available = balance 800 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - held 200 USD - reserve 100 USD = 500 USD. It is up to 700 USD if the balance already contains the payments in doubt. Started before this balance was saved, so perhaps already in it: 200 USD (hold hld-3). Ask the user whether it was paid, then use record_payment with the hold_id, or release_hold. <notice>

> record_payment {"unit":"USD","amount":"200","in_balance":"yes","balance_number":2}
Recorded: payment of 200 USD. A hold of the same amount is still there: hld-3. If this payment was made with it, undo this payment and record it again with that hold_id. Otherwise the money is subtracted twice. Available = balance 800 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - held 200 USD - reserve 100 USD = 500 USD. It is up to 700 USD if the balance already contains the payments in doubt. Started before this balance was saved, so perhaps already in it: 200 USD (hold hld-3). Ask the user whether it was paid, then use record_payment with the hold_id, or release_hold.

> record_payment {"hold_id":"hld-3","in_balance":"yes","balance_number":2,"amount":"200"}
Recorded: payment of 200 USD. The hold is closed. Available = balance 800 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - reserve 100 USD = 700 USD. The saved balance still counts a payment that was undone. Ask the user for a new balance. Until then, the available amount shown may be too low. Budget "Travel" for 2026-12: 200 of 250 USD used, 50 left.

> record_payment {"hold_id":"hld-3","in_balance":"yes","balance_number":2,"amount":"200"}
Already recorded on 2026-12-23 at 12:01 UTC by "Planner", not recorded again: payment of 200 USD. The hold is closed. Available = balance 800 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - reserve 100 USD = 700 USD. The saved balance still counts a payment that was undone. Ask the user for a new balance. Until then, the available amount shown may be too low. Budget "Travel" for 2026-12: 200 of 250 USD used, 50 left.

> record_payment {"hold_id":"hld-3","in_balance":"yes","balance_number":2,"amount":"150"}
[refused] Not done. separate: A payment of another amount is already recorded for this hold, see below. Nothing was saved now. If that entry is wrong, take it back with undo_payment and record the right one. Only if the user made a further payment, send separate true. Listed: payment pay-7 of 200 (date not stated). Saved now: balance 800 USD, date not stated, balance_number 2.

> record_payment {"hold_id":"hld-3","in_balance":"yes","balance_number":2,"amount":"5","separate":true}
Recorded: payment of 5 USD. The hold is closed. It is a further payment for the same hold. Available = balance 800 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - reserve 100 USD = 700 USD. The saved balance still counts a payment that was undone. Ask the user for a new balance. Until then, the available amount shown may be too low. Budget "Travel" for 2026-12: 205 of 250 USD used, 45 left.

> start_payment {"hold_id":"hld-3","request_key":"once-again"}
[refused] Not done. hold_id: This hold was closed when its payment was recorded. Do not pay with it again. Nothing was changed. If that payment was undone because it was never made, use hold_funds again first. Listed: hold hld-3 of 200 USD "Train", paid, made by "Planner" in this session. Saved now: balance 800 USD, date not stated, balance_number 2.

> undo_payment {"payment_id":"pay-7"}
Undone: payment of 200 USD. Its hold stays closed, so this money is not on hold any more. Available = balance 800 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - reserve 100 USD = 700 USD. The saved balance still counts a payment that was undone. Ask the user for a new balance. Until then, the available amount shown may be too low. Budget "Travel" for 2026-12: 5 of 250 USD used, 245 left.

> set_balance {"unit":"USD","amount":"1000","balance_number":2,"payments":[]}
[refused] Not done. still_included: The payments listed below were part of the old balance or are said to be part of the new one, but the dates do not show it. Ask the user whether the new balance is from after them. Only if it is, send still_included true. Listed: payment pay-8 of 5 (date not stated). Saved now: balance 800 USD, date not stated, balance_number 2.

## Holds that end

> hold_funds {"unit":"USD","amount":"40","minutes":1,"label":"Gift","request_key":"gift-key-1"}
Held: hold hld-4 of 40 USD "Gift", active, ends in 1 minute. The payment of 40 USD fits: 660 USD would be left above the reserve. Available = balance 800 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - held 40 USD - reserve 100 USD = 660 USD. The saved balance still counts a payment that was undone. Ask the user for a new balance. Until then, the available amount shown may be too low. <hold notice>

> hold_funds {"unit":"USD","amount":"40","minutes":1,"label":"Gift","request_key":"gift-key-1"}
Already answered, nothing new was held: hold hld-4 of 40 USD "Gift", expired. No money is on hold for it now. To hold money again, send a new request_key. Available = balance 800 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - reserve 100 USD = 700 USD. The saved balance still counts a payment that was undone. Ask the user for a new balance. Until then, the available amount shown may be too low. <hold notice>

> start_payment {"hold_id":"hld-4","request_key":"too-late-now"}
[refused] Not done. hold_id: This hold has ended, and its money is no longer held. Nothing was changed. If the payment was already made, record it with record_payment and this hold_id. If not, use hold_funds again before paying. Listed: hold hld-4 of 40 USD "Gift", expired, made by "Planner" in this session. Saved now: balance 800 USD, date not stated, balance_number 2.

> extend_hold {"hold_id":"hld-4","minutes":5}
[refused] Not done. hold_id: This hold has ended, and its money is no longer held. Nothing was changed. If the payment was already made, record it with record_payment and this hold_id. If not, use hold_funds again before paying. Listed: hold hld-4 of 40 USD "Gift", expired, made by "Planner" in this session. Saved now: balance 800 USD, date not stated, balance_number 2.

> release_hold {"hold_id":"hld-4","remove_label":true}
It had already ended: hold hld-4 of 40 USD, expired. The label is gone from the file and its backups, but not from records files made earlier. Available = balance 800 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - reserve 100 USD = 700 USD. The saved balance still counts a payment that was undone. Ask the user for a new balance. Until then, the available amount shown may be too low.

> record_payment {"hold_id":"hld-4","amount":"40","in_balance":"no","balance_number":2}
Recorded: payment of 40 USD. The hold is closed. The hold had already ended before this was recorded, so others may have planned with the same money. Available = balance 800 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - paid but not in the balance 40 USD - reserve 100 USD = 660 USD. The saved balance still counts a payment that was undone. Ask the user for a new balance. Until then, the available amount shown may be too low.

> hold_funds {"unit":"USD","amount":"30"}
Held: hold hld-5 of 30 USD, active, ends in 60 minutes. The payment of 30 USD fits: 630 USD would be left above the reserve. Available = balance 800 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - held 30 USD - paid but not in the balance 40 USD - reserve 100 USD = 630 USD. The saved balance still counts a payment that was undone. Ask the user for a new balance. Until then, the available amount shown may be too low. <hold notice>

> release_hold {"hold_id":"hld-5"}
Released: hold hld-5 of 30 USD, released. Available = balance 800 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - paid but not in the balance 40 USD - reserve 100 USD = 660 USD. The saved balance still counts a payment that was undone. Ask the user for a new balance. Until then, the available amount shown may be too low.

> release_hold {"hold_id":"hld-5"}
It had already ended: hold hld-5 of 30 USD, released. Available = balance 800 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - paid but not in the balance 40 USD - reserve 100 USD = 660 USD. The saved balance still counts a payment that was undone. Ask the user for a new balance. Until then, the available amount shown may be too low.

> start_payment {"hold_id":"hld-5","request_key":"released-one"}
[refused] Not done. hold_id: This hold was released, and its money is no longer held. Nothing was changed. If the payment is still to be made, use hold_funds again first. Listed: hold hld-5 of 30 USD, released, made by "Planner" in this session. Saved now: balance 800 USD, date not stated, balance_number 2.

> hold_funds {"budget_id":"bud-1","amount":"45","label":"Course"}
Held: hold hld-6 of 45 USD "Course", active, ends in 60 minutes. The payment of 45 USD fits: 615 USD would be left above the reserve. In the budget "Travel" for 2026-12, 200 USD would be left. Available = balance 800 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - held 45 USD - paid but not in the balance 40 USD - reserve 100 USD = 615 USD. The saved balance still counts a payment that was undone. Ask the user for a new balance. Until then, the available amount shown may be too low. Budget "Travel" for 2026-12: 50 of 250 USD used, 200 left. <hold notice>

> commit_hold {"hold_id":"hld-6","due":"2027-02-10"}
Saved: commitment obl-8 of 45 USD, due 2027-02-10, open. The hold is closed. Available = balance 800 USD (date not stated, saved 2026-12-23) - committed 45 USD (1 commitment) - paid but not in the balance 40 USD - reserve 100 USD = 615 USD. The saved balance still counts a payment that was undone. Ask the user for a new balance. Until then, the available amount shown may be too low. Budget "Travel" for 2027-02: 45 of 250 USD used, 205 left.

> commit_hold {"hold_id":"hld-6","due":"2027-02-10"}
Already turned into a commitment, not saved again: commitment obl-8 of 45 USD, due 2027-02-10, open. The hold is closed. Available = balance 800 USD (date not stated, saved 2026-12-23) - committed 45 USD (1 commitment) - paid but not in the balance 40 USD - reserve 100 USD = 615 USD. The saved balance still counts a payment that was undone. Ask the user for a new balance. Until then, the available amount shown may be too low. Budget "Travel" for 2027-02: 45 of 250 USD used, 205 left.

> start_payment {"hold_id":"hld-6","request_key":"committed-one"}
[refused] Not done. hold_id: This hold was turned into a commitment, see below. Nothing was changed. Use the commitment_id shown there instead: with hold_funds before it is paid, or with record_payment if it was paid. If it will not be paid, cancel it with set_commitment_status. Listed: commitment obl-8 of 45, open, revision 1; hold hld-6 of 45 USD, committed, made by "Planner" in this session. Saved now: balance 800 USD, date not stated, balance_number 2.

> hold_funds {"commitment_id":"obl-8","amount":"45"}
Held: hold hld-7 of 45 USD, active, ends in 60 minutes. It is a part of that commitment, not on top of it. Paying 45 USD for this commitment fits: 615 USD would be left above the reserve, before the other open commitments. Available = balance 800 USD (date not stated, saved 2026-12-23) - committed 45 USD (1 commitment) - paid but not in the balance 40 USD - reserve 100 USD = 615 USD. The saved balance still counts a payment that was undone. Ask the user for a new balance. Until then, the available amount shown may be too low. Budget "Travel" for 2027-02: 45 of 250 USD used, 205 left. <hold notice>

> hold_funds {"commitment_id":"obl-8","budget_id":"bud-1","amount":"45"}
[refused] Not done. budget_id: A saved commitment brings its own budget. Leave budget_id out, or change the budget of the commitment with update_commitment. Saved now: balance 800 USD, date not stated, balance_number 2.

> commit_hold {"hold_id":"hld-7"}
[refused] Not done. hold_id: This hold is already for a saved commitment, so there is nothing to turn into one. Nothing was changed. Listed: hold hld-7 of 45 USD, active, ends in 60 minutes, made by "Planner" in this session. Saved now: balance 800 USD, date not stated, balance_number 2.

> set_commitment_status {"commitment_id":"obl-8","revision":1,"status":"cancelled"}
[refused] Not done. commitment_id: Money is on hold for this commitment, see below. Release that hold first, or record its payment. Listed: hold hld-7 of 45 USD, active, ends in 60 minutes, made by "Planner" in this session. Saved now: balance 800 USD, date not stated, balance_number 2.

> record_payment {"hold_id":"hld-7","commitment_id":"obl-9","amount":"45","in_balance":"no","balance_number":2}
[refused] Not done. commitment_id: Nothing with this ID is saved here.

> list_commitments {}
1 open commitment: 45 USD due 2027-02-10 "Course", on budget "Travel" (obl-8, revision 1).

> list_holds {"status":"all"}
6 holds: hold hld-7 of 45 USD, active, ends in 60 minutes, for commitment "Course" (obl-8), made by "Planner", made in this session; hold hld-6 of 45 USD, committed, made by "Planner", made in this session; hold hld-5 of 30 USD, released, made by "Planner", made in this session; hold hld-4 of 40 USD, paid, made by "Planner", made in this session; hold hld-3 of 200 USD "Train", paid, made by "Planner", made in this session; hold hld-2 of 50 USD, expired, made by "Planner", made in this session. <hold notice>

> list_holds {"status":"ended","skip":9}
5 ended holds.

> list_checks {"limit":3}
3 earlier checks, not updated since: 2026-12-23T12:02:00Z 45 USD fits, put on hold; 2026-12-23T12:02:00Z 45 USD fits, put on hold; 2026-12-23T12:02:00Z 30 USD fits, put on hold.

## A budget that is exceeded

> set_budget {"budget_id":"bud-1","revision":2,"amount":"30"}
Saved: budget "Travel" of 30 USD for each month, open, revision 3. Available = balance 800 USD (date not stated, saved 2026-12-23) - committed 45 USD (1 commitment) - paid but not in the balance 40 USD - reserve 100 USD = 615 USD. The saved balance still counts a payment that was undone. Ask the user for a new balance. Until then, the available amount shown may be too low. Budget "Travel" for 2026-12: 5 of 30 USD used, 25 left. Budget "Travel" for 2027-02 is exceeded by 15 USD: 45 of 30 USD used.

> update_commitment {"commitment_id":"obl-8","revision":1,"due":"2027-03-10"}
Saved: commitment of 45 USD, due 2027-03-10, revision 2. Available = balance 800 USD (date not stated, saved 2026-12-23) - committed 45 USD (1 commitment) - paid but not in the balance 40 USD - reserve 100 USD = 615 USD. The saved balance still counts a payment that was undone. Ask the user for a new balance. Until then, the available amount shown may be too low. Budget "Travel" for 2027-03 is exceeded by 15 USD: 45 of 30 USD used.

> add_commitment {"unit":"USD","amount":"7","budget_id":"bud-1"}
Saved: commitment of 7 USD, without a due date, open. Available = balance 800 USD (date not stated, saved 2026-12-23) - committed 52 USD (2 commitments) - paid but not in the balance 40 USD - reserve 100 USD = 608 USD. The saved balance still counts a payment that was undone. Ask the user for a new balance. Until then, the available amount shown may be too low. Budget "Travel" for 2026-12: 12 of 30 USD used, 18 left. Budget "Travel" for 2027-03 is exceeded by 22 USD: 52 of 30 USD used.

> update_commitment {"commitment_id":"obl-8","revision":2,"remove":["budget"]}
Saved: commitment of 45 USD, due 2027-03-10, revision 3. Available = balance 800 USD (date not stated, saved 2026-12-23) - committed 52 USD (2 commitments) - paid but not in the balance 40 USD - reserve 100 USD = 608 USD. The saved balance still counts a payment that was undone. Ask the user for a new balance. Until then, the available amount shown may be too low.

> set_budget {"budget_id":"bud-1","revision":3,"status":"closed","remove_label":true}
Saved: budget bud-1 of 30 USD for each month, closed, revision 4. The label is gone from the file and its backups, but not from records files made earlier. Available = balance 800 USD (date not stated, saved 2026-12-23) - committed 52 USD (2 commitments) - paid but not in the balance 40 USD - reserve 100 USD = 608 USD. The saved balance still counts a payment that was undone. Ask the user for a new balance. Until then, the available amount shown may be too low. Budget bud-1 for 2026-12: 12 of 30 USD used, 18 left.

> hold_funds {"budget_id":"bud-1","amount":"1"}
[refused] Not done. budget_id: This budget is closed, so nothing new is put on it. Ask the user whether to open it again with set_budget. Listed: budget bud-1 of 30 USD, closed, revision 4. Saved now: balance 800 USD, date not stated, balance_number 2.

> list_budgets {}
0 open budgets.

> list_budgets {"status":"all"}
1 saved budget: Budget bud-1 for 2026-12: 12 of 30 USD used, 18 left (bud-1, monthly, closed, revision 4).

## A file with budgets and holds

> hold_funds {"unit":"USD","amount":"3"}
Held: hold hld-8 of 3 USD, active, ends in 60 minutes. The payment of 3 USD fits: 605 USD would be left above the reserve. Available = balance 800 USD (date not stated, saved 2026-12-23) - committed 52 USD (2 commitments) - held 3 USD - paid but not in the balance 40 USD - reserve 100 USD = 605 USD. The saved balance still counts a payment that was undone. Ask the user for a new balance. Until then, the available amount shown may be too low. <hold notice>

> export_records {}
Written: <folder>/w/exports/tenorlock-records-2026-12-23-12-02-00.json with 2 commitments and 4 payments in USD. The file is not encrypted. It contains 1 budget and 2 live holds. Version 0.2.0 of this package and other TENORLOCK programs that do not know these refuse to open it. If the file is opened elsewhere, these holds exist twice. Then only one of the two places may pay. Not in the file, because they are history: 5 holds that ended.

> records_info {}
Saved in <folder>/w/workspace.db: 2 commitments, 4 payments, 1 budget, 2 live holds and 13 checks in USD. The file is not encrypted, and TENORLOCK has no copy. To delete everything, stop the AI apps that use it. Then delete the files in <folder>/w whose names begin with workspace.db, and the files in its folder exports whose names begin with tenorlock-records-. Leave all other files there alone.

> import_records {"path":"<folder>/w/exports/tenorlock-records-2026-12-23-12-02-00.json"}
Opened: 2 open, 0 settled and 0 cancelled commitments, 2 recorded payments, 1 budget, 2 holds, which go on with the time they had left when the file was made. The file was saved on 2026-12-23. A payment on hold may have been made since, or the same hold may still be used where the file came from. Ask the user before one is paid. Available = balance 800 USD (date not stated, saved 2026-12-23) - committed 52 USD (2 commitments) - held 3 USD - paid but not in the balance 40 USD - reserve 100 USD = 605 USD. The saved balance still counts a payment that was undone. Ask the user for a new balance. Until then, the available amount shown may be too low.

> list_holds {}
2 live holds: hold hld-8 of 3 USD, active, ends in 60 minutes, from a records file; hold hld-7 of 45 USD, active, ends in 60 minutes, for commitment "Course" (obl-8), from a records file. <hold notice>

> start_payment {"hold_id":"hld-8","request_key":"from-a-file"}
[refused] Not done. not_paid: Do not pay yet. This hold comes from a records file. Its payment may have been made since the file was saved, or somebody may still use the same hold where the file came from. Nothing was changed. Ask the user. Only if the user confirms that it was not paid and will not be paid elsewhere, send not_paid true. It was opened here on 2026-12-23. Listed: hold hld-8 of 3 USD, active, ends in 60 minutes, from a records file. Saved now: balance 800 USD, date not stated, balance_number 1.

## Two agents and one bill

> hold_funds {"commitment_id":"obl-11","amount":"1200"}
Held: hold hld-9 of 1200 USD, active, ends in 60 minutes. It is a part of that commitment, not on top of it. Paying 1200 USD for this commitment fits: 3700 USD would be left above the reserve, before the other open commitments. Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 1200 USD (1 commitment) - reserve 100 USD = 3700 USD. <hold notice>

> hold_funds {"commitment_id":"obl-11","amount":"1200"}
[refused] Not done. separate: Money is already on hold for this commitment, see below. Nothing new was held. Somebody may be about to pay it or may have paid it, so do not pay it a second time. Ask the user. If that hold is no longer needed, or its amount is wrong, end it with release_hold first. For a further payment, first raise the amount of the commitment with update_commitment. Listed: hold hld-9 of 1200 USD, active, ends in 60 minutes, made by "Planner". Saved now: balance 5000 USD, date not stated, balance_number 1.

> check_with_records {"commitment_id":"obl-11","amount":"1200"}
Already on hold for this commitment: hold hld-9 of 1200 USD, active, ends in 60 minutes, made by "Planner". Do not pay it a second time: ask the user whether that hold is for the same payment. A further payment of 1200 USD for this commitment fits: 2500 USD would be left above the reserve, before the other open commitments. Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 1200 USD (1 commitment) - reserve 100 USD = 3700 USD. <notice>

> hold_funds {"commitment_id":"obl-11","amount":"1200","separate":true}
Held: hold hld-10 of 1200 USD, active, ends in 60 minutes. It counts on top of that commitment, because other holds cover it already. Already on hold for this commitment: hold hld-9 of 1200 USD, active, ends in 60 minutes, made by "Planner". Do not pay it a second time: ask the user whether that hold is for the same payment. A further payment of 1200 USD for this commitment fits: 2500 USD would be left above the reserve, before the other open commitments. Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 1200 USD (1 commitment) - held 1200 USD - reserve 100 USD = 2500 USD. <hold notice>

> list_holds {}
2 live holds: hold hld-10 of 1200 USD, active, ends in 60 minutes, for commitment "Rent" (obl-11), beside another hold for the same commitment, made by "Booker", made in this session; hold hld-9 of 1200 USD, active, ends in 60 minutes, for commitment "Rent" (obl-11), beside another hold for the same commitment, made by "Planner". <hold notice>

> start_payment {"hold_id":"hld-9","request_key":"planner-pays"}
Started: hold hld-9 of 1200 USD, paying. It stays on hold until the payment is recorded or the hold is released. There is another hold for the same commitment, so make sure that nothing is paid twice: hold hld-10 of 1200 USD, active, ends in 60 minutes, made by "Booker". If the user has agreed to this payment, it can be made now, once, outside of TENORLOCK. Then use record_payment with this hold_id, or release_hold if nothing was paid. Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 1200 USD (1 commitment) - held 1200 USD - reserve 100 USD = 2500 USD. <hold notice>

> start_payment {"hold_id":"hld-10","request_key":"other-booker-pays"}
[refused] Not done. hold_id: A payment for the same commitment was already started with another hold, see below, and both together are more than what is owed. Do not pay. Nothing was changed. Ask the user whether that payment was made. If it was, record it with record_payment and that hold_id. If it was not, end that hold with release_hold. If this hold is not needed any more, end it with release_hold. Listed: hold hld-9 of 1200 USD, paying (its payment was started), made by "Planner". Saved now: balance 5000 USD, date not stated, balance_number 1.

> record_payment {"hold_id":"hld-9","amount":"1200","in_balance":"no","balance_number":1,"request_key":"rent-is-paid"}
Recorded: payment of 1200 USD. The commitment is settled. The hold is closed. Money is still on hold for this commitment, see list_holds. Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - held 1200 USD - paid but not in the balance 1200 USD - reserve 100 USD = 2500 USD.

> record_payment {"hold_id":"hld-9","amount":"1200","in_balance":"no","balance_number":1,"request_key":"rent-is-paid"}
Already recorded on 2026-12-23 at 12:00 UTC by "Planner", not recorded again: payment of 1200 USD. The commitment is settled. The hold is closed. Money is still on hold for this commitment, see list_holds. Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - held 1200 USD - paid but not in the balance 1200 USD - reserve 100 USD = 2500 USD.

> record_payment {"commitment_id":"obl-11","amount":"1200","in_balance":"no","balance_number":1,"request_key":"rent-is-paid"}
[refused] Not done. request_key: This request_key was already used by another agent or in an earlier session, and nothing was saved now. Compare with what is shown below and ask the user whether it is the same. If it is, it is already saved. Only if it is another one, send a new random request_key. Listed: payment pay-10 of 1200 (date not stated, recorded on 2026-12-23 by "Planner").

> start_payment {"hold_id":"hld-10","request_key":"other-booker-pays"}
[refused] Not done. hold_id: The commitment of this hold is already recorded as paid, see below. Do not pay. Nothing was changed. Tell the user. If nothing was paid with this hold, end it with release_hold. Listed: payment pay-10 of 1200 (date not stated); commitment obl-11 of 0, settled, revision 2; hold hld-10 of 1200 USD, active, ends in 60 minutes, made by "Booker" in this session. Saved now: balance 5000 USD, date not stated, balance_number 1.

> list_holds {}
1 live hold: hold hld-10 of 1200 USD, active, ends in 60 minutes, for commitment "Rent" (obl-11), which is already recorded as paid: do not pay, made by "Booker", made in this session. <hold notice>

> release_hold {"hold_id":"hld-10"}
Released: hold hld-10 of 1200 USD, released. Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - paid but not in the balance 1200 USD - reserve 100 USD = 3700 USD.

## Starting asks again

> hold_funds {"unit":"USD","amount":"900","request_key":"large-hold"}
Held: hold hld-11 of 900 USD, active, ends in 60 minutes. The payment of 900 USD fits: 2800 USD would be left above the reserve. Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - held 900 USD - paid but not in the balance 1200 USD - reserve 100 USD = 2800 USD. <hold notice>

> start_payment {"hold_id":"hld-11","request_key":"large-payment"}
[refused] Not done. pay_anyway: Do not pay yet. After everything that counts, the balance is not enough for this payment: short by 600 USD. Nothing was changed. Tell the user. Only if the user still wants to pay now, send pay_anyway true. Listed: hold hld-11 of 900 USD, active, ends in 60 minutes, made by "Planner" in this session. Saved now: balance 5000 USD, date not stated, balance_number 1.

> start_payment {"hold_id":"hld-11","request_key":"large-payment","pay_anyway":true}
Started: hold hld-11 of 900 USD, paying. It stays on hold until the payment is recorded or the hold is released. The user still wants to pay, although this is known: After everything that counts, the balance is not enough for this payment: short by 600 USD. If the user has agreed to this payment, it can be made now, once, outside of TENORLOCK. Then use record_payment with this hold_id, or release_hold if nothing was paid. Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - held 900 USD - paid but not in the balance 1200 USD - reserve 3500 USD = -600 USD. Commitments, holds and reserve are higher than the balance. <hold notice>

> start_payment {"hold_id":"hld-11","request_key":"large-payment","pay_anyway":true}
Already started by this same call: hold hld-11 of 900 USD, paying. The user still wants to pay, although this is known: After everything that counts, the balance is not enough for this payment: short by 600 USD. The payment may have been made already. Pay only if the user has agreed to this payment and it has not been made yet, and only once. Then use record_payment with this hold_id, or release_hold if nothing was paid. Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - held 900 USD - paid but not in the balance 1200 USD - reserve 3500 USD = -600 USD. Commitments, holds and reserve are higher than the balance. <hold notice>

> hold_funds {"unit":"USD","amount":"900","request_key":"large-hold"}
Already answered, nothing new was held: hold hld-11 of 900 USD, paying. Its payment was already started and may have been made. Do not pay it again: ask the user. Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - held 900 USD - paid but not in the balance 1200 USD - reserve 3500 USD = -600 USD. Commitments, holds and reserve are higher than the balance. <hold notice>

> record_payment {"hold_id":"hld-11","amount":"900","in_balance":"no","balance_number":1}
Recorded: payment of 900 USD. The hold is closed. Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - paid but not in the balance 2100 USD - reserve 3500 USD = -600 USD. Commitments and reserve are higher than the balance.

> hold_funds {"unit":"USD","amount":"900","request_key":"large-hold"}
Already answered, nothing new was held: hold hld-11 of 900 USD, paid. Its payment is already recorded. Do not pay it again. Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - paid but not in the balance 2100 USD - reserve 3500 USD = -600 USD. Commitments and reserve are higher than the balance. <hold notice>

## Less is owed than is on hold

> hold_funds {"commitment_id":"obl-12","amount":"1000"}
Held: hold hld-12 of 1000 USD, active, ends in 60 minutes. It is a part of that commitment, not on top of it. Paying 1000 USD for this commitment fits: 4000 USD would be left above the reserve, before the other open commitments. Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 1000 USD (1 commitment) - reserve 0 USD = 4000 USD. <hold notice>

> record_payment {"commitment_id":"obl-12","amount":"400","date":"2026-12-22","in_balance":"no","balance_number":1}
Recorded: payment of 400 USD. 600 USD of the commitment is still open. Money is still on hold for this commitment, see list_holds. Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 600 USD (1 commitment) - held 400 USD - paid but not in the balance 400 USD - reserve 0 USD = 3600 USD.

> record_payment {"commitment_id":"obl-12","amount":"400","date":"2026-12-21","in_balance":"no","balance_number":1,"separate":false}
[refused] Not done. separate: The same was saved a moment ago, see below, and nothing was saved again. If the user means another one, send separate true. Listed: payment pay-12 of 400 (2026-12-22). Saved now: balance 5000 USD, date not stated, balance_number 1.

> start_payment {"hold_id":"hld-12","request_key":"club-payment"}
[refused] Not done. hold_id: Do not pay. The hold is 1000 USD, but only 600 USD of its commitment is still to be paid. Nothing was changed. Tell the user. To pay only what is still owed, release this hold with release_hold and hold 600 USD for the commitment with hold_funds. If more is owed, first change the amount of the commitment with update_commitment. Listed: hold hld-12 of 1000 USD, active, ends in 60 minutes, made by "Planner" in this session. Saved now: balance 5000 USD, date not stated, balance_number 1.

> start_payment {"hold_id":"hld-12","request_key":"club-payment","pay_anyway":true}
[refused] Not done. hold_id: Do not pay. The hold is 1000 USD, but only 600 USD of its commitment is still to be paid. Nothing was changed. Tell the user. To pay only what is still owed, release this hold with release_hold and hold 600 USD for the commitment with hold_funds. If more is owed, first change the amount of the commitment with update_commitment. Listed: hold hld-12 of 1000 USD, active, ends in 60 minutes, made by "Planner" in this session. Saved now: balance 5000 USD, date not stated, balance_number 1.

> release_hold {"hold_id":"hld-12"}
Released: hold hld-12 of 1000 USD, released. Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 600 USD (1 commitment) - paid but not in the balance 400 USD - reserve 0 USD = 4000 USD.

## A payment that names no commitment

> hold_funds {"unit":"USD","amount":"250","label":"tax"}
Held: hold hld-13 of 250 USD "tax", active, ends in 60 minutes. An open commitment of the same amount is saved: commitment obl-13 "Tax" of 250 USD, due 2027-01-31. If this payment is for it, release this hold and use hold_funds with that commitment_id. The payment of 250 USD fits: 3500 USD would be left above the reserve. Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 850 USD (2 commitments) - held 250 USD - paid but not in the balance 400 USD - reserve 0 USD = 3500 USD. <hold notice>

> start_payment {"hold_id":"hld-13","request_key":"tax-payment"}
[refused] Not done. not_paid: Do not pay yet. This may be paid already, or somebody else may be about to pay it. Saved with the same amount and the same label: commitment obl-13 "Tax" of 250 USD, due 2027-01-31, still open. Nothing was changed. Ask the user. If this payment is for a saved commitment that is still open, release this hold and use hold_funds with that commitment_id. Only if the user confirms that this is another payment, which was not made and will not be made elsewhere, send not_paid true. Listed: hold hld-13 of 250 USD "tax", active, ends in 60 minutes, made by "Booker" in this session. Saved now: balance 5000 USD, date not stated, balance_number 1.

> start_payment {"hold_id":"hld-13","request_key":"tax-payment","not_paid":true}
Started: hold hld-13 of 250 USD "tax", paying. It stays on hold until the payment is recorded or the hold is released. Also saved with the same amount and the same label: commitment obl-13 "Tax" of 250 USD, due 2027-01-31, still open. If the user was not told of each of these, or one of them is for the same thing, do not pay and ask the user. If the user has agreed to this payment, it can be made now, once, outside of TENORLOCK. Then use record_payment with this hold_id, or release_hold if nothing was paid. Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 850 USD (2 commitments) - held 250 USD - paid but not in the balance 400 USD - reserve 0 USD = 3500 USD. <hold notice>

> record_payment {"hold_id":"hld-13","amount":"250","in_balance":"no","balance_number":1}
Recorded: payment of 250 USD. The hold is closed. An open commitment of the same amount is saved: commitment obl-13 "Tax" of 250 USD, due 2027-01-31. If this payment was for it, undo this payment and record it again with that commitment_id. Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 850 USD (2 commitments) - paid but not in the balance 650 USD - reserve 0 USD = 3500 USD.

> hold_funds {"unit":"USD","amount":"250","label":"January"}
Held: hold hld-14 of 250 USD "January", active, ends in 60 minutes. An open commitment of the same amount is saved: commitment obl-13 "Tax" of 250 USD, due 2027-01-31. If this payment is for it, release this hold and use hold_funds with that commitment_id. The payment of 250 USD fits: 3250 USD would be left above the reserve. Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 850 USD (2 commitments) - held 250 USD - paid but not in the balance 650 USD - reserve 0 USD = 3250 USD. <hold notice>

> start_payment {"hold_id":"hld-14","request_key":"january-payment"}
Started: hold hld-14 of 250 USD "January", paying. It stays on hold until the payment is recorded or the hold is released. Also saved with the same amount: payment pay-13 "tax" of 250 USD (date not stated), recorded on 2026-12-23 at 12:00 UTC by "Booker"; commitment obl-13 "Tax" of 250 USD, due 2027-01-31, still open. If one of them is for the same thing, do not pay and ask the user. If the user has agreed to this payment, it can be made now, once, outside of TENORLOCK. Then use record_payment with this hold_id, or release_hold if nothing was paid. Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 850 USD (2 commitments) - held 250 USD - paid but not in the balance 650 USD - reserve 0 USD = 3250 USD. <hold notice>

> check_with_records {"unit":"USD","amount":"250"}
An open commitment of the same amount is saved: commitment obl-13 "Tax" of 250 USD, due 2027-01-31. If this payment is for it, ask again with that commitment_id, or it counts twice. The payment of 250 USD fits: 3000 USD would be left above the reserve. Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 850 USD (2 commitments) - held 250 USD - paid but not in the balance 650 USD - reserve 0 USD = 3250 USD. <notice>

> hold_funds {"commitment_id":"obl-13","amount":"250"}
[refused] Not done. commitment_id: This commitment is already recorded as paid, see below. Do not pay. Nothing was changed. Tell the user. If that payment was never made, take it back with undo_payment first. Listed: payment pay-14 of 250 (date not stated); commitment obl-13 of 0, settled, revision 2. Saved now: balance 5000 USD, date not stated, balance_number 1.

> list_commitments {"unit":"USD"}
1 open commitment: 600 USD without a due date "Club" (obl-12, revision 2). 1 more is paid or cancelled: ask with status all.

> set_budget {"budget_id":"bud-1","amount":"10"}
[refused] Not done. revision: This is missing. list_budgets shows the revision of this budget. Look at the budget there before changing it.

## A budget of a commitment that is exceeded

> hold_funds {"commitment_id":"obl-14","amount":"500"}
Held: hold hld-15 of 500 USD, active, ends in 60 minutes. It is a part of that commitment, not on top of it. Paying 500 USD for this commitment fits: 3350 USD would be left above the reserve, before the other open commitments. Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 1100 USD (2 commitments) - held 250 USD - paid but not in the balance 900 USD - reserve 0 USD = 2750 USD. Budget "Trip": 500 of 600 USD used, 100 left. <hold notice>

> start_payment {"hold_id":"hld-15","request_key":"room-payment"}
[refused] Not done. pay_anyway: Do not pay yet. The budget "Trip" of this commitment is exceeded by 400 USD. Nothing was changed. Tell the user. Only if the user still wants to pay now, send pay_anyway true. Listed: hold hld-15 of 500 USD, active, ends in 60 minutes, made by "Planner" in this session. Saved now: balance 5000 USD, date not stated, balance_number 1.

> start_payment {"hold_id":"hld-15","request_key":"room-payment","pay_anyway":true}
Started: hold hld-15 of 500 USD, paying. It stays on hold until the payment is recorded or the hold is released. The user still wants to pay, although this is known: The budget "Trip" of this commitment is exceeded by 400 USD. If the user has agreed to this payment, it can be made now, once, outside of TENORLOCK. Then use record_payment with this hold_id, or release_hold if nothing was paid. Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 1100 USD (2 commitments) - held 250 USD - paid but not in the balance 900 USD - reserve 0 USD = 2750 USD. Budget "Trip" is exceeded by 400 USD: 500 of 100 USD used. <hold notice>

## An older balance

> set_balance {"unit":"USD","amount":"1000","date":"2026-12-01","balance_number":2}
Saved: balance of 1000 USD. This balance is from before the one it replaces (100 USD, 2026-12-22). Ask the user whether that is right. Available = balance 1000 USD (from 2026-12-01) - committed 0 USD (0 commitments) - reserve 0 USD = 1000 USD. This balance is more than 7 days old: ask the user whether it is still right.

> hold_funds {"unit":"USD","amount":"900"}
Held: hold hld-16 of 900 USD, active, ends in 60 minutes. The payment of 900 USD fits: 100 USD would be left above the reserve. Available = balance 1000 USD (from 2026-12-01) - committed 0 USD (0 commitments) - held 900 USD - reserve 0 USD = 100 USD. This balance is more than 7 days old: ask the user whether it is still right. <hold notice>

> start_payment {"hold_id":"hld-16","request_key":"after-an-old-balance"}
Started: hold hld-16 of 900 USD, paying. It stays on hold until the payment is recorded or the hold is released. The saved balance is more than 7 days old: ask the user whether it is still right. If the user has agreed to this payment, it can be made now, once, outside of TENORLOCK. Then use record_payment with this hold_id, or release_hold if nothing was paid. Available = balance 1000 USD (from 2026-12-01) - committed 0 USD (0 commitments) - held 900 USD - reserve 0 USD = 100 USD. This balance is more than 7 days old: ask the user whether it is still right. <hold notice>

## The same payment, once with its commitment and once without

> hold_funds {"commitment_id":"obl-15","amount":"1000"}
Held: hold hld-17 of 1000 USD, active, ends in 60 minutes. 700 USD of it is a part of that commitment, and 300 USD is on top of it. Only 700 USD of this commitment is still owed, and a payment of more cannot be started: release this hold and hold 700 USD, or first raise the amount of the commitment with update_commitment. Paying 1000 USD for this commitment fits: 7700 USD would be left above the reserve, before the other open commitments. Available = balance 9000 USD (date not stated, saved 2026-12-23) - committed 700 USD (1 commitment) - held 300 USD - paid but not in the balance 300 USD - reserve 0 USD = 7700 USD. <hold notice>

> hold_funds {"unit":"USD","amount":"1000","label":"Rent"}
Held: hold hld-18 of 1000 USD "Rent", active, ends in 60 minutes. The payment of 1000 USD fits: 7000 USD would be left above the reserve. Available = balance 9000 USD (date not stated, saved 2026-12-23) - committed 700 USD (1 commitment) - held 1000 USD - paid but not in the balance 300 USD - reserve 0 USD = 7000 USD. <hold notice>

> start_payment {"hold_id":"hld-18","request_key":"the-whole-amount"}
[refused] Not done. not_paid: Do not pay yet. This may be paid already, or somebody else may be about to pay it. Saved with the same amount and the same label: commitment obl-15 "Rent" of 700 USD, without a due date, 1000 in all, 700 still owed. Nothing was changed. Ask the user. If this payment is for a saved commitment that is still open, release this hold and use hold_funds with that commitment_id. Only if the user confirms that this is another payment, which was not made and will not be made elsewhere, send not_paid true. Listed: hold hld-18 of 1000 USD "Rent", active, ends in 60 minutes, made in this session. Saved now: balance 9000 USD, date not stated, balance_number 1.

> hold_funds {"unit":"USD","amount":"700","label":"RENT"}
Held: hold hld-19 of 700 USD "RENT", active, ends in 60 minutes. An open commitment of the same amount is saved: commitment obl-15 "Rent" of 700 USD, without a due date. If this payment is for it, release this hold and use hold_funds with that commitment_id. The payment of 700 USD fits: 7300 USD would be left above the reserve. Available = balance 9000 USD (date not stated, saved 2026-12-23) - committed 700 USD (1 commitment) - held 700 USD - paid but not in the balance 300 USD - reserve 0 USD = 7300 USD. <hold notice>

> start_payment {"hold_id":"hld-20","request_key":"with-its-commitment"}
[refused] Not done. not_paid: Do not pay yet. This may be paid already, or somebody else may be about to pay it. Saved with the same amount and the same label: hold hld-19 of 700 USD "RENT", active, ends in 60 minutes, made in this session. Nothing was changed. Ask the user. If another hold is for the same payment and nothing was paid, end that other hold with release_hold first. Only if the user confirms that this is another payment, which was not made and will not be made elsewhere, send not_paid true. Listed: hold hld-20 of 700 USD, active, ends in 60 minutes, made in this session. Saved now: balance 9000 USD, date not stated, balance_number 1.

> start_payment {"hold_id":"hld-20","request_key":"after-the-payment"}
[refused] Not done. not_paid: Do not pay yet. This may be paid already, or somebody else may be about to pay it. Saved with the same amount and the same label: payment pay-15 "RENT" of 700 USD (date not stated), recorded on 2026-12-23 at 12:00 UTC. Nothing was changed. Ask the user. If the recorded payment was for the commitment of this hold, do not pay: take it back with undo_payment and record it again with commitment_id obl-15. Only if the user confirms that this is another payment, which was not made and will not be made elsewhere, send not_paid true. Listed: hold hld-20 of 700 USD, active, ends in 60 minutes, made in this session. Saved now: balance 9000 USD, date not stated, balance_number 1.

> start_payment {"hold_id":"hld-20","request_key":"after-the-payment","pay_anyway":true}
[refused] Not done. not_paid: Do not pay yet. This may be paid already, or somebody else may be about to pay it. Saved with the same amount and the same label: payment pay-15 "RENT" of 700 USD (date not stated), recorded on 2026-12-23 at 12:00 UTC. Nothing was changed. Ask the user. If the recorded payment was for the commitment of this hold, do not pay: take it back with undo_payment and record it again with commitment_id obl-15. Only if the user confirms that this is another payment, which was not made and will not be made elsewhere, send not_paid true. Once the user has confirmed both, send both in one call: not_paid true and pay_anyway true. Listed: hold hld-20 of 700 USD, active, ends in 60 minutes, made in this session. Saved now: balance 9000 USD, date not stated, balance_number 1.

> start_payment {"hold_id":"hld-20","request_key":"after-the-payment","not_paid":true}
Started: hold hld-20 of 700 USD, paying. It stays on hold until the payment is recorded or the hold is released. Also saved with the same amount and the same label: payment pay-15 "RENT" of 700 USD (date not stated), recorded on 2026-12-23 at 12:00 UTC. If the user was not told of each of these, or one of them is for the same thing, do not pay and ask the user. If the user has agreed to this payment, it can be made now, once, outside of TENORLOCK. Then use record_payment with this hold_id, or release_hold if nothing was paid. Available = balance 9000 USD (date not stated, saved 2026-12-23) - committed 700 USD (1 commitment) - paid but not in the balance 1000 USD - reserve 0 USD = 7300 USD. <hold notice>

## A balance that may be from the day before

> record_payment {"unit":"USD","amount":"200","in_balance":"yes","balance_number":1,"date":"2027-03-10"}
[refused] Not done. still_included: The saved balance may be from the day before this payment. Only days are known, and they differ between time zones. Nothing was saved. Ask the user whether the balance was read after this payment. Only if it was, send still_included true. If it was not, send in_balance "no". If it was paid from another account, send in_balance "yes" and leave out the date. Saved now: balance 800 USD, date 2027-03-09 or 2027-03-10, balance_number 1.

## Long lists

> list_commitments {"skip":101}
102 open commitments: 1 USD without a due date (obl-16, revision 1).

> list_commitments {"skip":200}
102 open commitments.

> list_payments {"skip":200}
No recorded payment.
