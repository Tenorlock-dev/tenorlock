## The first one, and what everybody is told

> set_repeat {"unit":"USD","amount":"1000","due":"2027-01-04","every_months":1,"label":"Rent"}
[refused] Not done. older_versions_known: This would be the only repeating commitment that runs here. As long as one runs, every AI app that uses this folder needs version 0.6.0 or later of @tenorlock-dev/mcp. An older version refuses to read or change these records, because it would leave out what is still to come and show too much money. None of your records are deleted, and a backup of them is made first. To update an app, change the version in its settings to @tenorlock-dev/mcp@0.6.0, or run "npm install -g @tenorlock-dev/mcp@0.6.0" if the package is installed on this computer, then restart the app. To go back later, end every repeating commitment with set_repeat and last_month, and have its last due date paid or cancelled. Only then can older versions read the records again or open a file made with export_records. Tell the user this. Only if the user agrees, send older_versions_known true. Nothing was saved.

> set_repeat {"unit":"USD","amount":"1000","due":"2027-01-04","every_months":1,"label":"Rent","older_versions_known":true}
Saved: 1000 USD "Rent" every month on day 4, the next open one due 2027-01-04 (rep-1, revision 1). Due dates: 2027-01-04, 2027-02-04, 2027-03-04 and so on. Each one counts from 7 days before it is due until it is recorded as paid or cancelled. It pays nothing and sends no reminder. A backup of the records from before is at <folder>/w/workspace.db.format-1.<time>.bak. Available = balance 1500 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - reserve 200 USD = 1300 USD. Still to come and not counted yet: 1000 USD "Rent" due in 12 days, on 2027-01-04. After that, 300 USD would be left above the reserve on 2027-01-23, if no money comes in and nothing else is spent.

> set_repeat {"unit":"USD","amount":"1000","due":"2027-01-04","every_months":1,"label":"Rent","older_versions_known":true}
[refused] Not done. separate: The same was saved a moment ago, see below, and nothing was saved again. If the user means another one, send separate true. Listed: commitment obl-1 of 1000, open, revision 1; repeating commitment rep-1 of 1000 USD "Rent", revision 1. Saved now: balance 1500 USD, date not stated, balance_number 1.

> set_repeat {"unit":"USD","amount":"1000","due":"2027-01-04","every_months":1,"label":"Rent"}
[refused] Not done. separate: A repeating commitment that looks the same is already saved, see below. Ask the user. If it is the same, change it with its repeat_id. Only if it is another one, send separate true. Saved: 1000 USD "Rent" every month on day 4, the next open one due 2027-01-04 (rep-1, revision 1). Nothing was saved.

## Fits today, short later

> get_overview {}
Available = balance 1500 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - reserve 200 USD = 1300 USD. Still to come and not counted yet: 1000 USD "Rent" due in 11 days, on 2027-01-04. After that, 300 USD would be left above the reserve on 2027-01-24, if no money comes in and nothing else is spent. The amounts still to come, up to the one due 2027-01-04, are not in these sums: due in days 8 to 30 1000. <notice>

> check_with_records {"unit":"USD","amount":"800"}
Fits today: 500 USD would be left above the reserve. But 1000 USD "Rent" is due in 11 days, on 2027-01-04. After that, 500 USD would be missing, if no money comes in and nothing else is spent. Available = balance 1500 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - reserve 200 USD = 1300 USD. <notice>

> check_with_records {"unit":"USD","amount":"100"}
The payment of 100 USD fits: 1200 USD would be left above the reserve. Still to come and not counted yet: 1000 USD "Rent" due in 11 days, on 2027-01-04. After that, 200 USD would be left above the reserve on 2027-01-24, if no money comes in and nothing else is spent. Available = balance 1500 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - reserve 200 USD = 1300 USD. <notice>

> check_with_records {"unit":"USD","amount":"1400"}
The payment of 1400 USD does not fit: short by 100 USD. Still to come and not counted yet: 1000 USD "Rent" due in 11 days, on 2027-01-04. After that, 1100 USD would be missing, if no money comes in and nothing else is spent. Available = balance 1500 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - reserve 200 USD = 1300 USD. <notice>

> try_scenario {"unit":"USD","payment":"800"}
What-if, not the saved state. A payment of 800 USD would fit today, and 500 USD would be left. But 1000 USD "Rent" is due in 11 days, on 2027-01-04. After that, 500 USD would be missing, if no money comes in and nothing else is spent. Saved now: Available = balance 1500 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - reserve 200 USD = 1300 USD. This is a what-if on a copy, not the saved state: nothing was saved, paid or put on hold. It is arithmetic on figures that were given to this tool; TENORLOCK did not check them and does not receive them. Commitments that were not saved are not counted, and this is not advice.

