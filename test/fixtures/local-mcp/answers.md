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
Already saved, not saved again: commitment of 700 USD, due 2027-01-05, open. Available in USD is unknown: no balance and no reserve saved. Committed 700 USD (1 commitment).

> add_commitment {"unit":"USD","amount":"700","due":"2027-01-05","label":"Rent"}
[refused] Not done. separate: The same was saved a moment ago, see below, and nothing was saved again. If the user means another one, send separate true. Listed: commitment obl-1 of 700, open, revision 1. No balance is saved.

> add_commitment {"unit":"USD","amount":"1","request_key":"rent-key"}
[refused] Not done. request_key: This key was already used for something else. Nothing was saved. Send a new key for a new action. No balance is saved.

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
[refused] Not done. commitment_id: This commitment is paid or cancelled. Only its label can be removed. Listed: commitment obl-3 of 20, cancelled, revision 2. No balance is saved.

> update_commitment {"commitment_id":"obl-3","revision":2,"remove":["label"]}
Saved: the label of this cancelled commitment is removed, revision 3. The old label is gone from the file and its backups, but not from records files made earlier. Available in USD is unknown: no balance and no reserve saved. Committed 780 USD (3 commitments).

> list_commitments {}
3 open commitments: 30 USD due 2026-12-28 (obl-4, revision 1); 700 USD due 2027-01-05 "Rent" (obl-1, revision 1); 50 USD without a due date (obl-2, revision 3).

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
This balance was already saved, not saved again. Available = balance 1000 USD (from 2026-12-22) - committed 780 USD (3 commitments) - reserve 100 USD = 120 USD.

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
[refused] Not done. commitment_id: This commitment is settled or cancelled. Listed: commitment obl-3 of 20, cancelled, revision 3. Saved now: balance 1000 USD, date 2026-12-22, balance_number 1.

> check_with_records {"commitment_id":"obl-1","unit":"EUR","amount":"1"}
[refused] Not done. unit: The commitment is in another currency. Listed: commitment obl-1 of 700, open, revision 1. Saved now: balance 1000 USD, date 2026-12-22, balance_number 1.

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
Already recorded, not recorded again: payment of 200 USD. 500 USD of the commitment is still open. Available = balance 1000 USD (from 2026-12-22) - committed 580 USD (3 commitments) - paid but not in the balance 200 USD - reserve 100 USD = 120 USD.

> record_payment {"commitment_id":"obl-1","amount":"200","in_balance":"no","balance_number":1}
[refused] Not done. separate: The same was saved a moment ago, see below, and nothing was saved again. If the user means another one, send separate true. Listed: payment pay-1 of 200 (2026-12-23). Saved now: balance 1000 USD, date 2026-12-22, balance_number 1.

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
2 recorded payments: 500 USD, date not stated, for commitment "Rent" (obl-1), in the balance: not known (pay-2); 200 USD, paid 2026-12-23, for commitment "Rent" (obl-1), in the balance: no (pay-1).

> list_payments {"status":"undone"}
1 undone payment: 10 USD, date not stated, for commitment "Rent" (obl-1), undone (pay-3).

> list_payments {"status":"all","commitment_id":"obl-1"}
3 payments, recorded and undone: 10 USD, date not stated, for commitment "Rent" (obl-1), undone (pay-3); 500 USD, date not stated, for commitment "Rent" (obl-1), in the balance: not known (pay-2); 200 USD, paid 2026-12-23, for commitment "Rent" (obl-1), in the balance: no (pay-1).

> record_payment {"commitment_id":"obl-1","amount":"200","date":"2026-12-23","in_balance":"no","balance_number":1}
[refused] Not done. separate: A payment with the same commitment, amount and day is already recorded, see below. It may have been entered through another AI app or in an earlier session. Nothing was saved now. Ask the user whether this is a second payment. Only if it is, send separate true. Listed: payment pay-1 of 200 (2026-12-23, recorded on 2026-12-23).

