# Changelog

## 0.6.0
Commitments that come again, such as rent.

- New tool `set_repeat`: save something that is due every month, every 3 or 6 months or every year, once. It can be changed from a month on, ended and continued, also from a later month. It pays nothing and sends no reminder.
- A monthly entry is subtracted from 7 days before its due date, the others from 30 days before. Until then, answers name it as still to come.
- If a payment fits today but money would be missing within 31 days, the answer says both. This holds for `check_with_records`, `hold_funds`, `start_payment`, `try_scenario` and `get_overview`. It assumes that no money comes in and that nothing else is spent. For programs, the same is in the new field `projection`. All earlier fields keep their meaning.
- `record_payment` can record several payments in one step, all or none, for example after some time away.
- `update_commitment` and `set_commitment_status` ask whether you mean one entry of a repeating commitment, or this and every later one.
- If something you save looks like an entry of a repeating commitment, or the other way round, you are asked, so that it does not count twice.
- `check_with_records` names an open commitment of the same amount, as `hold_funds` does. `list_payments` names the due date of an entry of a repeating commitment.
- With a repeating commitment, no payment is checked, held or started while the clock of the computer is more than a day behind the newest entry.
- Records from 0.2.0, 0.4.0 and 0.5.0 open as they are. If you save no repeating commitment, your figures and your records file stay as they were. Some answers say more clearly what to do. **As long as one runs, versions before 0.6.0 refuse the folder and its records files.** You are asked before the first one, and a backup is made. The README says how to update and how to go back.

## 0.5.0
Reading a wallet balance, if you set it up.

- New tool `read_balance`: reads how much ETH or USDG one wallet holds on Robinhood Chain or its test network, and saves it as the balance. It reads only and cannot pay, sign or move anything.
- It is off until `TENORLOCK_NETWORK`, `TENORLOCK_RPC_URL` and `TENORLOCK_WALLET` are set. Without them, the package connects to nothing, as before.
- The operator of the endpoint you choose sees the address, your IP address and the time. TENORLOCK receives nothing.
- A payment by card or from another wallet can be recorded as not paid from this wallet. Nothing of it is then subtracted.
- A failed reading changes no figure. The answer shows the last balance, its age and the reason.
- New tools `compare_payments` and `confirm_match`: compare recorded USDG payments with the USDG transfers out of the wallet, and save the matches you confirm. ETH payments are not compared.
- `export_records` can write a file with only one currency. The file says which others are missing. Versions 0.2.0 and 0.4.0 refuse such a file.
- Records from 0.2.0 and 0.4.0 open as they are. Once a balance was read from a wallet, those versions calculate and save nothing in that currency, and refuse the overview of all currencies and a file of these records. Before you go back to one of them, enter a balance yourself with 0.5.0, for each currency whose balance was read from a wallet.

## 0.4.0
Shared budgets and holds for several agents on one computer, and what-if questions.

- New tools for budgets: `set_budget` and `list_budgets`. A budget is a limit in one currency, in all or for each month.
- New tools for holds: `hold_funds`, `start_payment`, `extend_hold`, `release_hold`, `commit_hold` and `list_holds`. `hold_funds` checks a payment and holds the amount in one step.
- If money is already on hold for a saved commitment, the next agent is asked before it holds more. `start_payment` checks again. It refuses when the commitment is already paid, when another payment for it was started, or when less is owed than is on hold.
- If a payment and something saved have the same amount and label, but no commitment links the two, the agent is told to ask you before it pays.
- A hold counts in every later check with the same records. It does not stop anyone who does not ask here.
- Budgets and holds are entries in your records, not limits on a wallet, card or bank account.
- Commitments, payments and checks can name a budget. The answer says when a budget is exceeded.
- New tool `try_scenario`: try one change, one more payment, or both on a copy of your records. Nothing is saved, and the answer says that it is a what-if.
- The setting `TENORLOCK_AGENT` gives an agent a name that is saved beside its entries.
- Fixed: a payment without a date that was entered again on another day in UTC was saved twice, and the available amount was then too high. You are now asked when both entries may be from the same day. For a payment of a commitment without a date, every day up to 7 days before it was entered counts. For a payment of a commitment with a date each time, days next to each other count too, if less than 20 hours lie between the entries.
- Fixed: when a wrong payment was undone, other payments recorded for the same commitment were not counted in full, and too much was shown as still owed. Now they count, and the answer names them. The same is fixed for a cancelled commitment that is opened again.
- If older records contain such a payment, it is not counted without asking. The agent is told not to pay yet, and to ask you how much is still to be paid. Once that amount is saved with `update_commitment`, every recorded payment counts in full.
- `add_commitment` asks if an open commitment with the same amount, due date and label is already saved, also by another agent. If it was paid in the last 7 days, the answer says so.
- Fixed: when a payment and a new balance were from the same day, but midnight UTC lay between them, you were not asked whether the balance is from after the payment. Now you are.
- Fixed: a balance from the day before a payment without a date was entered was refused, although the payment may have been made earlier. Now you are asked.
- Fixed: in places ahead of UTC, a payment was refused as later than a balance of the same day. Now you are asked whether the balance was read after the payment.
- A payment or a balance whose day had not ended in UTC is shown with both days it can be, such as "2026-12-23 or 2026-12-24".
- A balance that is from before the one it replaces is saved, and the answer says so.
- Fixed: a `request_key` that another agent, an earlier session or a payment of another day had already used was taken for a repeat, and the new entry was not saved. Now you are asked.
- Records from 0.2.0 open as they are. A records file with budgets or holds is refused by 0.2.0 as a whole. It may also refuse a file if budgets or holds were used at some time. As soon as one was saved, 0.2.0 can no longer write a file of these records.

## 0.2.0
Records on your own computer.

- New tools that keep a balance, a reserve, commitments and payments in one file on your computer, and check a payment with them. The file is made when something is saved for the first time.
- Records can be written to a file and opened again on a computer where nothing is saved yet.
- `check_payment` works as before. It saves nothing and never makes the file.
- The file is not encrypted. The README says where it is and how to delete it.
- A check does not keep another agent from planning with the same money.

## 0.1.0
First version.

- One tool, `check_payment`: does one more payment fit, after your open commitments and a reserve?
- It runs on your computer, for AI apps that start local MCP servers. Node.js 22.20 or later.