> try_scenario {"unit":"USD","change":"balance_falls","amount":"100","payment":"800"}
What-if, not the saved state. If the balance fell by 100 USD, a payment of 800 USD would fit today, and 400 USD would be left. But 1000 USD "Rent" is due in 11 days, on 2027-01-04. After that, 600 USD would be missing, if no money comes in and nothing else is spent. What-if: Available = balance 1400 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - reserve 200 USD = 1200 USD. Saved now: Available = balance 1500 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - reserve 200 USD = 1300 USD. This is a what-if on a copy, not the saved state: nothing was saved, paid or put on hold. It is arithmetic on figures that were given to this tool; TENORLOCK did not check them and does not receive them. Commitments that were not saved are not counted, and this is not advice.

> hold_funds {"unit":"USD","amount":"800"}
Held: hold hld-1 of 800 USD, active, ends in 60 minutes. Fits today: 500 USD would be left above the reserve. But 1000 USD "Rent" is due in 11 days, on 2027-01-04. After that, 500 USD would be missing, if no money comes in and nothing else is spent. Available = balance 1500 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - held 800 USD - reserve 200 USD = 500 USD. <hold notice>

> start_payment {"hold_id":"hld-1","request_key":"word-for-word"}
Started: hold hld-1 of 800 USD, paying. It stays on hold until the payment is recorded or the hold is released. It fits today. But 1000 USD "Rent" is due in 11 days, on 2027-01-04. After that, 500 USD would be missing, if no money comes in and nothing else is spent. If the user has agreed to this payment, it can be made now, once, outside of TENORLOCK. Then use record_payment with this hold_id, or release_hold if nothing was paid. Available = balance 1500 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - held 800 USD - reserve 200 USD = 500 USD. <hold notice>

## One entry, or this and every later one

> list_commitments {}
0 open commitments. Still to come and not counted yet: 1000 USD due 2027-01-04 "Rent", counts from 2026-12-28 (obl-1, revision 1). Repeating: 1000 USD "Rent" every month on day 4, the next open one due 2027-01-04 (rep-1, revision 1), after that 2027-02-04 (obl-2, revision 1) and 2027-03-04 (obl-3, revision 1).

> update_commitment {"commitment_id":"obl-1","revision":1,"amount":"1100"}
[refused] Not done. applies_to: This is an entry of a repeating commitment, so "change it" can mean two things. Nothing was changed. Ask the user: only the one with this due date, or this and every later one? Then send applies_to: "this_one" or "from_this_one_on". Listed: commitment obl-1 of 1000, open, revision 1. Saved now: balance 1500 USD, date not stated, balance_number 1.

> update_commitment {"commitment_id":"obl-1","revision":1,"amount":"1100","applies_to":"this_one"}
Saved: commitment of 1100 USD, due 2027-01-04, revision 2. Only this one was changed. The repeating commitment stays: 1000 USD "Rent" every month on day 4, the next open one due 2027-01-04 (rep-1, revision 1). Available = balance 1500 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - reserve 200 USD = 1300 USD. Still to come and not counted yet: 1100 USD "Rent" due in 11 days, on 2027-01-04. After that, 200 USD would be left above the reserve on 2027-01-24, if no money comes in and nothing else is spent.

> update_commitment {"commitment_id":"obl-2","revision":1,"due":"2027-03-01","applies_to":"from_this_one_on"}
[refused] Not done. due: From one entry on, only the day can change, not the month. Nothing was changed. If only this one moves, use update_commitment with applies_to "this_one". If it is due in another month from now on, end this one with last_month and save a new one. It is due on 2027-02-04. Saved now: balance 1500 USD, date not stated, balance_number 1.

> update_commitment {"commitment_id":"obl-2","revision":1,"amount":"1200","applies_to":"from_this_one_on"}
Saved, from this one on: 1000 USD "Rent" every month on day 4, the next open one due 2027-01-04, from 2027-02 1200 on day 4 (rep-1, revision 3). Due next: 2027-01-04, 2027-02-04, 2027-03-04. Available = balance 1500 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - reserve 200 USD = 1300 USD. Still to come and not counted yet: 1100 USD "Rent" due in 11 days, on 2027-01-04. After that, 200 USD would be left above the reserve on 2027-01-24, if no money comes in and nothing else is spent.

> update_commitment {"commitment_id":"obl-2","revision":1,"amount":"1200","applies_to":"this_one"}
[refused] Not done. revision: This commitment was changed in the meantime. Nothing was changed now. Look at it below, then send its revision. Listed: commitment obl-2 of 1200, open, revision 3. Saved now: balance 1500 USD, date not stated, balance_number 1.

> add_commitment {"unit":"USD","amount":"1000","due":"2027-01-04"}
[refused] Not done. separate: This looks like an entry of a repeating commitment that is already saved, see below. That entry may not count yet. If both are the same thing, it would count twice. Nothing was saved now. Ask the user. If it is the same, nothing needs to be saved. Only if it is another one, send separate true. Listed: commitment obl-1 of 1100, open, revision 2. Saved now: balance 1500 USD, date not stated, balance_number 1.

