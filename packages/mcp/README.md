# TENORLOCK MCP

**Know what your agent can afford before it commits.**

TENORLOCK is a local MCP server that helps AI agents check whether a proposed payment fits within available funds after accounting for existing financial commitments and reserves.

- Runs locally on your computer.
- No financial data transmitted to TENORLOCK.
- Exact decimal arithmetic.

**Your AI app and its provider usually still see what you type and the answer.** This package cannot change that.

**It calculates, and it keeps records if you want that.** It pays nothing, blocks no money and approves nothing, and it gives no advice.

**Several agents can share one budget.** Each agent asks first and puts the amount on hold in the records, so that two agents do not plan with the same money. This works only for agents that ask here.

**The official package is `@tenorlock-dev/mcp`,** published by the npm account `tenorlock-dev`. Packages under any other name are not from us.

The package adds tools to AI apps that support MCP, a common way to connect AI apps to tools. You can use it in three ways:

- **One question with all figures:** `check_payment` calculates with what you type and saves nothing.
- **With your records:** the other tools keep your balance, reserve, commitments, payments, budgets and holds in one file on your computer, so that you do not type them every time.
- **With a wallet, if you set one up:** `read_balance` reads how much ETH or USDG one wallet holds on Robinhood Chain. This is off until you name the network, an endpoint and one public address in the settings of your AI app.

## An example
All figures are made up. Your AI app words the answer in its own way; the sums are the tool's.

**It does not fit**

> **You:** I have 9,000 USD and want to keep 1,000. I have promised 3,200 in 5 days, 1,800 in 12 days and 2,500 in 26 days. Can I agree to pay 1,200 more?
>
> **AI app:** No, you would be 700 USD short. 9,000 minus 7,500 committed minus 1,000 reserve leaves 500 USD available. Of the 7,500 committed, 3,200 falls due within the next 7 days.

**With saved records**

> **You:** Please save this: I have 4,000 USD and keep 500 in reserve. I owe 1,200 rent, due on 30 December 2026, and 340 for insurance, due on 5 January 2027.
>
> **AI app:** Saved. 1,960 USD is available.
>
> **You, some days later:** Can I agree to pay 900?
>
> **AI app:** Yes, 1,060 USD would be left above your reserve. That uses your balance from 23 December.

**Something that comes every month**

This needs saved records. Before the first repeating commitment is saved, you are also asked about older versions, see Updates. That question is left out here.

> **You, on 25 December:** I have 1,500 USD and keep 200 in reserve. My rent is 1,000 every month, next on 4 January. Can I agree to pay 800?
>
> **AI app:** It fits today, with 500 USD left above your reserve. But the rent of 1,000 USD is due in 10 days. After that, 500 USD would be missing, if no money comes in.

**Two agents and one budget**

This needs enough money in the saved records too, with a balance and a reserve.

> **You, in the first AI app:** Set a travel budget of 600 USD a month. Then hold 450 of it for the flight.
>
> **First AI app:** Saved. 450 USD is on hold for 60 minutes, and 150 USD of the budget is left for this month.
>
> **You, in the second AI app:** Can you book a hotel for 200 from the travel budget?
>
> **Second AI app:** Not within the budget. It is 50 USD short, because 450 USD is on hold for the flight.

**What if**

> **You:** What if my balance falls by 20 percent? Could I still pay 300?
>
> **AI app:** No, you would be 100 USD short. Your balance of 4,000 USD would be 3,200, and after 2,500 committed and 500 in reserve, 200 would be available. This is only a what-if. Nothing was changed: with your saved figures 1,000 USD is available.

## Before you start
- An AI app on your computer that can start local MCP servers. AI apps in a browser or on a phone cannot do this.
- Node.js 22.20 or later.

## Install

Choose one way.

**With npx.** Nothing to install first. `npx` downloads the package and may contact the npm registry when it starts. Your AI app runs this command for you:

```
npx -y @tenorlock-dev/mcp@0.6.0
```

**Installed once.** Choose this if the tool should start reliably without the internet:

```
npm install -g @tenorlock-dev/mcp@0.6.0
```

The command is then `tenorlock-mcp`.

## Set up your AI app

**Claude Code.** With `--scope user` it works in all your folders, without it only in the present one.

```
claude mcp add --scope user tenorlock -- npx -y @tenorlock-dev/mcp@0.6.0
```

**Codex**

```
codex mcp add tenorlock -- npx -y @tenorlock-dev/mcp@0.6.0
```

**Claude Desktop,** in `claude_desktop_config.json`, **and Cursor,** in `~/.cursor/mcp.json`

```json
{
  "mcpServers": {
    "tenorlock": {
      "command": "npx",
      "args": ["-y", "@tenorlock-dev/mcp@0.6.0"]
    }
  }
}
```

If the file already lists other servers, add only the `tenorlock` part. Restart the app afterwards.

**VS Code:** open the command palette, choose "MCP: Add Server", then "Command (stdio)", and enter `npx -y @tenorlock-dev/mcp@0.6.0`.

If you installed the package once, use `tenorlock-mcp` in place of `npx` and everything after it. In the settings files, `args` is then `[]`.

**To remove it again:** `claude mcp remove tenorlock` or `codex mcp remove tenorlock`. In the other apps, delete the `tenorlock` entry. If you installed the package, also run `npm uninstall -g @tenorlock-dev/mcp`.

### What we have tried
| | `check_payment` | Saved records |
|---|---|---|
| Claude Code | Tried with version 0.1.0 and made-up figures | Tried with version 0.2.0. Budgets, holds and what-if questions: tried with version 0.4.0 and made-up figures. Repeating commitments: tried with version 0.6.0 on Linux and made-up figures |
| Codex | Tried with version 0.1.0 and made-up figures | Tried with version 0.2.0 and made-up figures |
| Linux | Tried with version 0.4.0 | Tried with version 0.4.0 |
| Node.js 22.20, 24.15 and 26.13 | Tried with version 0.6.0 and made-up figures | Tried with version 0.6.0 and made-up figures |

## More examples
These figures are made up, too.

**It just fits**

> **You:** I have 2,400 EUR and keep 500 in reserve. I still owe 900 and 640. Does a payment of 350 fit?
>
> **AI app:** Yes, with 10 EUR left above your reserve. 2,400 minus 1,540 committed minus 500 reserve leaves 360 EUR available.

**Something is missing**

> **You:** I have 5,000 USD and one open bill of 1,500. Can I pay 800?
>
> **AI app:** Do you want to keep a reserve? If so, how much?
>
> **You:** No reserve.
>
> **AI app:** Then it fits, with 2,700 USD left.

**Already too much committed**

> **You:** I have 2,000 USD, owe 1,700 and want to keep 500. Can I spend 100?
>
> **AI app:** No. Your commitments and reserve are already 200 USD more than you have. With this payment you would be 300 USD short.

## How it calculates

```
Available = Balance - Open commitments - Reserve
Remaining = Available - Proposed payment
```

A payment fits when Remaining is zero or greater.

With saved records, payments that you have made but that have not left your saved balance yet are subtracted too.

## What `check_payment` needs
| Field | What to give |
|---|---|
| `unit` | A short currency code, such as USD. One currency for all amounts; nothing is converted |
| `balance` | What you have now |
| `reserve` | What you want to keep. "0" if you keep none |
| `commitments` | Every amount you have promised or owe and not yet paid, with its due date if you know it |
| `payment` | The new payment you are thinking about |

- **Nothing missing is counted as zero.** The tool refuses to calculate and names what is missing.
- **Due dates are optional.** With a date for every commitment, the answer also shows what is overdue, due in days 0 to 7, due in days 8 to 30, and due later. These periods do not overlap.
- **A date means the end of that day in UTC.** Days are counted as 24 hours from the moment of the check. So a payment due exactly 7 days from today counts in days 8 to 30, and one due exactly 30 days from today counts as later.