> set_balance {"unit":"USD","amount":"300","balance_number":1}
[refused] Not done. payments: Say for each payment listed below whether the new balance already contains it: "yes", "no" or "unknown". Ask the user. Listed: payment pay-1 of 200 (2026-12-23); payment pay-2 of 500 (date not stated). Saved now: balance 1000 USD, date 2026-12-22, balance_number 1.

> set_balance {"unit":"USD","amount":"300","balance_number":1,"date":"2026-12-21","payments":[{"payment_id":"pay-2","in_balance":"yes"},{"payment_id":"pay-1","in_balance":"yes"}]}
[refused] Not done. date: The balance is from before a payment that it is said to contain. Check both dates with the user. If an earlier answer about a payment was wrong, send correction true and place every payment again. Listed: payment pay-1 of 200 (2026-12-23); payment pay-2 of 500 (date not stated). Saved now: balance 1000 USD, date 2026-12-22, balance_number 1.

> set_balance {"unit":"USD","amount":"300","balance_number":1,"date":"2026-12-23","payments":[{"payment_id":"pay-2","in_balance":"yes"},{"payment_id":"pay-1","in_balance":"yes"}]}
Saved: balance of 300 USD. Available = balance 300 USD (from 2026-12-23) - committed 80 USD (2 commitments) - reserve 100 USD = 120 USD.

> set_balance {"unit":"USD","amount":"310","balance_number":2,"date":"2026-12-23"}
[refused] Not done. still_included: Payments listed below were part of the old balance. Ask the user whether the new balance is from after them, then send still_included true. Listed: payment pay-1 of 200 (2026-12-23); payment pay-2 of 500 (date not stated). Saved now: balance 300 USD, date 2026-12-23, balance_number 2.

> set_balance {"unit":"USD","amount":"310","balance_number":2,"payments":[{"payment_id":"pay-1","in_balance":"no"}]}
[refused] Not done. payments: These payments were already part of the balance. Only if the user says that this was wrong: send correction true and place every payment again. Listed: payment pay-1 of 200 (2026-12-23). Saved now: balance 300 USD, date 2026-12-23, balance_number 2.

> undo_payment {"payment_id":"pay-1"}
Undone: payment of 200 USD. The commitment of 200 USD is open. Available = balance 300 USD (from 2026-12-23) - committed 280 USD (3 commitments) - reserve 100 USD = -80 USD. Commitments and reserve are higher than the balance. The saved balance still counts a payment that was undone. Ask the user for a new balance. Until then, the available amount shown is too low.

> record_payment {"commitment_id":"obl-1","amount":"200","date":"2026-12-23","request_key":"first-pay","in_balance":"no","balance_number":1}
Already recorded, not recorded again: payment of 200 USD, undone since. 200 USD of the commitment is still open. Available = balance 300 USD (from 2026-12-23) - committed 280 USD (3 commitments) - reserve 100 USD = -80 USD. Commitments and reserve are higher than the balance. The saved balance still counts a payment that was undone. Ask the user for a new balance. Until then, the available amount shown is too low.

> set_reserve {"unit":"USD","remove":true}
Saved: the reserve in USD is not set. Available in USD is unknown: no reserve saved. Committed 280 USD (3 commitments). Balance 300 USD (from 2026-12-23). The saved balance still counts a payment that was undone. Ask the user for a new balance.

> get_overview {}
Available in USD is unknown: no reserve saved. Committed 280 USD (3 commitments). Balance 300 USD (from 2026-12-23). The saved balance still counts a payment that was undone. Ask the user for a new balance. Due in USD, without overlap: overdue 0; due in days 0 to 7 30; due in days 8 to 30 200; due after day 30 0; without due date 50. <notice>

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
[refused] Not done. path: The file was not opened, and nothing was saved. It contains something this program cannot use yet, and leaving it out could show the wrong amount. Found: money on hold, budgets.