> list_commitments {}
0 open commitments. Still to come and not counted yet: 1100 USD due 2027-01-04 "Rent", counts from 2026-12-28 (obl-1, revision 2). Repeating: 1000 USD "Rent" every month on day 4, the next open one due 2027-01-04, from 2027-02 1200 on day 4 (rep-1, revision 3), after that 2027-02-04 (obl-2, revision 3) and 2027-03-04 (obl-3, revision 3).

## Paid, less and more

> record_payment {"commitment_id":"obl-1","amount":"1000","in_balance":"no","balance_number":1}
Recorded: payment of 1000 USD. 100 USD of the commitment is still open. Ask the user whether the rest is still owed. If not, cancel it with set_commitment_status and applies_to "this_one". If 1000 USD is the amount from now on, change the next one, obl-2, with update_commitment and applies_to "from_this_one_on". Next: 1200 USD due 2027-02-04, counts from 2027-01-28. Available = balance 1500 USD (date not stated, saved 2026-12-23) - committed 100 USD (1 commitment) - paid but not in the balance 1000 USD - reserve 200 USD = 200 USD. Later, after 2027-01-24, and not subtracted: 1200 USD "Rent" due 2027-02-04.

> record_payment {"commitment_id":"obl-2","amount":"1250","in_balance":"no","balance_number":1}
Recorded: payment of 1250 USD. The commitment is settled. That is 50 USD more than was owed. Ask the user. If 1250 USD is the amount from now on, change the next one, obl-3, with update_commitment and applies_to "from_this_one_on". If it was for more than one due date, undo this payment and record one for each with several. Next: 1200 USD due 2027-03-04, counts from 2027-02-25. Available = balance 1500 USD (date not stated, saved 2026-12-23) - committed 100 USD (1 commitment) - paid but not in the balance 2250 USD - reserve 200 USD = -1050 USD. Commitments and reserve are higher than the balance. Later, after 2027-01-24, and not subtracted: 1200 USD "Rent" due 2027-03-04.

## After two months away

> get_overview {}
Available = balance 1500 USD (date not stated, saved 2026-12-23) - committed 2500 USD (3 commitments) - paid but not in the balance 2250 USD - reserve 200 USD = -3450 USD. Commitments and reserve are higher than the balance. This balance is more than 7 days old: ask the user whether it is still right. Still to come and not counted yet: 1200 USD "Rent" due in 14 days, on 2027-05-04. After that, 4650 USD would be missing, if no money comes in and nothing else is spent. Due in USD, without overlap: overdue 2500; due in days 0 to 7 0; due in days 8 to 30 0; due after day 30 0; without due date 0. The amounts still to come, up to the one due 2027-05-04, are not in these sums: due in days 8 to 30 1200. Due and not recorded as paid: 100 USD "Rent" due 2027-01-04 (obl-1); 1200 USD "Rent" due 2027-03-04 (obl-3); 1200 USD "Rent" due 2027-04-04 (obl-4). They still count. Ask the user which of them were paid, and whether the saved balance already contains that. Then record them in one step with record_payment and several. <notice>

> set_balance {"unit":"USD","amount":"4000","balance_number":1,"date":"2027-04-19","payments":[{"payment_id":"pay-1","in_balance":"yes"},{"payment_id":"pay-2","in_balance":"yes"}]}
Saved: balance of 4000 USD. Due and not recorded as paid: 100 USD "Rent" due 2027-01-04 (obl-1); 1200 USD "Rent" due 2027-03-04 (obl-3); 1200 USD "Rent" due 2027-04-04 (obl-4). They still count. Ask the user which of them were paid, and whether the saved balance already contains that. Then record them in one step with record_payment and several. Available = balance 4000 USD (from 2027-04-19) - committed 2500 USD (3 commitments) - reserve 200 USD = 1300 USD. Still to come and not counted yet: 1200 USD "Rent" due in 14 days, on 2027-05-04. After that, 100 USD would be left above the reserve on 2027-05-21, if no money comes in and nothing else is spent.

> record_payment {"several":[{"commitment_id":"obl-1"},{"commitment_id":"obl-3"},{"commitment_id":"obl-4"}],"on_due_date":true,"in_balance":"no","balance_number":2,"amount":"5"}
[refused] Not done. amount: This field belongs to a single payment. With several, only in_balance, balance_number, on_due_date, still_included, request_key and separate are possible.

> record_payment {"several":[{"commitment_id":"obl-1"},{"commitment_id":"obl-3"},{"commitment_id":"obl-4"},{"commitment_id":"obl-5"}],"on_due_date":true,"in_balance":"yes","balance_number":2}
[refused] Not done. several: The due date of this commitment has not come yet, see below, so it was not paid on that day. Nothing of the list was recorded. Send the day on which it was paid, or leave it out. Listed: commitment obl-5 of 1200, open, revision 3.