**Please do not type** account numbers, card numbers, wallet addresses, passwords, recovery phrases or private keys in the conversation. No tool asks for them. If you want a wallet to be read, its public address belongs in the settings of your AI app only.

## Saved records
| Tool | What it does |
|---|---|
| `set_balance`, `set_reserve` | Save what you have now and what you want to keep |
| `add_commitment`, `update_commitment` | Save something you have promised or owe, or change it |
| `set_repeat` | Save something that comes again every month, every 3 or 6 months or every year, or change or end it |
| `set_commitment_status` | Cancel a commitment, or open a cancelled one again |
| `record_payment`, `undo_payment` | Record a payment you have made, or several at once, or take a wrong entry back |
| `check_with_records` | Check whether one more payment fits, with the saved figures |
| `try_scenario` | Try a change on a copy: "what if?" Nothing is saved |
| `set_budget` | Save a limit for spending, in all or for each month, or change it |
| `hold_funds` | Check whether a payment fits and, if it does, put the amount on hold |
| `start_payment`, `extend_hold`, `release_hold` | Mark the payment of a hold as started, give a hold more time, or end it |
| `commit_hold` | Turn a hold into a commitment |
| `get_overview`, `list_commitments`, `list_payments`, `list_checks`, `list_budgets`, `list_holds` | Show what is saved |
| `export_records`, `import_records` | Save the records as a file, or open such a file |
| `read_balance` | Read the balance of the wallet in the settings, in ETH or USDG, and save it |
| `compare_payments`, `confirm_match` | Show which recorded USDG payments may be which transfers, and save which one you confirmed |
| `records_info` | Show where the records are |

- **A missing balance or reserve gives "unknown",** never zero.
- **A what-if changes nothing.** `try_scenario` answers one question at a time: one more commitment, a commitment paid, cancelled or moved to another date, another reserve, or a higher or lower balance, and whether one more payment would still fit. The answer says that it is a what-if and shows the saved figures beside it. It leaves budgets out, and it is not kept in the list of checks. Income that you only expect is not in your saved figures.
- **After a payment, you are asked whether your saved balance already contains it.** If not, it is subtracted until you save a balance that does. This keeps the same money from being counted twice.
- **The same payment twice:** if a payment for the same commitment, with the same amount, is already recorded and may be from the same day, you are asked before it is recorded again. If you gave no date, every day up to 7 days before you entered the payment counts. **A repeat later than that is not noticed,** so give the date if you know it. If you gave a date each time, days next to each other count as well for a commitment, when less than 20 hours lie between the two entries. For a payment without a commitment, only entries less than 24 hours apart and days it could have been in any time zone count. **A payment entered once with its commitment and once without it is not noticed,** so name the commitment each time.
- **A wrong payment:** `undo_payment` takes it back. Other payments recorded for the same commitment then count for it, and only the rest is owed again. The same happens when a cancelled commitment is opened again, and you are then asked whether the amount is right. The answer names the payments that count. **In records from version 0.2.0,** such payments may have been left out, and you may have corrected the amount since. Then nothing is counted without asking: the amount may be too high, and the answer asks you how much is still to be paid.
- **The same commitment twice:** if an open commitment with the same amount, due date and label is already saved, also by another agent, you are asked before it is saved again. If it was paid in the last 7 days, the answer says so. **Without a label, a second entry from another agent is not noticed.**
- **Equal payments on days that follow each other** can bring the same question. Then say that it is another payment. A day that had not ended in UTC when you entered it can be shown as two, such as "2026-12-23 or 2026-12-24".
- **If you enter a balance every day,** you can be asked whether it is from after a payment of the day before. Only the day is known, and days differ between time zones. For the same reason you can be asked whether a balance was read after a payment.
- **The balance is as right as your last entry or reading.** Every answer shows its date or its age. A balance you entered is called old after 7 days, a balance read from a wallet after 15 minutes. It still counts.
- **A check keeps no money for you.** If two agents check at the same time, both can get the answer "fits" for the same money. A hold is for that, see the next section. Save a commitment as soon as you agree to it.
- **Labels are optional.** Use a short word such as Rent, at most 60 characters, and no names of people.

