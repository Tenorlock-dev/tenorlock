> get_overview {}
{"saved":false}

> list_commitments {}
{"saved":false}

> list_payments {}
{"saved":false}

> list_checks {}
{"saved":false}

> export_records {}
{"saved":false}

> records_info {}
{"saved":false,"file":"<folder>/w/workspace.db"}

> check_with_records {"unit":"USD","amount":"5"}
{"verdict":"unknown","fits":null,"unit":"USD","amount":"5","missing":["balance","reserve"]}

> add_commitment {"unit":"USD","amount":"700","due":"2027-01-05","label":"Rent","request_key":"rent-key"}
{"repeated":false,"commitment":{"commitment_id":"obl-1","revision":1,"unit":"USD","amount":"700","due":"2027-01-05","category":"promise","status":"open","label":"Rent"},"now":{"unit":"USD","balance":null,"balance_number":null,"balance_date":null,"balance_saved_at":null,"balance_is_old":null,"reserve":null,"committed":"700","commitment_count":1,"paid_not_in_balance":"0","available":null,"missing":["balance","reserve"],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> add_commitment {"unit":"USD","amount":"700","due":"2027-01-05","label":"Rent","request_key":"rent-key"}
{"repeated":true,"commitment":{"commitment_id":"obl-1","revision":1,"unit":"USD","amount":"700","due":"2027-01-05","category":"promise","status":"open","label":"Rent"},"now":{"unit":"USD","balance":null,"balance_number":null,"balance_date":null,"balance_saved_at":null,"balance_is_old":null,"reserve":null,"committed":"700","commitment_count":1,"paid_not_in_balance":"0","available":null,"missing":["balance","reserve"],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> add_commitment {"unit":"USD","amount":"700","due":"2027-01-05","label":"Rent"}
{"error":"possible_repeat","problems":[{"field":"separate","code":"possible_repeat","message":"The same was saved a moment ago, see below, and nothing was saved again. If the user means another one, send separate true."}],"commitments":[{"commitment_id":"obl-1","revision":1,"amount":"700","due":"2027-01-05","category":"promise","status":"open","label":"Rent"}],"now":{"unit":"USD","balance":null,"balance_number":null,"balance_date":null,"balance_saved_at":null,"balance_is_old":null,"reserve":null,"committed":"700","commitment_count":1,"paid_not_in_balance":"0","available":null,"missing":["balance","reserve"],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> add_commitment {"unit":"USD","amount":"1","request_key":"rent-key"}
{"error":"request_key_reused","problems":[{"field":"request_key","code":"request_key_reused","message":"This key was already used for something else. Nothing was saved. Send a new key for a new action."}],"now":{"unit":"USD","balance":null,"balance_number":null,"balance_date":null,"balance_saved_at":null,"balance_is_old":null,"reserve":null,"committed":"700","commitment_count":1,"paid_not_in_balance":"0","available":null,"missing":["balance","reserve"],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> add_commitment {"unit":"USD","amount":"55.5","category":"debt"}
{"repeated":false,"commitment":{"commitment_id":"obl-2","revision":1,"unit":"USD","amount":"55.5","due":null,"category":"debt","status":"open","label":null},"now":{"unit":"USD","balance":null,"balance_number":null,"balance_date":null,"balance_saved_at":null,"balance_is_old":null,"reserve":null,"committed":"755.5","commitment_count":2,"paid_not_in_balance":"0","available":null,"missing":["balance","reserve"],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> add_commitment {"unit":"USD","amount":"20","due":"2026-12-01","label":"Old"}
{"repeated":false,"commitment":{"commitment_id":"obl-3","revision":1,"unit":"USD","amount":"20","due":"2026-12-01","category":"promise","status":"open","label":"Old"},"now":{"unit":"USD","balance":null,"balance_number":null,"balance_date":null,"balance_saved_at":null,"balance_is_old":null,"reserve":null,"committed":"775.5","commitment_count":3,"paid_not_in_balance":"0","available":null,"missing":["balance","reserve"],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> add_commitment {"unit":"USD","amount":"30","due":"2026-12-28"}
{"repeated":false,"commitment":{"commitment_id":"obl-4","revision":1,"unit":"USD","amount":"30","due":"2026-12-28","category":"promise","status":"open","label":null},"now":{"unit":"USD","balance":null,"balance_number":null,"balance_date":null,"balance_saved_at":null,"balance_is_old":null,"reserve":null,"committed":"805.5","commitment_count":4,"paid_not_in_balance":"0","available":null,"missing":["balance","reserve"],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> update_commitment {"commitment_id":"obl-2","revision":1,"amount":"50","due":"2027-06-30","label":"Loan"}
{"commitment":{"commitment_id":"obl-2","revision":2,"unit":"USD","amount":"50","due":"2027-06-30","category":"debt","status":"open","label":"Loan"},"now":{"unit":"USD","balance":null,"balance_number":null,"balance_date":null,"balance_saved_at":null,"balance_is_old":null,"reserve":null,"committed":"800","commitment_count":4,"paid_not_in_balance":"0","available":null,"missing":["balance","reserve"],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> update_commitment {"commitment_id":"obl-2","revision":1,"amount":"1"}
{"error":"stale_revision","problems":[{"field":"revision","code":"stale_revision","message":"This commitment was changed in the meantime. Nothing was changed now. Look at it below, then send its revision."}],"commitments":[{"commitment_id":"obl-2","revision":2,"amount":"50","due":"2027-06-30","category":"debt","status":"open","label":"Loan"}],"now":{"unit":"USD","balance":null,"balance_number":null,"balance_date":null,"balance_saved_at":null,"balance_is_old":null,"reserve":null,"committed":"800","commitment_count":4,"paid_not_in_balance":"0","available":null,"missing":["balance","reserve"],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> update_commitment {"commitment_id":"obl-2","revision":2,"remove":["due","label"]}
{"commitment":{"commitment_id":"obl-2","revision":3,"unit":"USD","amount":"50","due":null,"category":"debt","status":"open","label":null},"now":{"unit":"USD","balance":null,"balance_number":null,"balance_date":null,"balance_saved_at":null,"balance_is_old":null,"reserve":null,"committed":"800","commitment_count":4,"paid_not_in_balance":"0","available":null,"missing":["balance","reserve"],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> update_commitment {"commitment_id":"obl-2","revision":3}
{"error":"nothing_to_change","problems":[{"field":"input","code":"nothing_to_change","message":"Send at least one thing to change."}]}

> update_commitment {"commitment_id":"obl-2","revision":3,"remove":["due"],"due":"2027-01-01"}
{"error":"both","problems":[{"field":"remove","code":"both","message":"The same thing is both changed and removed."}]}

> set_commitment_status {"commitment_id":"obl-3","revision":1,"status":"cancelled"}
{"commitment":{"commitment_id":"obl-3","revision":2,"unit":"USD","amount":"20","due":"2026-12-01","category":"promise","status":"cancelled","label":"Old"},"now":{"unit":"USD","balance":null,"balance_number":null,"balance_date":null,"balance_saved_at":null,"balance_is_old":null,"reserve":null,"committed":"780","commitment_count":3,"paid_not_in_balance":"0","available":null,"missing":["balance","reserve"],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> set_commitment_status {"commitment_id":"obl-3","revision":2,"status":"cancelled"}
{"error":"invalid_transition","problems":[{"field":"status","code":"invalid_transition","message":"The commitment is already in this state."}],"commitments":[{"commitment_id":"obl-3","revision":2,"amount":"20","due":"2026-12-01","category":"promise","status":"cancelled","label":"Old"}],"now":{"unit":"USD","balance":null,"balance_number":null,"balance_date":null,"balance_saved_at":null,"balance_is_old":null,"reserve":null,"committed":"780","commitment_count":3,"paid_not_in_balance":"0","available":null,"missing":["balance","reserve"],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> update_commitment {"commitment_id":"obl-3","revision":2,"amount":"3"}
{"error":"commitment_closed","problems":[{"field":"commitment_id","code":"commitment_closed","message":"This commitment is paid or cancelled. Only its label can be removed."}],"commitments":[{"commitment_id":"obl-3","revision":2,"amount":"20","due":"2026-12-01","category":"promise","status":"cancelled","label":"Old"}],"now":{"unit":"USD","balance":null,"balance_number":null,"balance_date":null,"balance_saved_at":null,"balance_is_old":null,"reserve":null,"committed":"780","commitment_count":3,"paid_not_in_balance":"0","available":null,"missing":["balance","reserve"],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> update_commitment {"commitment_id":"obl-3","revision":2,"remove":["label"]}
{"commitment":{"commitment_id":"obl-3","revision":3,"unit":"USD","amount":"20","due":"2026-12-01","category":"promise","status":"cancelled","label":null},"now":{"unit":"USD","balance":null,"balance_number":null,"balance_date":null,"balance_saved_at":null,"balance_is_old":null,"reserve":null,"committed":"780","commitment_count":3,"paid_not_in_balance":"0","available":null,"missing":["balance","reserve"],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> list_commitments {}
{"total":3,"more":0,"commitments":[{"commitment_id":"obl-4","revision":1,"unit":"USD","amount":"30","due":"2026-12-28","category":"promise","status":"open","label":null},{"commitment_id":"obl-1","revision":1,"unit":"USD","amount":"700","due":"2027-01-05","category":"promise","status":"open","label":"Rent"},{"commitment_id":"obl-2","revision":3,"unit":"USD","amount":"50","due":null,"category":"debt","status":"open","label":null}]}

> list_commitments {"status":"cancelled"}
{"total":1,"more":0,"commitments":[{"commitment_id":"obl-3","revision":3,"unit":"USD","amount":"20","due":"2026-12-01","category":"promise","status":"cancelled","label":null}]}

> list_commitments {"status":"settled"}
{"total":0,"more":0,"commitments":[]}

> list_commitments {"status":"all"}
{"total":4,"more":0,"commitments":[{"commitment_id":"obl-3","revision":3,"unit":"USD","amount":"20","due":"2026-12-01","category":"promise","status":"cancelled","label":null},{"commitment_id":"obl-4","revision":1,"unit":"USD","amount":"30","due":"2026-12-28","category":"promise","status":"open","label":null},{"commitment_id":"obl-1","revision":1,"unit":"USD","amount":"700","due":"2027-01-05","category":"promise","status":"open","label":"Rent"},{"commitment_id":"obl-2","revision":3,"unit":"USD","amount":"50","due":null,"category":"debt","status":"open","label":null}]}

> list_commitments {"unit":"EUR"}
{"total":0,"more":0,"commitments":[]}

> check_with_records {"unit":"USD","amount":"5"}
{"verdict":"unknown","fits":null,"unit":"USD","amount":"5","missing":["balance","reserve"],"after_payment":null,"shortfall":null,"now":{"unit":"USD","balance":null,"balance_number":null,"balance_date":null,"balance_saved_at":null,"balance_is_old":null,"reserve":null,"committed":"780","commitment_count":3,"paid_not_in_balance":"0","available":null,"missing":["balance","reserve"],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> get_overview {"unit":"EUR"}
{"saved":false,"positions":[]}

> get_overview {}
{"saved":true,"positions":[{"unit":"USD","balance":null,"balance_number":null,"balance_date":null,"balance_saved_at":null,"balance_is_old":null,"reserve":null,"committed":"780","commitment_count":3,"paid_not_in_balance":"0","available":null,"missing":["balance","reserve"],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z","schedule":{"overdue":"0","due_in_days_0_to_7":"30","due_in_days_8_to_30":"700","due_after_day_30":"0","without_due_date":"50"}}]}

> set_reserve {"unit":"USD","amount":"100"}
{"now":{"unit":"USD","balance":null,"balance_number":null,"balance_date":null,"balance_saved_at":null,"balance_is_old":null,"reserve":"100","committed":"780","commitment_count":3,"paid_not_in_balance":"0","available":null,"missing":["balance"],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> set_reserve {"unit":"USD"}
{"error":"amount_or_remove","problems":[{"field":"amount","code":"amount_or_remove","message":"Send either amount, or remove true."}]}

> set_balance {"unit":"USD","amount":"1000","date":"2026-12-22","request_key":"balance-key"}
{"repeated":false,"now":{"unit":"USD","balance":"1000","balance_number":1,"balance_date":"2026-12-22","balance_saved_at":"2026-12-23T12:00:00Z","balance_is_old":false,"reserve":"100","committed":"780","commitment_count":3,"paid_not_in_balance":"0","available":"120","missing":[],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> set_balance {"unit":"USD","amount":"1000","request_key":"balance-key"}
{"repeated":true,"now":{"unit":"USD","balance":"1000","balance_number":1,"balance_date":"2026-12-22","balance_saved_at":"2026-12-23T12:00:00Z","balance_is_old":false,"reserve":"100","committed":"780","commitment_count":3,"paid_not_in_balance":"0","available":"120","missing":[],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> set_balance {"unit":"USD","amount":"900"}
{"error":"balance_number_missing","problems":[{"field":"balance_number","code":"balance_number_missing","message":"A balance is already saved, see below. Send its balance_number. For a payment, also ask the user whether that balance already contains it, and send in_balance."}],"now":{"unit":"USD","balance":"1000","balance_number":1,"balance_date":"2026-12-22","balance_saved_at":"2026-12-23T12:00:00Z","balance_is_old":false,"reserve":"100","committed":"780","commitment_count":3,"paid_not_in_balance":"0","available":"120","missing":[],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> set_balance {"unit":"USD","amount":"900","balance_number":7}
{"error":"stale_balance","problems":[{"field":"balance_number","code":"stale_balance","message":"Another balance was saved in the meantime. Nothing was changed. Compare it with the figures below, then send its balance_number."}],"now":{"unit":"USD","balance":"1000","balance_number":1,"balance_date":"2026-12-22","balance_saved_at":"2026-12-23T12:00:00Z","balance_is_old":false,"reserve":"100","committed":"780","commitment_count":3,"paid_not_in_balance":"0","available":"120","missing":[],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> check_with_records {"unit":"USD","amount":"120"}
{"verdict":"fits","fits":true,"unit":"USD","amount":"120","missing":[],"after_payment":"0","shortfall":"0","now":{"unit":"USD","balance":"1000","balance_number":1,"balance_date":"2026-12-22","balance_saved_at":"2026-12-23T12:00:00Z","balance_is_old":false,"reserve":"100","committed":"780","commitment_count":3,"paid_not_in_balance":"0","available":"120","missing":[],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> check_with_records {"unit":"USD","amount":"120.01"}
{"verdict":"does_not_fit","fits":false,"unit":"USD","amount":"120.01","missing":[],"after_payment":"-0.01","shortfall":"0.01","now":{"unit":"USD","balance":"1000","balance_number":1,"balance_date":"2026-12-22","balance_saved_at":"2026-12-23T12:00:00Z","balance_is_old":false,"reserve":"100","committed":"780","commitment_count":3,"paid_not_in_balance":"0","available":"120","missing":[],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> check_with_records {"commitment_id":"obl-1","amount":"700"}
{"verdict":"fits","fits":true,"unit":"USD","amount":"700","missing":[],"after_payment":"200","shortfall":"0","commitment":{"commitment_id":"obl-1","revision":1,"unit":"USD","amount":"700","due":"2027-01-05","category":"promise","status":"open","label":"Rent"},"other_commitments_covered":true,"available_afterwards":"120","now":{"unit":"USD","balance":"1000","balance_number":1,"balance_date":"2026-12-22","balance_saved_at":"2026-12-23T12:00:00Z","balance_is_old":false,"reserve":"100","committed":"780","commitment_count":3,"paid_not_in_balance":"0","available":"120","missing":[],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> check_with_records {"commitment_id":"obl-1","amount":"901"}
{"verdict":"does_not_fit","fits":false,"unit":"USD","amount":"901","missing":[],"after_payment":"-1","shortfall":"1","commitment":{"commitment_id":"obl-1","revision":1,"unit":"USD","amount":"700","due":"2027-01-05","category":"promise","status":"open","label":"Rent"},"other_commitments_covered":false,"available_afterwards":"-81","now":{"unit":"USD","balance":"1000","balance_number":1,"balance_date":"2026-12-22","balance_saved_at":"2026-12-23T12:00:00Z","balance_is_old":false,"reserve":"100","committed":"780","commitment_count":3,"paid_not_in_balance":"0","available":"120","missing":[],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> check_with_records {"commitment_id":"obl-1","amount":"850"}
{"verdict":"does_not_fit","fits":false,"unit":"USD","amount":"850","missing":[],"after_payment":"-30","shortfall":"30","commitment":{"commitment_id":"obl-1","revision":1,"unit":"USD","amount":"700","due":"2027-01-05","category":"promise","status":"open","label":"Rent"},"other_commitments_covered":false,"available_afterwards":"-30","now":{"unit":"USD","balance":"1000","balance_number":1,"balance_date":"2026-12-22","balance_saved_at":"2026-12-23T12:00:00Z","balance_is_old":false,"reserve":"100","committed":"780","commitment_count":3,"paid_not_in_balance":"0","available":"120","missing":[],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> check_with_records {"commitment_id":"obl-3","amount":"1"}
{"error":"commitment_closed","problems":[{"field":"commitment_id","code":"commitment_closed","message":"This commitment is settled or cancelled."}],"commitments":[{"commitment_id":"obl-3","revision":3,"amount":"20","due":"2026-12-01","category":"promise","status":"cancelled","label":null}],"now":{"unit":"USD","balance":"1000","balance_number":1,"balance_date":"2026-12-22","balance_saved_at":"2026-12-23T12:00:00Z","balance_is_old":false,"reserve":"100","committed":"780","commitment_count":3,"paid_not_in_balance":"0","available":"120","missing":[],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> check_with_records {"commitment_id":"obl-1","unit":"EUR","amount":"1"}
{"error":"mixed_units","problems":[{"field":"unit","code":"mixed_units","message":"The commitment is in another currency."}],"commitments":[{"commitment_id":"obl-1","revision":1,"amount":"700","due":"2027-01-05","category":"promise","status":"open","label":"Rent"}],"now":{"unit":"USD","balance":"1000","balance_number":1,"balance_date":"2026-12-22","balance_saved_at":"2026-12-23T12:00:00Z","balance_is_old":false,"reserve":"100","committed":"780","commitment_count":3,"paid_not_in_balance":"0","available":"120","missing":[],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> check_with_records {"amount":"1"}
{"error":"missing","problems":[{"field":"unit","code":"missing","message":"This is missing. Ask the user for it; do not assume a value."}]}

> list_checks {"limit":1}
{"checks":[{"at":"2026-12-23T12:00:00Z","unit":"USD","amount":"850","verdict":"does_not_fit","commitment_id":"obl-1","missing":[],"balance":"1000","reserve":"100","committed":"780","available":"120","after":"-30"}]}

> list_checks {}
{"checks":[{"at":"2026-12-23T12:00:00Z","unit":"USD","amount":"850","verdict":"does_not_fit","commitment_id":"obl-1","missing":[],"balance":"1000","reserve":"100","committed":"780","available":"120","after":"-30"},{"at":"2026-12-23T12:00:00Z","unit":"USD","amount":"901","verdict":"does_not_fit","commitment_id":"obl-1","missing":[],"balance":"1000","reserve":"100","committed":"780","available":"120","after":"-81"},{"at":"2026-12-23T12:00:00Z","unit":"USD","amount":"700","verdict":"fits","commitment_id":"obl-1","missing":[],"balance":"1000","reserve":"100","committed":"780","available":"120","after":"120"},{"at":"2026-12-23T12:00:00Z","unit":"USD","amount":"120.01","verdict":"does_not_fit","commitment_id":null,"missing":[],"balance":"1000","reserve":"100","committed":"780","available":"120","after":"-0.01"},{"at":"2026-12-23T12:00:00Z","unit":"USD","amount":"120","verdict":"fits","commitment_id":null,"missing":[],"balance":"1000","reserve":"100","committed":"780","available":"120","after":"0"},{"at":"2026-12-23T12:00:00Z","unit":"USD","amount":"5","verdict":"unknown","commitment_id":null,"missing":["balance","reserve"],"balance":null,"reserve":null,"committed":"780","available":null,"after":null}]}

> record_payment {"commitment_id":"obl-1","amount":"700"}
{"error":"balance_number_missing","problems":[{"field":"balance_number","code":"balance_number_missing","message":"A balance is already saved, see below. Send its balance_number. For a payment, also ask the user whether that balance already contains it, and send in_balance."}],"now":{"unit":"USD","balance":"1000","balance_number":1,"balance_date":"2026-12-22","balance_saved_at":"2026-12-23T12:00:00Z","balance_is_old":false,"reserve":"100","committed":"780","commitment_count":3,"paid_not_in_balance":"0","available":"120","missing":[],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> record_payment {"commitment_id":"obl-1","amount":"700","balance_number":1}
{"error":"in_balance_required","problems":[{"field":"in_balance","code":"in_balance_required","message":"Ask the user whether the saved balance already contains this payment: \"yes\", \"no\" or \"unknown\"."}],"now":{"unit":"USD","balance":"1000","balance_number":1,"balance_date":"2026-12-22","balance_saved_at":"2026-12-23T12:00:00Z","balance_is_old":false,"reserve":"100","committed":"780","commitment_count":3,"paid_not_in_balance":"0","available":"120","missing":[],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> record_payment {"commitment_id":"obl-1","amount":"200","date":"2026-12-23","request_key":"first-pay","in_balance":"no","balance_number":1}
{"repeated":false,"payment":{"payment_id":"pay-1","amount":"200","date":"2026-12-23","recorded_at":"2026-12-23T12:00:00Z","commitment_id":"obl-1","in_balance":"no","status":"recorded"},"conflict":null,"commitment":{"commitment_id":"obl-1","revision":2,"unit":"USD","amount":"500","due":"2027-01-05","category":"promise","status":"open","label":"Rent"},"now":{"unit":"USD","balance":"1000","balance_number":1,"balance_date":"2026-12-22","balance_saved_at":"2026-12-23T12:00:00Z","balance_is_old":false,"reserve":"100","committed":"580","commitment_count":3,"paid_not_in_balance":"200","available":"120","missing":[],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> record_payment {"commitment_id":"obl-1","amount":"200","date":"2026-12-23","request_key":"first-pay","in_balance":"no","balance_number":1}
{"repeated":true,"payment":{"payment_id":"pay-1","amount":"200","date":"2026-12-23","recorded_at":"2026-12-23T12:00:00Z","commitment_id":"obl-1","in_balance":"no","status":"recorded"},"conflict":null,"commitment":{"commitment_id":"obl-1","revision":2,"unit":"USD","amount":"500","due":"2027-01-05","category":"promise","status":"open","label":"Rent"},"now":{"unit":"USD","balance":"1000","balance_number":1,"balance_date":"2026-12-22","balance_saved_at":"2026-12-23T12:00:00Z","balance_is_old":false,"reserve":"100","committed":"580","commitment_count":3,"paid_not_in_balance":"200","available":"120","missing":[],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> record_payment {"commitment_id":"obl-1","amount":"200","in_balance":"no","balance_number":1}
{"error":"possible_repeat","problems":[{"field":"separate","code":"possible_repeat","message":"The same was saved a moment ago, see below, and nothing was saved again. If the user means another one, send separate true."}],"payments":[{"payment_id":"pay-1","amount":"200","date":"2026-12-23","recorded_at":"2026-12-23T12:00:00Z","commitment_id":"obl-1","in_balance":"no","status":"recorded"}],"now":{"unit":"USD","balance":"1000","balance_number":1,"balance_date":"2026-12-22","balance_saved_at":"2026-12-23T12:00:00Z","balance_is_old":false,"reserve":"100","committed":"580","commitment_count":3,"paid_not_in_balance":"200","available":"120","missing":[],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> record_payment {"commitment_id":"obl-1","amount":"500","in_balance":"unknown","balance_number":1}
{"repeated":false,"payment":{"payment_id":"pay-2","amount":"500","date":null,"recorded_at":"2026-12-23T12:00:00Z","commitment_id":"obl-1","in_balance":"unknown","status":"recorded"},"conflict":null,"commitment":{"commitment_id":"obl-1","revision":3,"unit":"USD","amount":"0","due":"2027-01-05","category":"promise","status":"settled","label":"Rent"},"now":{"unit":"USD","balance":"1000","balance_number":1,"balance_date":"2026-12-22","balance_saved_at":"2026-12-23T12:00:00Z","balance_is_old":false,"reserve":"100","committed":"80","commitment_count":2,"paid_not_in_balance":"700","available":"120","available_at_most":"620","missing":[],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> record_payment {"commitment_id":"obl-1","amount":"10","in_balance":"no","balance_number":1}
{"repeated":false,"payment":{"payment_id":"pay-3","amount":"10","date":null,"recorded_at":"2026-12-23T12:00:00Z","commitment_id":"obl-1","in_balance":"no","status":"recorded"},"conflict":"already_settled","commitment":{"commitment_id":"obl-1","revision":3,"unit":"USD","amount":"0","due":"2027-01-05","category":"promise","status":"settled","label":"Rent"},"now":{"unit":"USD","balance":"1000","balance_number":1,"balance_date":"2026-12-22","balance_saved_at":"2026-12-23T12:00:00Z","balance_is_old":false,"reserve":"100","committed":"80","commitment_count":2,"paid_not_in_balance":"710","available":"110","available_at_most":"610","missing":[],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> check_with_records {"unit":"USD","amount":"300"}
{"verdict":"unclear","fits":null,"unit":"USD","amount":"300","missing":[],"after_payment":"-190","shortfall":"190","now":{"unit":"USD","balance":"1000","balance_number":1,"balance_date":"2026-12-22","balance_saved_at":"2026-12-23T12:00:00Z","balance_is_old":false,"reserve":"100","committed":"80","commitment_count":2,"paid_not_in_balance":"710","available":"110","available_at_most":"610","missing":[],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> check_with_records {"commitment_id":"obl-4","amount":"300"}
{"verdict":"unclear","fits":null,"unit":"USD","amount":"300","missing":[],"after_payment":"-110","shortfall":"110","commitment":{"commitment_id":"obl-4","revision":1,"unit":"USD","amount":"30","due":"2026-12-28","category":"promise","status":"open","label":null},"other_commitments_covered":null,"available_afterwards":"-160","now":{"unit":"USD","balance":"1000","balance_number":1,"balance_date":"2026-12-22","balance_saved_at":"2026-12-23T12:00:00Z","balance_is_old":false,"reserve":"100","committed":"80","commitment_count":2,"paid_not_in_balance":"710","available":"110","available_at_most":"610","missing":[],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> check_with_records {"unit":"GBP","amount":"3"}
{"verdict":"unknown","fits":null,"unit":"GBP","amount":"3","missing":["balance","reserve"]}

> list_checks {"limit":2}
{"checks":[{"at":"2026-12-23T12:00:00Z","unit":"GBP","amount":"3","verdict":"unknown","commitment_id":null,"missing":["balance","reserve"],"balance":null,"reserve":null,"committed":null,"available":null,"after":null},{"at":"2026-12-23T12:00:00Z","unit":"USD","amount":"300","verdict":"unclear","commitment_id":"obl-4","missing":[],"balance":"1000","reserve":"100","committed":"80","available":"110","after":"-160"}]}

> get_overview {}
{"saved":true,"positions":[{"unit":"USD","balance":"1000","balance_number":1,"balance_date":"2026-12-22","balance_saved_at":"2026-12-23T12:00:00Z","balance_is_old":false,"reserve":"100","committed":"80","commitment_count":2,"paid_not_in_balance":"710","available":"110","available_at_most":"610","missing":[],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z","schedule":{"overdue":"0","due_in_days_0_to_7":"30","due_in_days_8_to_30":"0","due_after_day_30":"0","without_due_date":"50"}}]}

> set_commitment_status {"commitment_id":"obl-1","revision":3,"status":"open"}
{"error":"undo_a_payment","problems":[{"field":"status","code":"undo_a_payment","message":"This commitment was settled by a payment. To open it again, find that payment with list_payments and this commitment_id, then use undo_payment."}],"commitments":[{"commitment_id":"obl-1","revision":3,"amount":"0","due":"2027-01-05","category":"promise","status":"settled","label":"Rent"}],"now":{"unit":"USD","balance":"1000","balance_number":1,"balance_date":"2026-12-22","balance_saved_at":"2026-12-23T12:00:00Z","balance_is_old":false,"reserve":"100","committed":"80","commitment_count":2,"paid_not_in_balance":"710","available":"110","available_at_most":"610","missing":[],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> undo_payment {}
{"error":"missing","problems":[{"field":"payment_id","code":"missing","message":"This is missing. Find the payment with list_payments, and ask the user which one is meant."}]}

> undo_payment {"payment_id":"pay-3"}
{"repeated":false,"payment":{"payment_id":"pay-3","amount":"10","date":null,"recorded_at":"2026-12-23T12:00:00Z","commitment_id":"obl-1","in_balance":"no","status":"undone"},"balance_needed":false,"commitment":{"commitment_id":"obl-1","revision":3,"unit":"USD","amount":"0","due":"2027-01-05","category":"promise","status":"settled","label":"Rent"},"now":{"unit":"USD","balance":"1000","balance_number":1,"balance_date":"2026-12-22","balance_saved_at":"2026-12-23T12:00:00Z","balance_is_old":false,"reserve":"100","committed":"80","commitment_count":2,"paid_not_in_balance":"700","available":"120","available_at_most":"620","missing":[],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> undo_payment {"payment_id":"pay-3"}
{"repeated":true,"payment":{"payment_id":"pay-3","amount":"10","date":null,"recorded_at":"2026-12-23T12:00:00Z","commitment_id":"obl-1","in_balance":"no","status":"undone"},"balance_needed":false,"commitment":{"commitment_id":"obl-1","revision":3,"unit":"USD","amount":"0","due":"2027-01-05","category":"promise","status":"settled","label":"Rent"},"now":{"unit":"USD","balance":"1000","balance_number":1,"balance_date":"2026-12-22","balance_saved_at":"2026-12-23T12:00:00Z","balance_is_old":false,"reserve":"100","committed":"80","commitment_count":2,"paid_not_in_balance":"700","available":"120","available_at_most":"620","missing":[],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> record_payment {"commitment_id":"obl-1","amount":"10","in_balance":"no","balance_number":1,"date":"2026-12-29"}
{"error":"future_date","problems":[{"field":"date","code":"future_date","message":"This date has not come yet. Send today or an earlier day. A payment still to be made is a commitment."}]}

> list_payments {}
{"total":2,"more":0,"payments":[{"payment_id":"pay-2","amount":"500","date":null,"recorded_at":"2026-12-23T12:00:00Z","commitment_id":"obl-1","in_balance":"unknown","status":"recorded","unit":"USD","label":"Rent","balance_saved":true},{"payment_id":"pay-1","amount":"200","date":"2026-12-23","recorded_at":"2026-12-23T12:00:00Z","commitment_id":"obl-1","in_balance":"no","status":"recorded","unit":"USD","label":"Rent","balance_saved":true}]}

> list_payments {"status":"undone"}
{"total":1,"more":0,"payments":[{"payment_id":"pay-3","amount":"10","date":null,"recorded_at":"2026-12-23T12:00:00Z","commitment_id":"obl-1","in_balance":"no","status":"undone","unit":"USD","label":"Rent","balance_saved":true}]}

> list_payments {"status":"all","commitment_id":"obl-1"}
{"total":3,"more":0,"payments":[{"payment_id":"pay-3","amount":"10","date":null,"recorded_at":"2026-12-23T12:00:00Z","commitment_id":"obl-1","in_balance":"no","status":"undone","unit":"USD","label":"Rent","balance_saved":true},{"payment_id":"pay-2","amount":"500","date":null,"recorded_at":"2026-12-23T12:00:00Z","commitment_id":"obl-1","in_balance":"unknown","status":"recorded","unit":"USD","label":"Rent","balance_saved":true},{"payment_id":"pay-1","amount":"200","date":"2026-12-23","recorded_at":"2026-12-23T12:00:00Z","commitment_id":"obl-1","in_balance":"no","status":"recorded","unit":"USD","label":"Rent","balance_saved":true}]}

> record_payment {"commitment_id":"obl-1","amount":"200","date":"2026-12-23","in_balance":"no","balance_number":1}
{"error":"possible_repeat","problems":[{"field":"separate","code":"possible_repeat","message":"A payment with the same commitment, amount and day is already recorded, see below. It may have been entered through another AI app or in an earlier session. Nothing was saved now. Ask the user whether this is a second payment. Only if it is, send separate true."}],"payments":[{"payment_id":"pay-1","amount":"200","date":"2026-12-23","recorded_at":"2026-12-23T12:00:00Z"}]}

> set_balance {"unit":"USD","amount":"300","balance_number":1}
{"error":"payments_not_placed","problems":[{"field":"payments","code":"payments_not_placed","message":"Say for each payment listed below whether the new balance already contains it: \"yes\", \"no\" or \"unknown\". Ask the user."}],"payments":[{"payment_id":"pay-1","amount":"200","date":"2026-12-23","recorded_at":"2026-12-23T12:00:00Z","commitment_id":"obl-1","in_balance":"no","status":"recorded"},{"payment_id":"pay-2","amount":"500","date":null,"recorded_at":"2026-12-23T12:00:00Z","commitment_id":"obl-1","in_balance":"unknown","status":"recorded"}],"now":{"unit":"USD","balance":"1000","balance_number":1,"balance_date":"2026-12-22","balance_saved_at":"2026-12-23T12:00:00Z","balance_is_old":false,"reserve":"100","committed":"80","commitment_count":2,"paid_not_in_balance":"700","available":"120","available_at_most":"620","missing":[],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> set_balance {"unit":"USD","amount":"300","balance_number":1,"date":"2026-12-21","payments":[{"payment_id":"pay-2","in_balance":"yes"},{"payment_id":"pay-1","in_balance":"yes"}]}
{"error":"balance_older_than_payment","problems":[{"field":"date","code":"balance_older_than_payment","message":"The balance is from before a payment that it is said to contain. Check both dates with the user. If an earlier answer about a payment was wrong, send correction true and place every payment again."}],"payments":[{"payment_id":"pay-1","amount":"200","date":"2026-12-23","recorded_at":"2026-12-23T12:00:00Z","commitment_id":"obl-1","in_balance":"no","status":"recorded"},{"payment_id":"pay-2","amount":"500","date":null,"recorded_at":"2026-12-23T12:00:00Z","commitment_id":"obl-1","in_balance":"unknown","status":"recorded"}],"now":{"unit":"USD","balance":"1000","balance_number":1,"balance_date":"2026-12-22","balance_saved_at":"2026-12-23T12:00:00Z","balance_is_old":false,"reserve":"100","committed":"80","commitment_count":2,"paid_not_in_balance":"700","available":"120","available_at_most":"620","missing":[],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> set_balance {"unit":"USD","amount":"300","balance_number":1,"date":"2026-12-23","payments":[{"payment_id":"pay-2","in_balance":"yes"},{"payment_id":"pay-1","in_balance":"yes"}]}
{"repeated":false,"now":{"unit":"USD","balance":"300","balance_number":2,"balance_date":"2026-12-23","balance_saved_at":"2026-12-23T12:00:00Z","balance_is_old":false,"reserve":"100","committed":"80","commitment_count":2,"paid_not_in_balance":"0","available":"120","missing":[],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> set_balance {"unit":"USD","amount":"310","balance_number":2,"date":"2026-12-23"}
{"error":"confirm_included","problems":[{"field":"still_included","code":"confirm_included","message":"Payments listed below were part of the old balance. Ask the user whether the new balance is from after them, then send still_included true."}],"payments":[{"payment_id":"pay-1","amount":"200","date":"2026-12-23","recorded_at":"2026-12-23T12:00:00Z","commitment_id":"obl-1","in_balance":"yes","status":"recorded"},{"payment_id":"pay-2","amount":"500","date":null,"recorded_at":"2026-12-23T12:00:00Z","commitment_id":"obl-1","in_balance":"yes","status":"recorded"}],"now":{"unit":"USD","balance":"300","balance_number":2,"balance_date":"2026-12-23","balance_saved_at":"2026-12-23T12:00:00Z","balance_is_old":false,"reserve":"100","committed":"80","commitment_count":2,"paid_not_in_balance":"0","available":"120","missing":[],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> set_balance {"unit":"USD","amount":"310","balance_number":2,"payments":[{"payment_id":"pay-1","in_balance":"no"}]}
{"error":"correction_required","problems":[{"field":"payments","code":"correction_required","message":"These payments were already part of the balance. Only if the user says that this was wrong: send correction true and place every payment again."}],"payments":[{"payment_id":"pay-1","amount":"200","date":"2026-12-23","recorded_at":"2026-12-23T12:00:00Z","commitment_id":"obl-1","in_balance":"yes","status":"recorded"}],"now":{"unit":"USD","balance":"300","balance_number":2,"balance_date":"2026-12-23","balance_saved_at":"2026-12-23T12:00:00Z","balance_is_old":false,"reserve":"100","committed":"80","commitment_count":2,"paid_not_in_balance":"0","available":"120","missing":[],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> undo_payment {"payment_id":"pay-1"}
{"repeated":false,"payment":{"payment_id":"pay-1","amount":"200","date":"2026-12-23","recorded_at":"2026-12-23T12:00:00Z","commitment_id":"obl-1","in_balance":"yes","status":"undone"},"balance_needed":true,"commitment":{"commitment_id":"obl-1","revision":4,"unit":"USD","amount":"200","due":"2027-01-05","category":"promise","status":"open","label":"Rent"},"now":{"unit":"USD","balance":"300","balance_number":2,"balance_date":"2026-12-23","balance_saved_at":"2026-12-23T12:00:00Z","balance_is_old":false,"reserve":"100","committed":"280","commitment_count":3,"paid_not_in_balance":"0","available":"-80","missing":[],"balance_needed":true,"as_of":"2026-12-23T12:00:00Z"}}

> record_payment {"commitment_id":"obl-1","amount":"200","date":"2026-12-23","request_key":"first-pay","in_balance":"no","balance_number":1}
{"repeated":true,"payment":{"payment_id":"pay-1","amount":"200","date":"2026-12-23","recorded_at":"2026-12-23T12:00:00Z","commitment_id":"obl-1","in_balance":"yes","status":"undone"},"conflict":null,"commitment":{"commitment_id":"obl-1","revision":4,"unit":"USD","amount":"200","due":"2027-01-05","category":"promise","status":"open","label":"Rent"},"now":{"unit":"USD","balance":"300","balance_number":2,"balance_date":"2026-12-23","balance_saved_at":"2026-12-23T12:00:00Z","balance_is_old":false,"reserve":"100","committed":"280","commitment_count":3,"paid_not_in_balance":"0","available":"-80","missing":[],"balance_needed":true,"as_of":"2026-12-23T12:00:00Z"}}

> set_reserve {"unit":"USD","remove":true}
{"now":{"unit":"USD","balance":"300","balance_number":2,"balance_date":"2026-12-23","balance_saved_at":"2026-12-23T12:00:00Z","balance_is_old":false,"reserve":null,"committed":"280","commitment_count":3,"paid_not_in_balance":"0","available":null,"missing":["reserve"],"balance_needed":true,"as_of":"2026-12-23T12:00:00Z"}}

> get_overview {}
{"saved":true,"positions":[{"unit":"USD","balance":"300","balance_number":2,"balance_date":"2026-12-23","balance_saved_at":"2026-12-23T12:00:00Z","balance_is_old":false,"reserve":null,"committed":"280","commitment_count":3,"paid_not_in_balance":"0","available":null,"missing":["reserve"],"balance_needed":true,"as_of":"2026-12-23T12:00:00Z","schedule":{"overdue":"0","due_in_days_0_to_7":"30","due_in_days_8_to_30":"200","due_after_day_30":"0","without_due_date":"50"}}]}

> export_records {}
{"file":"<folder>/w/exports/tenorlock-records-2026-12-23-12-00-00.json","commitments":{"open":3,"settled":0,"cancelled":1},"payments":{"recorded":1,"voided":2},"units":["USD"]}

> import_records {"path":"<folder>/w/exports/tenorlock-records-2026-12-23-12-00-00.json"}
{"error":"workspace_not_empty","problems":[{"field":"input","code":"workspace_not_empty","message":"A records file can only be opened while nothing is saved here. Nothing was changed."}]}

> import_records {"path":"<folder>/nothing.json"}
{"error":"file_unreadable","problems":[{"field":"path","code":"file_unreadable","message":"The file could not be read."}]}

> import_records {"path":"<folder>"}
{"error":"not_a_file","problems":[{"field":"path","code":"not_a_file","message":"This is not an ordinary file. Ask the user for the path of the records file."}]}

> import_records {"path":"<folder>/cut.json"}
{"error":"file_refused","problems":[{"field":"path","code":"file_refused","message":"The file was not opened, and nothing was saved. It is damaged, incomplete or not a records file. Ask the user for another copy."}],"reason":"not_json","place":null,"names":[]}

> import_records {"path":"<folder>/newer.json"}
{"error":"file_refused","problems":[{"field":"path","code":"file_refused","message":"The file was not opened, and nothing was saved. It was made by a newer version of TENORLOCK. Tell the user that this package needs an update first. Reason: newer_version, at version."}],"reason":"newer_version","place":"version","names":[]}

> import_records {"path":"<folder>/holds.json"}
{"error":"file_refused","problems":[{"field":"path","code":"file_refused","message":"The file was not opened, and nothing was saved. It contains something this program cannot use yet, and leaving it out could show the wrong amount. Found: money on hold, budgets."}],"reason":"unsupported","place":null,"names":["holds","budgets"]}

> import_records {"path":"<folder>/field.json"}
{"error":"file_refused","problems":[{"field":"path","code":"file_refused","message":"The file was not opened, and nothing was saved. It contains something that is not valid. Do not repair or change the file. Ask the user for another copy, or to save the file again with the program that made it. Reason: unknown_field, at more."}],"reason":"unknown_field","place":"more","names":[]}

> import_records {"path":"<folder>/w/exports/tenorlock-records-2026-12-23-12-00-00.json"}
{"commitments":{"open":3,"settled":0,"cancelled":1},"payments":{"recorded":1,"voided":2},"positions":[{"unit":"USD","balance":"300","balance_number":1,"balance_date":"2026-12-23","balance_saved_at":"2026-12-23T12:00:00Z","balance_is_old":false,"reserve":null,"committed":"280","commitment_count":3,"paid_not_in_balance":"0","available":null,"missing":["reserve"],"balance_needed":true,"as_of":"2026-12-23T12:00:00Z"}]}

> records_info {}
{"saved":true,"file":"<folder>/w/workspace.db","workspace_id":"wsp-1","created_at":"2026-12-23T12:00:00Z","format":1,"units":["USD"],"commitments":4,"payments":3,"checks":9,"backups":[]}

> import_records {"path":"<folder>/time.json"}
{"commitments":{"open":3,"settled":0,"cancelled":1},"payments":{"recorded":1,"voided":2},"positions":[{"unit":"USD","balance":"300","balance_number":1,"balance_date":"2026-12-23","balance_saved_at":"2026-12-23T12:00:00Z","balance_is_old":false,"reserve":null,"committed":"280","commitment_count":3,"paid_not_in_balance":"0","available":null,"missing":["reserve"],"balance_needed":true,"as_of":"2026-12-23T12:00:00Z"}]}

> list_commitments {}
{"total":3,"more":0,"commitments":[{"commitment_id":"obl-4","revision":1,"unit":"USD","amount":"30","due":"2026-12-28","category":"promise","status":"open","label":null},{"commitment_id":"obl-1","revision":4,"unit":"USD","amount":"200","due":"2027-01-05T10:00:00Z","category":"promise","status":"open","label":"Rent"},{"commitment_id":"obl-2","revision":3,"unit":"USD","amount":"50","due":null,"category":"debt","status":"open","label":null}]}

> list_checks {}
{"checks":[]}

> export_records {}
{"file":"<folder>/w/exports/tenorlock-records-2026-12-23-12-00-00.json","commitments":{"open":3,"settled":0,"cancelled":1},"payments":{"recorded":1,"voided":2},"units":["USD"]}

> export_records {}
{"error":"export_failed","problems":[{"field":"input","code":"export_failed","message":"The records could not be written as a file. No file was written. Reason: invalid_label, at commitments[0].label."}],"reason":"invalid_label","place":"commitments[0].label","names":[]}

> set_reserve {"unit":"USD","amount":"1"}
{"now":{"unit":"USD","balance":null,"balance_number":null,"balance_date":null,"balance_saved_at":null,"balance_is_old":null,"reserve":"1","committed":"0","commitment_count":0,"paid_not_in_balance":"0","available":null,"missing":["balance"],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> get_overview {}
{"saved":true,"positions":[{"unit":"USD","balance":null,"balance_number":null,"balance_date":null,"balance_saved_at":null,"balance_is_old":null,"reserve":"1","committed":"0","commitment_count":0,"paid_not_in_balance":"0","available":null,"missing":["balance"],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z","schedule":{"overdue":"0","due_in_days_0_to_7":"0","due_in_days_8_to_30":"0","due_after_day_30":"0","without_due_date":"0"}}]}

> record_payment {"unit":"USD","amount":"1"}
{"repeated":false,"payment":{"payment_id":"pay-4","amount":"1","date":null,"recorded_at":"2026-12-23T12:00:00Z","commitment_id":null,"in_balance":"no","status":"recorded"},"conflict":null,"now":{"unit":"USD","balance":null,"balance_number":null,"balance_date":null,"balance_saved_at":null,"balance_is_old":null,"reserve":"1","committed":"0","commitment_count":0,"paid_not_in_balance":"1","available":null,"missing":["balance"],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> list_payments {"skip":5}
{"total":1,"more":0,"payments":[]}

> add_commitment {"unit":"USD","amount":"1"}
{"repeated":false,"commitment":{"commitment_id":"obl-5","revision":1,"unit":"USD","amount":"1","due":null,"category":"promise","status":"open","label":null},"now":{"unit":"USD","balance":null,"balance_number":null,"balance_date":null,"balance_saved_at":null,"balance_is_old":null,"reserve":"1","committed":"1","commitment_count":1,"paid_not_in_balance":"1","available":null,"missing":["balance"],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> export_records {}
{"file":"<folder>/w/exports/tenorlock-records-2026-12-23-12-00-00.json","commitments":{"open":1,"settled":0,"cancelled":0},"payments":{"recorded":1,"voided":0},"units":["USD"]}

> record_payment {"unit":"USD","amount":"1","in_balance":"yes"}
{"error":"no_balance","problems":[{"field":"in_balance","code":"no_balance","message":"No balance is saved yet, so it cannot contain the payment. Leave in_balance out."}],"now":{"unit":"USD","balance":null,"balance_number":null,"balance_date":null,"balance_saved_at":null,"balance_is_old":null,"reserve":null,"committed":"0","commitment_count":0,"paid_not_in_balance":"0","available":null,"missing":["balance","reserve"],"balance_needed":false,"as_of":"2026-12-23T12:00:00Z"}}

> records_info {}
{"saved":true,"file":"<folder>/w/workspace.db","workspace_id":"wsp-2","created_at":"2026-12-23T12:00:00Z","format":1,"units":[],"commitments":0,"payments":0,"checks":0,"backups":[]}

> export_records {}
{"file":"<folder>/w/exports/tenorlock-records-2026-12-23-12-00-00.json","commitments":{"open":0,"settled":0,"cancelled":0},"payments":{"recorded":0,"voided":0},"units":[]}

> get_overview {}
{"saved":false,"positions":[]}

> record_payment {"commitment_id":"obl-4","amount":"30","in_balance":"no","balance_number":2}
{"repeated":false,"payment":{"payment_id":"pay-5","amount":"30","date":null,"recorded_at":"2026-12-23T12:00:00Z","commitment_id":"obl-4","in_balance":"no","status":"recorded"},"conflict":"other_hold","commitment":{"commitment_id":"obl-4","revision":2,"unit":"USD","amount":"0","due":"2026-12-28","category":"promise","status":"settled","label":null},"now":{"unit":"USD","balance":"300","balance_number":2,"balance_date":"2026-12-23","balance_saved_at":"2026-12-23T12:00:00Z","balance_is_old":false,"reserve":null,"committed":"250","commitment_count":2,"paid_not_in_balance":"30","held":"5","available":null,"missing":["reserve"],"balance_needed":true,"as_of":"2026-12-23T12:00:00Z"}}

> set_commitment_status {"commitment_id":"obl-4","revision":2,"status":"cancelled"}
{"error":"invalid_transition","problems":[{"field":"status","code":"invalid_transition","message":"The commitment is already in this state."}],"commitments":[{"commitment_id":"obl-4","revision":2,"amount":"0","due":"2026-12-28","category":"promise","status":"settled","label":null}],"now":{"unit":"USD","balance":"300","balance_number":2,"balance_date":"2026-12-23","balance_saved_at":"2026-12-23T12:00:00Z","balance_is_old":false,"reserve":null,"committed":"250","commitment_count":2,"paid_not_in_balance":"30","held":"5","available":null,"missing":["reserve"],"balance_needed":true,"as_of":"2026-12-23T12:00:00Z"}}

> export_records {}
{"error":"export_unsupported","problems":[{"field":"input","code":"export_unsupported","message":"Something saved here has no place in a records file. No file was written. Reason: unsupported, money on hold."}],"reason":"unsupported","place":null,"names":["holds"]}

> get_overview {}
{"saved":true,"positions":[{"unit":"USD","balance":"300","balance_number":2,"balance_date":"2026-12-23","balance_saved_at":"2026-12-23T12:00:00Z","balance_is_old":true,"reserve":"1","committed":"250","commitment_count":2,"paid_not_in_balance":"30","available":"19","missing":[],"balance_needed":true,"as_of":"2027-01-01T12:00:00Z","schedule":{"overdue":"0","due_in_days_0_to_7":"200","due_in_days_8_to_30":"0","due_after_day_30":"0","without_due_date":"50"}}]}

> add_commitment {}
{"error":"missing","problems":[{"field":"unit","code":"missing","message":"This is missing. Ask the user for it; do not assume a value."},{"field":"amount","code":"missing","message":"This is missing. Ask the user for it; do not assume a value."}]}

> add_commitment {"unit":"U$","amount":"1,5","due":"2027-02-30","label":"","category":"gift","colour":"red"}
{"error":"invalid_unit","problems":[{"field":"unit","code":"invalid_unit","message":"Send a code of 1 to 10 letters or digits that starts with a letter, such as \"USD\"."},{"field":"amount","code":"ambiguous_separator","message":"Use digits and one dot only, without thousands separators."},{"field":"due","code":"invalid_date","message":"Send a real date as YYYY-MM-DD, or leave it out if it is unknown."},{"field":"category","code":"invalid_choice","message":"Send one of the values listed for this field."},{"field":"input","code":"unknown_field","message":"This tool does not know this field. Nothing was saved."}]}

> list_commitments {"skip":101}
{"total":102,"more":0,"commitments":[{"commitment_id":"obl-6","revision":1,"unit":"USD","amount":"1","due":null,"category":"promise","status":"open","label":null}]}

> list_commitments {"skip":200}
{"total":102,"more":0,"commitments":[]}

> list_payments {"skip":200}
{"total":0,"more":0,"payments":[]}