> record_payment {"several":[{"commitment_id":"obl-1","amount":"20"},{"commitment_id":"obl-3"},{"commitment_id":"obl-4"}],"on_due_date":true,"in_balance":"yes","balance_number":2}
Recorded: 3 payments: 20 USD "Rent", due 2027-01-04, paid 2027-01-04; 1200 USD "Rent", due 2027-03-04, paid 2027-03-04; 1200 USD "Rent", due 2027-04-04, paid 2027-04-04. Still open, because less was paid: commitment obl-1 "Rent" of 80 USD, due 2027-01-04. Ask the user whether the rest is still owed. If not, cancel it with set_commitment_status and applies_to "this_one". Due and not recorded as paid: 80 USD "Rent" due 2027-01-04 (obl-1). It still counts. Ask the user whether it was paid, and whether the saved balance already contains that. Then record it with record_payment. Available = balance 4000 USD (from 2027-04-19) - committed 80 USD (1 commitment) - reserve 200 USD = 3720 USD. Still to come and not counted yet: 1200 USD "Rent" due in 14 days, on 2027-05-04. After that, 2520 USD would be left above the reserve on 2027-05-21, if no money comes in and nothing else is spent.

> record_payment {"several":[{"commitment_id":"obl-3"},{"commitment_id":"obl-4"}],"in_balance":"yes","balance_number":2}
[refused] Not done. several: This commitment is paid or cancelled already, see below. Nothing of the list was recorded. Leave it out and send the others again. Listed: commitment obl-3 of 0, settled, revision 4.

## The end, and going on

> set_commitment_status {"commitment_id":"obl-5","revision":3,"status":"cancelled"}
[refused] Not done. applies_to: This is an entry of a repeating commitment, so "change it" can mean two things. Nothing was changed. Ask the user: only the one with this due date, or this and every later one? Then send applies_to: "this_one" or "from_this_one_on". Listed: commitment obl-5 of 1200, open, revision 3. Saved now: balance 4000 USD, date 2027-04-19, balance_number 2.

> set_commitment_status {"commitment_id":"obl-5","revision":3,"status":"cancelled","applies_to":"this_one"}
Saved: the commitment "Rent" of 1200 USD, due 2027-05-04, is cancelled. Only this one. The next one is still to be paid: 1200 USD due 2027-06-04. Available = balance 4000 USD (from 2027-04-19) - committed 80 USD (1 commitment) - reserve 200 USD = 3720 USD. Later, after 2027-05-21, and not subtracted: 1200 USD "Rent" due 2027-06-04.

> set_commitment_status {"commitment_id":"obl-5","revision":4,"status":"open","applies_to":"from_this_one_on"}
[refused] Not done. applies_to: Only this one entry can be opened again. Leave applies_to out. If the whole repeating commitment is to go on, use set_repeat with its repeat_id and no_end true.

> set_commitment_status {"commitment_id":"obl-5","revision":4,"status":"open"}
Saved: the commitment "Rent" of 1200 USD, due 2027-05-04, is open. Available = balance 4000 USD (from 2027-04-19) - committed 80 USD (1 commitment) - reserve 200 USD = 3720 USD. Still to come and not counted yet: 1200 USD "Rent" due in 14 days, on 2027-05-04. After that, 2520 USD would be left above the reserve on 2027-05-21, if no money comes in and nothing else is spent.

> set_repeat {"repeat_id":"rep-1","revision":1,"last_month":"2027-04"}
[refused] Not done. revision: This repeating commitment was changed in the meantime. Nothing was changed now. Look at it below, then send its revision. Listed: repeating commitment rep-1 of 1200 USD "Rent", revision 3. Saved now: balance 4000 USD, date 2027-04-19, balance_number 2.

> set_repeat {"repeat_id":"rep-1","revision":3,"last_month":"2027-04"}
Saved: 1200 USD "Rent" every month on day 4, ended (rep-1, revision 5). Cancelled with it: commitment obl-5 "Rent" of 1200 USD, due 2027-05-04. To take this back, use no_end true. Available = balance 4000 USD (from 2027-04-19) - committed 80 USD (1 commitment) - reserve 200 USD = 3720 USD.

> list_commitments {}
1 open commitment: 80 USD due 2027-01-04 "Rent" (obl-1, revision 4). 4 more are paid or cancelled: ask with status all. 1 repeating commitment has ended: ask with status all.

> set_repeat {"repeat_id":"rep-1","revision":5,"from_month":"2027-06","amount":"5"}
[refused] Not done. repeat_id: This repeating commitment has ended. Nothing was changed. If the user wants it to go on, use set_repeat with its repeat_id, its revision and no_end true. Listed: repeating commitment rep-1 of 1200 USD "Rent", ended, revision 5. Saved now: balance 4000 USD, date 2027-04-19, balance_number 2.