### Repeating commitments
Rent, insurance or a subscription is entered once, with its amount, its first due date and how often it comes: every month, every 3 or 6 months, or every year. Each due date is then an entry of its own.

- **It is an entry in your records.** It pays nothing and sends no reminder. The program does nothing until an AI app asks it.
- **When it counts:** a monthly entry is subtracted from 7 days before its due date, the others from 30 days before. Until then, every answer that shows what is available also names what is still to come within 31 days.
- **Two answers in one:** a payment can fit today and still leave too little for the rent next week. Then the answer says both. It assumes that no money comes in, that nothing else is spent and that your reserve stays.
- **Once it counts, it counts until you record it as paid or cancel it.** After some time away, the answer names the due dates that are not recorded as paid, so that your AI app can ask you. You can record several in one step. If one of them cannot be recorded, none is.
- **Changing one:** you are asked whether you mean only this due date, or this and every later one.
- **After a break:** one that has ended can go on. Due dates that are over by then are named first, and you say whether they are still owed. It can also begin again in a later month. The due dates in between are then saved as cancelled.
- **A due date you entered yourself:** if something you save looks like an entry of a repeating commitment, or the other way round, you are asked, so that it does not count twice. A payment recorded without its commitment is compared by its amount only.
- **The 31st:** in a shorter month it is due on the last day. The amount and the day can change, the currency and the rhythm cannot. End it and save a new one for that.
- **Budgets:** an entry counts on its budget for the whole month of its due date, also while it is not yet subtracted from what is available.
- At most 100 repeating commitments can run at the same time. A records file with more is refused.
- **The clock of the computer matters,** because due dates decide what counts. If it is more than a day behind the newest entry in your records, no payment is checked, held or started until the clock is right or you say that it is.
- **Versions before 0.6.0 refuse the records** as long as a repeating commitment runs, because they would leave out what is still to come. See Updates.

### Several agents and shared budgets
AI apps and agents on the same computer that use the same folder share balances, budgets and holds.

1. **Hold:** the agent asks `hold_funds` before it agrees to a payment. Checking and holding is one step, so of two agents that ask at the same time for the last 100 USD, only one gets it.
2. **Start:** right before paying, the agent calls `start_payment`. It checks again. Only one call can start the payment of a hold. Every other one is told not to pay.
3. **Record:** after paying, the agent calls `record_payment` with the hold. If nothing was paid, `release_hold` ends the hold.

**One bill, one payment**

This works for a saved commitment that every agent names with its ID. **What an agent does not name, the program cannot know for sure.**

- If money is already on hold for the commitment, the next agent is told so and holds nothing. For a further payment, raise the amount of the commitment first.
- If a payment that covers the commitment is already started or recorded in these records, `start_payment` refuses to start another hold for it and tells the agent not to pay.
- If a hold is larger than what is still owed according to your records, `start_payment` refuses it and tells the agent not to pay.
- If the balance or the budget has become too small since the hold was made, the agent is told not to pay yet and asks you.
- If an agent names no commitment, amounts and labels are compared with commitments that are open or were paid in the last 7 days, with payments recorded in that time, and with money on hold. If both are the same, the agent is told not to pay yet and asks you. If only the amount is the same, the answer mentions it. **With another amount, nothing is noticed.**
- If an agent names the commitment, but another one paid or holds the same amount without naming it, the same comparison is made.
- Before a hold is turned into a commitment, the same question is asked.
- In labels, capitals and spaces make no difference for this comparison.