> import_records {"path":"<folder>/field.json"}
[refused] Not done. path: The file was not opened, and nothing was saved. It contains something that is not valid. Do not repair or change the file. Ask the user for another copy, or to save the file again with the program that made it. Reason: unknown_field, at more.

> import_records {"path":"<folder>/w/exports/tenorlock-records-2026-12-23-12-00-00.json"}
Opened: 3 open, 0 settled and 1 cancelled commitments, 1 recorded payments. Available in USD is unknown: no reserve saved. Committed 280 USD (3 commitments). Balance 300 USD (from 2026-12-23). The saved balance still counts a payment that was undone. Ask the user for a new balance.

> records_info {}
Saved in <folder>/w/workspace.db: 4 commitments, 3 payments and 9 checks in USD. The file is not encrypted, and TENORLOCK has no copy. To delete everything, stop the AI apps that use it. Then delete the files in <folder>/w whose names begin with workspace.db, and the files in its folder exports whose names begin with tenorlock-records-. Leave all other files there alone.

> import_records {"path":"<folder>/time.json"}
Opened: 3 open, 0 settled and 1 cancelled commitments, 1 recorded payments. Available in USD is unknown: no reserve saved. Committed 280 USD (3 commitments). Balance 300 USD (from 2026-12-23). The saved balance still counts a payment that was undone. Ask the user for a new balance. Dates or times in the future: 8. They were kept as they are. Ask the user to check the clock of this computer.

> list_commitments {}
3 open commitments: 30 USD due 2026-12-28 (obl-4, revision 1); 200 USD due 2027-01-05T10:00:00Z "Rent" (obl-1, revision 4); 50 USD without a due date (obl-2, revision 3).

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

## Money held by a newer version, and an old balance

> record_payment {"commitment_id":"obl-4","amount":"30","in_balance":"no","balance_number":2}
Recorded: payment of 30 USD. Money is also held for this commitment by another agent. Available in USD is unknown: no reserve saved. Committed 250 USD (2 commitments). Balance 300 USD (from 2026-12-23). Paid but not in the balance: 30 USD. The saved balance still counts a payment that was undone. Ask the user for a new balance.

> set_commitment_status {"commitment_id":"obl-4","revision":2,"status":"cancelled"}
[refused] Not done. status: The commitment is already in this state. Listed: commitment obl-4 of 0, settled, revision 2. Saved now: balance 300 USD, date 2026-12-23, balance_number 2.

> export_records {}
[refused] Not done. input: Something saved here has no place in a records file. No file was written. Reason: unsupported, money on hold.

> get_overview {}
Available = balance 300 USD (from 2026-12-23) - committed 250 USD (2 commitments) - paid but not in the balance 30 USD - reserve 1 USD = 19 USD. This balance is more than 7 days old: ask the user whether it is still right. The saved balance still counts a payment that was undone. Ask the user for a new balance. Until then, the available amount shown is too low. Due in USD, without overlap: overdue 0; due in days 0 to 7 200; due in days 8 to 30 0; due after day 30 0; without due date 50. <notice>

> add_commitment {}
[refused] Not done. unit: This is missing. Ask the user for it; do not assume a value. amount: This is missing. Ask the user for it; do not assume a value.

> add_commitment {"unit":"U$","amount":"1,5","due":"2027-02-30","label":"","category":"gift","colour":"red"}
[refused] Not done. unit: Send a code of 1 to 10 letters or digits that starts with a letter, such as "USD". amount: Use digits and one dot only, without thousands separators. due: Send a real date as YYYY-MM-DD, or leave it out if it is unknown. category: Send one of the values listed for this field. input: This tool does not know this field. Nothing was saved.

## Long lists

> list_commitments {"skip":101}
102 open commitments: 1 USD without a due date (obl-6, revision 1).

> list_commitments {"skip":200}
102 open commitments.

> list_payments {"skip":200}
No recorded payment.