> set_repeat {"repeat_id":"rep-1","revision":5,"no_end":true}
[refused] Not done. older_versions_known: This would be the only repeating commitment that runs here. As long as one runs, every AI app that uses this folder needs version 0.6.0 or later of @tenorlock-dev/mcp. An older version refuses to read or change these records, because it would leave out what is still to come and show too much money. None of your records are deleted, and a backup of them is made first. To update an app, change the version in its settings to @tenorlock-dev/mcp@0.6.0, or run "npm install -g @tenorlock-dev/mcp@0.6.0" if the package is installed on this computer, then restart the app. To go back later, end every repeating commitment with set_repeat and last_month, and have its last due date paid or cancelled. Only then can older versions read the records again or open a file made with export_records. Tell the user this. Only if the user agrees, send older_versions_known true. Nothing was saved.

> set_repeat {"repeat_id":"rep-1","revision":5,"no_end":true,"older_versions_known":true}
Saved, it goes on: 1200 USD "Rent" every month on day 4, the next open one due 2027-01-04 (rep-1, revision 6). Due next: 2027-05-04, 2027-06-04, 2027-07-04. No longer cancelled: commitment obl-5 "Rent" of 1200 USD, due 2027-05-04. A backup of the records from before is at <folder>/w/workspace.db.format-2.<time>.bak. Due and not recorded as paid: 80 USD "Rent" due 2027-01-04 (obl-1). It still counts. Ask the user whether it was paid, and whether the saved balance already contains that. Then record it with record_payment. Available = balance 4000 USD (from 2027-04-19) - committed 80 USD (1 commitment) - reserve 200 USD = 3720 USD. Still to come and not counted yet: 1200 USD "Rent" due in 14 days, on 2027-05-04. After that, 2520 USD would be left above the reserve on 2027-05-21, if no money comes in and nothing else is spent.

> set_repeat {"repeat_id":"rep-1","revision":6,"from_month":"2027-06","remove_budget":true,"label":"Flat","due":"2027-06-30"}
Saved, from 2027-06 on: 1200 USD "Rent" every month on day 4, the next open one due 2027-01-04, from 2027-06 1200 on day 30 as "Flat" (rep-1, revision 8). Due next: 2027-05-04, 2027-06-30, 2027-07-30. Available = balance 4000 USD (from 2027-04-19) - committed 80 USD (1 commitment) - reserve 200 USD = 3720 USD. Still to come and not counted yet: 1200 USD "Rent" due in 14 days, on 2027-05-04. After that, 2520 USD would be left above the reserve on 2027-05-21, if no money comes in and nothing else is spent.

> set_repeat {"repeat_id":"rep-1","revision":8,"last_month":"2027-12"}
Saved: 1200 USD "Rent" every month on day 4, the next open one due 2027-01-04, from 2027-06 1200 on day 30 as "Flat", the last one in 2027-12 (rep-1, revision 9). Due next: 2027-05-04, 2027-06-30, 2027-07-30. To take this back, use no_end true. Available = balance 4000 USD (from 2027-04-19) - committed 80 USD (1 commitment) - reserve 200 USD = 3720 USD. Still to come and not counted yet: 1200 USD "Rent" due in 14 days, on 2027-05-04. After that, 2520 USD would be left above the reserve on 2027-05-21, if no money comes in and nothing else is spent.

> set_repeat {"repeat_id":"rep-1","revision":9,"remove_label":true}
Saved: 1200 USD every month on day 4, the next open one due 2027-01-04, from 2027-06 1200 on day 30, the last one in 2027-12 (rep-1, revision 10). Due next: 2027-05-04, 2027-06-30, 2027-07-30. The label is gone from this repeating commitment and all its entries, in the file and its backups, but not from records files made earlier. Available = balance 4000 USD (from 2027-04-19) - committed 80 USD (1 commitment) - reserve 200 USD = 3720 USD. Still to come and not counted yet: 1200 USD due in 14 days, on 2027-05-04. After that, 2520 USD would be left above the reserve on 2027-05-21, if no money comes in and nothing else is spent.

> export_records {}
Written: <folder>/w/exports/tenorlock-records-2027-04-20-12-00-00.json with 5 commitments and 5 payments in USD. The file is not encrypted. It contains 1 repeating commitment. Versions before 0.6.0 of this package and other TENORLOCK programs that do not know them refuse to open it. For those, end every repeating commitment with set_repeat and last_month first. When none runs any more, write the file again. Not in the file, because they are history: 1 hold that ended.

> records_info {}
Saved in <folder>/w/workspace.db: 5 commitments, 5 payments, 1 repeating commitment and 4 checks in USD. Because of the repeating commitments, versions of this package before 0.6.0 refuse these records. The file is not encrypted, and TENORLOCK has no copy. To delete everything, stop the AI apps that use it. Then delete the files in <folder>/w whose names begin with workspace.db, and the files in its folder exports whose names begin with tenorlock-records-. Leave all other files there alone. Backups: <folder>/w/workspace.db.format-1.<time>.bak, <folder>/w/workspace.db.format-2.<time>.bak.