**What a hold cannot do**

- **It counts only for those who ask here.** An agent, a program or a person that does not ask can still spend the money.
- **It is an entry in your records, not a limit on a wallet, card or bank account.** It blocks no money there, pays nothing and approves nothing.
- **It is only as right as your saved balance.**

**How long it lasts**

- A hold ends after 60 minutes, or after the time you ask for, at most 24 hours. Then its money counts as available again.
- Once its payment was started, it does not end by itself. Somebody must record the payment or say that nothing was paid.
- The time runs while the computer is on. Changing the clock or restarting the computer does not shorten a hold. After a restart it can last longer than you asked for.

**Budgets**

- A budget is a limit in one currency, for one amount in all or for each month in UTC. It sets no money aside.
- **It is an entry in your records too, not a limit on a wallet, card or bank account.** Nothing there stops a payment that goes over it.
- Commitments, holds and payments count on it only if they name it. A commitment counts in the month of its due date. Without a due date it counts in every month. A hold without a commitment counts in the month it was made, and so does its payment, also when it is made later.
- At most 100 budgets can be open at the same time.
- **A budget can be exceeded,** for example by a payment that was already made or by a new due date. The answer then says so.

**Names for your agents.** The setting `TENORLOCK_AGENT` gives an agent a name, at most 60 characters, that is saved beside its entries. Every app can set any name, so it proves nothing. Please use no names of people. In Claude Code, for example:

```
claude mcp add tenorlock --scope user -e TENORLOCK_AGENT=Planner -- npx -y @tenorlock-dev/mcp@0.6.0
```

### Reading a wallet balance
This is off until you set it up. TENORLOCK can then read how much ETH or USDG **one** wallet holds, and save it as your balance. It reads only: it has no key, signs nothing and cannot pay or move anything.

| Setting | What to enter |
|---|---|
| `TENORLOCK_NETWORK` | `robinhood` for Robinhood Chain, or `robinhood-testnet` for its test network |
| `TENORLOCK_RPC_URL` | The address of an endpoint, beginning with `https://`, or the word `public`. An endpoint is a server that answers questions about the blockchain. `public` means the public endpoint of the network you chose |
| `TENORLOCK_WALLET` | The public address of the wallet. **Never a private key or a recovery phrase** |

All three are needed. Enter them yourself in the settings of your AI app, not in the conversation, and restart the app. In the settings files, add them to the `tenorlock` part:

```json
"env": {
  "TENORLOCK_NETWORK": "robinhood",
  "TENORLOCK_RPC_URL": "public",
  "TENORLOCK_WALLET": "your public address"
}
```

In Claude Code, first remove the old entry, then:

```
claude mcp add tenorlock --scope user -e TENORLOCK_NETWORK=robinhood -e TENORLOCK_RPC_URL=public -e TENORLOCK_WALLET=your-public-address -- npx -y @tenorlock-dev/mcp@0.6.0
```

In Codex:

```
codex mcp add tenorlock --env TENORLOCK_NETWORK=robinhood --env TENORLOCK_RPC_URL=public --env TENORLOCK_WALLET=your-public-address -- npx -y @tenorlock-dev/mcp@0.6.0
```

In VS Code, add the same `"env"` part to the `tenorlock` entry in the settings file in which VS Code saved it.

If you also use `TENORLOCK_AGENT` or `TENORLOCK_DATA_DIR`, put them into the same command.

Then ask, for example: "Read my USDG balance."

- **It reads when you ask,** not by itself, and at most once a minute.
- **The operator of the endpoint sees** the address, your IP address and the time. See Privacy.
- **An endpoint address can contain a key.** The tools never show it, but it is in the settings file of your AI app.
- **You are asked about recorded payments.** The program cannot always know whether the balance already contains one. A payment by card or from another wallet does not count against this wallet: say that it was paid from somewhere else.
- **If a reading fails,** no figure changes. You see the last balance, its age and the reason. A failed reading is never counted as zero.
- **If more has left the wallet than your payments explain,** the answer says so. Perhaps a payment was not recorded. For ETH, network fees can be the reason.
- **A test network is for trying things out.** Its coins are not real money. Every answer with figures from your records says so. Use an empty folder for it, see `TENORLOCK_DATA_DIR`.
- **One wallet and one network for one folder.** For another wallet, use another folder.

### Comparing payments with the wallet
`compare_payments` puts the USDG payments you recorded beside the USDG transfers out of the wallet, for up to 31 days. It changes nothing.

- **A match is a suggestion.** Amount and day fit, and that is all. You decide, and `confirm_match` saves your answer. You can take it back.
- **"Not found" speaks only of the days that were read.** The answer names them. It does not mean that a payment was not made.
- **ETH payments are not compared.** A plain ETH transfer leaves no entry that can be searched for in the same way.
- **After you confirm,** your records file keeps the transaction of that payment. If you take the match back, the transaction stays in the history of that file until you delete the records. A file made with `export_records` keeps only its day.