## What cannot be done

> set_repeat {"repeat_id":"rep-1"}
[refused] Not done. input: Send one of these: from_month with what changes, last_month, no_end true, or remove_label true. Only no_end true can have from_month beside it, for the month in which it begins again.

> set_repeat {"repeat_id":"rep-1","amount":"5"}
[refused] Not done. from_month: Send from_month: from which month on does this hold? Everything before stays as it was. Ask the user.

> set_repeat {"repeat_id":"rep-1","from_month":"2027-06"}
[refused] Not done. input: Send at least one thing to change.

> set_repeat {"repeat_id":"rep-1","amount":"5","from_month":"2027-06"}
[refused] Not done. revision: This is missing. list_commitments shows the revision of this repeating commitment, see below. Listed: repeating commitment rep-1 of 1200 USD, revision 10. Saved now: balance 4000 USD, date 2027-04-19, balance_number 2.

> set_repeat {"repeat_id":"rep-1","unit":"EUR","every_months":3}
[refused] Not done. unit: The currency and the rhythm of a repeating commitment never change. End it with last_month and save a new one. Nothing was changed. every_months: The currency and the rhythm of a repeating commitment never change. End it with last_month and save a new one. Nothing was changed.

> set_repeat {"repeat_id":"rep-1","no_end":true,"separate":true}
[refused] Not done. separate: This field does not belong to this change. Leave it out.

> set_repeat {"repeat_id":"rep-1","revision":10,"last_month":"2020-01"}
[refused] Not done. last_month: It begins only after this month, so this cannot be the last one. Nothing was changed. If nothing of it is to be paid, cancel it from its next open due date on: use set_commitment_status with the commitment_id below, cancelled, and applies_to "from_this_one_on". It is due on 2027-01-04. Listed: commitment obl-1 of 80, open, revision 5.

> set_repeat {"repeat_id":"rep-1","revision":10,"amount":"5","from_month":"2028-01"}
[refused] Not done. from_month: In this month nothing of it is due, or it has ended before. Nothing was changed. Due dates of it are 2027-04-04, 2027-05-04, 2027-06-30.

> set_repeat {"repeat_id":"rep-2","revision":1,"no_end":true}
[refused] Not done. repeat_id: Nothing with this ID is saved here.

> set_repeat {"unit":"USD"}
[refused] Not done. amount: This is missing. Ask the user for it; do not assume a value. due: This is missing. Ask the user when it is due for the first time. every_months: This is missing. Ask the user for it; do not assume a value.

> set_repeat {"unit":"USD","amount":"1000","due":"2027-01-04","every_months":1,"label":"Rent","from_month":"2027-06"}
[refused] Not done. from_month: This field changes a saved repeating commitment. Send its repeat_id too, or leave the field out.

> set_repeat {"unit":"USD","amount":"1000","due":"2027-01-04","every_months":2,"label":"Rent"}
[refused] Not done. every_months: Send 1, 3, 6 or 12. Every week, every two weeks and every two months are not possible here. Tell the user. The next due date alone can be saved with add_commitment.

> set_repeat {"unit":"USD","amount":"1000","due":"2027-01-04","every_months":1,"label":"Rent","month_end":true}
[refused] Not done. month_end: month_end says that it is always due on the last day of the month, but this date is not one. Ask the user. Saved now: balance 4000 USD, date 2027-04-19, balance_number 2.

> set_repeat {"unit":"USD","amount":"1000","due":"2027-01-04","every_months":1,"label":"Rent","last_month":"2026-01","separate":true}
[refused] Not done. last_month: In this month nothing of it is due, so it cannot be the last one. Due dates of it are 2027-01-04, 2027-02-04, 2027-03-04. Saved now: balance 4000 USD, date 2027-04-19, balance_number 2.

> set_repeat {"unit":"USD","amount":"1000","due":"2027-01-04","every_months":1,"label":"Rent","last_month":"May"}
[refused] Not done. last_month: Send a month as YYYY-MM, such as "2027-03".

> set_repeat {"unit":"USD","amount":"1000","due":"2020-01-04","every_months":1,"label":"Rent","separate":true,"already_due_known":true}
[refused] Not done. due: More than 24 due dates would be over already. Nothing was saved. Use a later first due date. Saved now: balance 4000 USD, date 2027-04-19, balance_number 2.

> set_repeat {"commitment_id":"obl-1","every_months":1}
[refused] Not done. commitment_id: This commitment belongs to a repeating commitment already, see below. Nothing was changed. Use its repeat_id. Listed: repeating commitment rep-1 of 1200 USD, revision 10. Saved now: balance 4000 USD, date 2027-04-19, balance_number 2.

## What may be the same