### Where they are
| System | Folder |
|---|---|
| Linux | `~/.local/share/tenorlock/` |
| macOS | `~/Library/Application Support/tenorlock/` |
| Windows | `%LOCALAPPDATA%\tenorlock\` |

- The file is called `workspace.db`. It is made by the first call that tries to save something, also if that call is then refused. `check_payment` never makes it.
- **Linux:** if `XDG_DATA_HOME` is set to a full path, the folder is `tenorlock` inside that path.
- The setting `TENORLOCK_DATA_DIR` names another folder, as a full path. **Choose an empty folder and use it for nothing else.**
- **The file is not encrypted.** Programs that run under your user account can read it.
- AI apps on the same computer that use the same folder share the records.

### Copy, move and delete
- **`export_records`** writes a new file into the folder `exports` beside the records. It contains commitments, repeating commitments, payments, budgets, holds that have not ended, and the newest balance and reserve, but not the history, ended holds or earlier checks. It is not encrypted either. If a balance was read from a wallet, the file says so and names the network and the time, but not the address, the block or a transaction. If the last reading failed, the file also contains its time and the reason. For a program that keeps one currency, you can ask for a file with only one. It names the other currencies that are missing, without figures, and is no backup of all records.
- **`import_records`** opens such a file, but only while nothing is saved on this computer. It never combines two sets of records. It takes one account per currency and no closed accounts. If a file contains anything this version cannot use, the whole file is refused and the answer names the reason. Holds go on with the time they had left when the file was made. Before one of them is paid or turned into a commitment, you are asked whether it was paid since. A file with one currency out of several is opened only after you confirm it.
- **Version 0.2.0 and other TENORLOCK programs that do not know budgets and holds** refuse a file that contains them. They may also refuse one if budgets or holds were used at some time. As soon as a budget or a hold was saved, version 0.2.0 can no longer write a file of your records, also after the hold has ended or the budget is closed.
- **Versions 0.2.0 and 0.4.0** refuse a file of records that belong to a wallet, come from a trial on the test network, or are only one currency out of several.
- **Versions before 0.6.0 and other TENORLOCK programs that do not know repeating commitments** refuse a file that contains one. End every repeating commitment first. When none runs any more, write the file again. See Updates.
- **To delete everything,** close the AI apps that use TENORLOCK and delete the folder `tenorlock`. **This also deletes the files in `exports`,** so move those you want to keep.
- **If you set `TENORLOCK_DATA_DIR`,** do not delete the whole folder when it holds anything else. Delete the files whose names begin with `workspace.db` (the records and their backups), and in `exports` the files whose names begin with `tenorlock-records-`.
- **To remove a label,** ask for it, also after a commitment is paid or cancelled, a budget is closed or a hold has ended. The program deletes it from your records and from its backups. Files you exported earlier still contain it.
- **If you set up a wallet,** its full address is in the records file and its backups. It stays there after you take the wallet out of the settings, until you delete the records.
- **TENORLOCK has no copy** and cannot restore anything.

## Privacy
- **This package** connects to the internet only if you set up a wallet, and then only to the endpoint you chose, when one of the wallet tools is used. `check_payment` saves nothing. The other tools save your figures only in the file on your computer described above.
- **The operator of the endpoint** sees the public address of the wallet, your IP address and the time. When payments are compared, it also sees which days you ask about. With each reading or comparison, it can also be asked about the block of your last reading. With each reading, it can be asked about the blocks of transfers you confirmed, too, so it can tell which transfers those are. It does not receive your commitments, recorded payments, labels or reserve. Its own privacy rules apply, and it may keep what it sees.
- **Your AI app and its provider** usually receive what you type, the figures passed to a tool and the answer. That includes saved records and labels that an answer shows, a balance read from the wallet and a shortened address. When payments are compared, it also includes the USDG transfers out of the wallet on those days, with amount, time and shortened recipient, also those you did not record. Their own privacy rules apply, and they may keep them.
- **npm** may contact its registry to download, check or update packages. It then sees your IP address and technical details, but not the figures you give the tools. What it does depends on your npm version and settings.
- **TENORLOCK** receives none of this, unless you write to us.

## Limits
- It knows only what your AI app passes on, what you have saved and what it reads from the wallet you set up. It does not check the figures you enter, find commitments or read a bank account.
- AI apps make mistakes. Compare the figures in the answer with your own.
- "Fits" is arithmetic, not advice or approval.
- `check_payment` remembers nothing. It needs all the figures again each time.
- This version sets no quota on how many checks you run. The balance of a wallet is read at most once a minute. Payments are compared at most once a minute, too, for at most 31 days at once. `check_payment` takes at most 100 commitments, and amounts have at most 18 decimal places. Nothing is rounded.

## If something goes wrong
| What you see | What to do |
|---|---|
| "Nothing was calculated", followed by a field name | A figure is missing or cannot be read. The message says which one. Give it to your AI app and ask again |
| "Unknown", with a balance or reserve that is not saved | Tell your AI app the missing figure and ask it to save it |
| "Another program is using the saved figures" | Try again in a moment |
| "The balance was not read" | The answer names the reason. Your last balance stays. Try again later, or tell your AI app your present balance |
| "This setting ..." | One of the three wallet settings is missing or wrong. The message names it. Correct it in the settings of your AI app and restart the app |
| "The wallet is read at most once a minute" or "The transfers are read at most once a minute" | Wait a moment and ask again |
| "The endpoint refused because of too many requests" | This can happen when an endpoint is asked often in a short time, also with `public`. No figure was changed. Wait a few minutes, then try again |
| "These records belong to another wallet" | Check the address in the settings. If you changed the wallet on purpose, say so. For a second wallet, use another folder |
| "The clock of this computer is more than a day behind" | Correct the date and time of the computer. If they are right, say so, and save your balance again |
| "The saved figures were changed by a newer version" | One of your AI apps uses an older version of this package. See Updates |
| "Already started", for the payment of a hold | Another call may have paid. Check whether the payment was made before anyone pays. Then ask your AI app to record it, or to release the hold if nothing was paid |
| "Do not pay" or "Do not pay yet" | The answer names the reason. For example, the commitment is already paid, another payment for it was started, something is short, or the hold comes from a records file. Decide yourself, then tell your AI app |
| "SQLite is an experimental feature" in the log of the AI app | Harmless. Node.js 22 prints this line once |
| "The saved figures cannot be opened" | Your records may still be there. Check that the folder exists, that its drive is connected and that you may read it |
| "The file with the saved figures is damaged" | No figure from it is used. If you have an exported file: close the AI apps that use TENORLOCK, move the files whose names begin with `workspace.db` to another folder, start again and ask your AI app to open the exported file. If you only have a backup, see "To use a backup" under Updates |
| The records seem to be gone | Ask for `records_info`. Another AI app may use another folder |
| The AI app calculates by itself | Ask it to "check this payment with TENORLOCK" |
| The start fails or takes too long | `npx` may be trying to reach the npm registry. Check your internet connection and start the AI app again. For a reliable start without the internet, install the package once as shown above |
| "No matching version found", or "ETARGET", after an update | Wait a few minutes and try again |
| "npx: not found", or "Executable not found" with `npx` | Node.js is missing, or the AI app cannot find it. Install Node.js 22.20 or later, which includes `npx`, then restart the AI app |
| "Unsupported engine" | Your Node.js is older than 22.20. npm only warns and continues. Update Node.js to 22.20 or later |
| "A message was unreadable or too large and got no answer." | Restart the AI app and ask again with less text |

To see whether the package starts, run the `npx` command from above, or `tenorlock-mcp`, in a terminal. It says that it "is running and waits for an AI app". Press Ctrl+C to stop it. Normally your AI app starts and stops it for you.

## Updates
The commands above name a fixed version, so nothing new runs without you. `CHANGELOG.md` says what changed in each version. To update, use the new number:

- **Claude Code:** first run `claude mcp remove tenorlock`, then the add command from above **that contains your settings**. The old entry is removed with its settings, so enter the wallet settings and `TENORLOCK_AGENT` again if you use them.
- **Codex:** run the add command from above, with your settings if you use any. It replaces the old entry.
- **Other apps:** change the number in the settings and restart the app.
- **Installed once:** run `npm install -g` from above.

**From an older version to 0.6.0:** your records stay as they are, and nothing has to be converted. As long as you save no repeating commitment, 0.5.0 and 0.6.0 can use the same folder side by side.

**Before your first repeating commitment:**

1. Update every AI app that uses the same folder to 0.6.0, and restart each of them.
2. Save the repeating commitment. You are asked first whether you know that older versions then refuse the records.
3. The program makes a backup beside the records before it adds anything. None of your records are deleted. The answer says where the backup is. The same happens whenever none was running and one begins to run. The two newest backups are kept, and the newest one that versions before 0.6.0 can read. Older ones are removed.

**To use a backup:** close the AI apps that use TENORLOCK. Move the files whose names begin with `workspace.db` to another folder. Copy the backup back to the old place and name it `workspace.db`. Everything you entered after the backup was made is missing then.

**To go back to an older version:** end every repeating commitment. Tell your AI app, for example: "The rent is paid for the last time in March". What was due until then is still owed and counts. If the last due date is still to come, the repeating commitment runs until that one is paid or cancelled. When none runs any more, older versions can use the folder again. They can also open a file you export then. If a balance was read from a wallet, 0.2.0 and 0.4.0 need the step in the next paragraph too.

**From 0.2.0 or 0.4.0:** your records stay as they are, and nothing has to be converted. Update every AI app that uses the same folder. Once a balance was read from a wallet, versions 0.2.0 and 0.4.0 calculate nothing in that currency, save nothing in it and do not show the overview of all currencies. They still list payments, but show one that was not made from this wallet as contained in the balance. **To go back to one of these versions, first enter a balance yourself with version 0.5.0 or later, for each currency whose balance was read from a wallet.** The older versions refuse to take it. Even then, they can no longer write a file of these records.

## License and contact
Apache License 2.0, see `LICENSE`. The licenses of the software built into this package are in `THIRD-PARTY-NOTICES.txt`.

Source code: https://github.com/Tenorlock-dev/tenorlock

Questions: info@tenorlock.com. Please report security problems as described in the repository's security policy, not in public.

TENORLOCK is an independent project. The apps named here belong to their makers, who have not reviewed or endorsed this package.