> set_repeat {"unit":"USD","amount":"1000","due":"2026-11-04","every_months":1,"label":"Rent"}
[refused] Not done. older_versions_known: This would be the only repeating commitment that runs here. As long as one runs, every AI app that uses this folder needs version 0.6.0 or later of @tenorlock-dev/mcp. An older version refuses to read or change these records, because it would leave out what is still to come and show too much money. None of your records are deleted, and a backup of them is made first. To update an app, change the version in its settings to @tenorlock-dev/mcp@0.6.0, or run "npm install -g @tenorlock-dev/mcp@0.6.0" if the package is installed on this computer, then restart the app. To go back later, end every repeating commitment with set_repeat and last_month, and have its last due date paid or cancelled. Only then can older versions read the records again or open a file made with export_records. Tell the user this. Only if the user agrees, send older_versions_known true. same_commitments: Commitments that may be the same thing are saved already, see below. If they are, they would count twice. Ask the user about each. Those that are the same: send their IDs in same_commitments, and they are cancelled, because the repeating commitment counts for them. If they are to stay instead, let the repeating commitment begin after the last of them. If all of them are something else, send separate true. Saved: commitment obl-6 "Rent" of 1000 USD, due 2027-01-04. already_paid: Payments of the same amount without a commitment are recorded, see below. If one of them was already for this, that due date would count although it is paid. Ask the user. If so, send already_paid with the payment and its due date. If not, send separate true. Recorded: payment pay-3 of 1000 USD (2026-12-04). Due dates: 2026-11-04, 2026-12-04, 2027-01-04. already_due_known: These due dates are over already, see below. Each of them counts as open until it is recorded as paid. Ask the user whether they are still owed, or were paid and are to be recorded here. In both cases, send already_due_known true. If neither, use a later first due date. Over already: 2026-11-04 (1000 USD), 2026-12-04 (1000 USD). Nothing was saved. Ask the user all of this at once, then send every answer in one call.

> set_repeat {"unit":"USD","amount":"1000","due":"2026-11-04","every_months":1,"label":"Rent","older_versions_known":true,"already_due_known":true,"same_commitments":["obl-6"],"already_paid":[{"payment_id":"pay-3","due":"2026-12-05"}]}
[refused] Not done. already_paid: This is not a due date of this repeating commitment. Nothing was saved. Due dates of it are 2026-11-04, 2026-12-04, 2027-01-04. Saved now: balance 5000 USD, date not stated, balance_number 1.

> set_repeat {"unit":"USD","amount":"1000","due":"2026-11-04","every_months":1,"label":"Rent","older_versions_known":true,"already_due_known":true,"same_commitments":["obl-6"],"already_paid":[{"payment_id":"pay-3","due":"2026-12-04"}]}
Saved: 1000 USD "Rent" every month on day 4, the next open one due 2026-11-04 (rep-3, revision 1). Due dates: 2026-11-04, 2026-12-04, 2027-01-04 and so on. Each one counts from 7 days before it is due until it is recorded as paid or cancelled. Cancelled, because it counts for them now: commitment obl-6 "Rent" of 1000 USD, due 2027-01-04. Recorded before and now for this: payment pay-3 of 1000 USD. It pays nothing and sends no reminder. A backup of the records from before is at <folder>/w/workspace.db.format-2.<time>.bak. Due and not recorded as paid: 1000 USD "Rent" due 2026-11-04 (obl-7). It still counts. Ask the user whether it was paid, and whether the saved balance already contains that. Then record it with record_payment. Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 1000 USD (1 commitment) - reserve 200 USD = 3800 USD. Still to come and not counted yet: 1000 USD "Rent" due in 12 days, on 2027-01-04. After that, 2800 USD would be left above the reserve on 2027-01-23, if no money comes in and nothing else is spent.

> record_payment {"unit":"USD","amount":"900","in_balance":"no","balance_number":1}
Recorded: payment of 900 USD. Open entries of repeating commitments: commitment obl-7 "Rent" of 1000 USD, due 2026-11-04; commitment obl-8 "Rent" of 1000 USD, due 2027-01-04; commitment obl-9 "Rent" of 1000 USD, due 2027-02-04. Ask the user whether this payment was for one of them. If so, undo it and record it again with that commitment_id, or it counts twice. Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 2000 USD (2 commitments) - paid but not in the balance 900 USD - reserve 200 USD = 1900 USD. Later, after 2027-01-28, and not subtracted: 1000 USD "Rent" due 2027-02-04.

> set_repeat {"older_versions_known":true,"unit":"USD","amount":"80","due":"2026-12-22","every_months":1,"label":"Gym","already_due_known":true}
[refused] Not done. commitment_id: Commitments that may be the same thing are saved and paid already, see below, the latest first. If they are, their due dates would count again although they are paid. Ask the user. If it is the same, send commitment_id with the ID of the latest one and leave out due: the next due date after it is then the first one. If it is something else, send separate true. Saved: commitment obl-10 "Gym December", due 2026-12-22, paid. Nothing was saved.

> set_repeat {"older_versions_known":true,"commitment_id":"obl-10","every_months":1,"label":"Gym"}
Saved: 80 USD "Gym" every month on day 22, the next open one due 2027-01-22 (rep-4, revision 1). Due dates: 2027-01-22, 2027-02-22, 2027-03-22 and so on. Each one counts from 7 days before it is due until it is recorded as paid or cancelled. It pays nothing and sends no reminder. A backup of the records from before is at <folder>/w/workspace.db.format-1.<time>.bak. Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 0 USD (0 commitments) - reserve 200 USD = 4800 USD. Still to come and not counted yet: 80 USD "Gym" due in 30 days, on 2027-01-22. After that, 4720 USD would be left above the reserve on 2027-01-23, if no money comes in and nothing else is spent.

> add_commitment {"unit":"USD","amount":"80","due":"2027-01-22","label":"Club"}
Saved: commitment of 80 USD, due 2027-01-22, open. Saved beside it, with the same amount and the same day: commitment obl-11 "Gym" of 80 USD, due 2027-01-22. Both count. If they are the same thing, one of them has to be cancelled or ended. Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 80 USD (1 commitment) - reserve 200 USD = 4720 USD. Still to come and not counted yet: 80 USD "Gym" due in 30 days, on 2027-01-22. After that, 4640 USD would be left above the reserve on 2027-01-23, if no money comes in and nothing else is spent.

> add_commitment {"unit":"USD","amount":"60","due":"2027-01-21","label":"Class"}
Saved: commitment of 60 USD, due 2027-01-21, open. Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 140 USD (2 commitments) - reserve 200 USD = 4660 USD. Still to come and not counted yet: 80 USD "Gym" due in 30 days, on 2027-01-22. After that, 4580 USD would be left above the reserve on 2027-01-23, if no money comes in and nothing else is spent.

> set_repeat {"older_versions_known":true,"unit":"USD","amount":"60","due":"2027-01-21","every_months":1,"label":"Pool"}
Saved: 60 USD "Pool" every month on day 21, the next open one due 2027-01-21 (rep-5, revision 1). Due dates: 2027-01-21, 2027-02-21, 2027-03-21 and so on. Each one counts from 7 days before it is due until it is recorded as paid or cancelled. Saved beside it, with the same amount and the same day: commitment obl-12 "Class" of 60 USD, due 2027-01-21. Both count. If they are the same thing, one of them has to be cancelled or ended. It pays nothing and sends no reminder. Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 140 USD (2 commitments) - reserve 200 USD = 4660 USD. Still to come and not counted yet: 140 USD of repeating commitments due by 2027-01-23: 60 USD "Pool" due 2027-01-21; 80 USD "Gym" due 2027-01-22. After that, 4520 USD would be left above the reserve on 2027-01-23, if no money comes in and nothing else is spent.

## The clock of the computer

> get_overview {}
Available = balance 5000 USD (date not stated, saved 2026-12-23) - committed 1000 USD (1 commitment) - paid but not in the balance 900 USD - reserve 200 USD = 2900 USD. The clock of this computer is more than a day behind the newest time in these records, so due dates that count already may be left out here. Do not use this figure for a decision. Tell the user to correct the clock. Only if the user confirms that the clock is right, save the balance again with set_balance and clock_is_right true. Due in USD, without overlap: overdue 1000; due in days 0 to 7 0; due in days 8 to 30 0; due after day 30 0; without due date 0. The amounts still to come, up to the one due 2027-01-04, are not in these sums: due in days 8 to 30 1000. Due and not recorded as paid: 1000 USD "Rent" due 2026-11-04 (obl-7). It still counts. Ask the user whether it was paid, and whether the saved balance already contains that. Then record it with record_payment. <notice>

> check_with_records {"unit":"USD","amount":"5"}
[refused] Not done. input: The clock of this computer is more than a day behind the newest time in these records. Due dates decide what counts, so some of it could be left out, and there is no clear answer. Nothing was saved. Tell the user to correct the clock. Only if the user confirms that the clock is right, save the balance again with set_balance and clock_is_right true. Saved now: balance 5000 USD, date not stated, balance_number 1.

> set_balance {"unit":"USD","amount":"4000","balance_number":1,"payments":[{"payment_id":"pay-4","in_balance":"yes"}],"still_included":true,"clock_is_right":true}
Saved: balance of 4000 USD. Due and not recorded as paid: 1000 USD "Rent" due 2026-11-04 (obl-7). It still counts. Ask the user whether it was paid, and whether the saved balance already contains that. Then record it with record_payment. Available = balance 4000 USD (date not stated, saved 2026-12-23) - committed 1000 USD (1 commitment) - reserve 200 USD = 2800 USD. Still to come and not counted yet: 1000 USD "Rent" due in 12 days, on 2027-01-04. After that, 1800 USD would be left above the reserve on 2027-01-23, if no money comes in and nothing else is spent.
