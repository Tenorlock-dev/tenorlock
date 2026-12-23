# TENORLOCK MCP

**Know what your agent can afford before it commits.**

TENORLOCK is a local MCP server that helps AI agents check whether a proposed payment fits within available funds after accounting for existing financial commitments and reserves.

- Runs locally on your computer.
- No TENORLOCK-imposed usage quotas.
- No financial data transmitted to TENORLOCK.
- Exact decimal arithmetic.

**Your AI app and its provider usually still see what you type and the answer.** This package cannot change that.

**It calculates, and it keeps records if you want that.** It pays nothing, sets no money aside and approves nothing, and it gives no advice.

**The official package is `@tenorlock-dev/mcp`,** published by the npm account `tenorlock-dev`. Packages under any other name are not from us.

The package adds tools to AI apps that support MCP, a common way to connect AI apps to tools. You can use it in two ways:

- **One question with all figures:** `check_payment` calculates with what you type and saves nothing.
- **With your records:** the other tools keep your balance, reserve, commitments and payments in one file on your computer, so that you do not type them every time.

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

## Before you start
- An AI app on your computer that can start local MCP servers. AI apps in a browser or on a phone cannot do this.
- Node.js 22.20 or later.

## Install

Choose one way.

**With npx.** Nothing to install first. `npx` downloads the package and may contact the npm registry when it starts. Your AI app runs this command for you:

```
npx -y @tenorlock-dev/mcp@0.2.0
```

**Installed once.** Choose this if the tool should start reliably without the internet:

```
npm install -g @tenorlock-dev/mcp@0.2.0
```

The command is then `tenorlock-mcp`.

## Set up your AI app

**Claude Code.** With `--scope user` it works in all your folders, without it only in the present one.

```
claude mcp add --scope user tenorlock -- npx -y @tenorlock-dev/mcp@0.2.0
```

**Codex**

```
codex mcp add tenorlock -- npx -y @tenorlock-dev/mcp@0.2.0
```

**Claude Desktop,** in `claude_desktop_config.json`, **and Cursor,** in `~/.cursor/mcp.json`

```json
{
  "mcpServers": {
    "tenorlock": {
      "command": "npx",
      "args": ["-y", "@tenorlock-dev/mcp@0.2.0"]
    }
  }
}
```

If the file already lists other servers, add only the `tenorlock` part. Restart the app afterwards.

**VS Code:** open the command palette, choose "MCP: Add Server", then "Command (stdio)", and enter `npx -y @tenorlock-dev/mcp@0.2.0`.

If you installed the package once, use `tenorlock-mcp` in place of `npx` and everything after it. In the settings files, `args` is then `[]`.

**To remove it again:** `claude mcp remove tenorlock` or `codex mcp remove tenorlock`. In the other apps, delete the `tenorlock` entry. If you installed the package, also run `npm uninstall -g @tenorlock-dev/mcp`.

### What we have tried
| | `check_payment` | Saved records |
|---|---|---|
| Claude Code, Codex | Tried, with made-up figures | Not tried in the app yet |
| Claude Desktop, Cursor, VS Code | Follows the app's documentation, not tried | Not tried |
| Linux | Tried | Tried, without an AI app |
| macOS, Windows | Not tried | Not tried |
| Node.js 22.20, 24.15 and 26.13 | Tried | Tried, without an AI app |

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

**Please do not type** account numbers, card numbers, wallet addresses, passwords, recovery phrases or private keys. No tool needs them.

## Saved records
| Tool | What it does |
|---|---|
| `set_balance`, `set_reserve` | Save what you have now and what you want to keep |
| `add_commitment`, `update_commitment` | Save something you have promised or owe, or change it |
| `set_commitment_status` | Cancel a commitment, or open a cancelled one again |
| `record_payment`, `undo_payment` | Record a payment you have made, or take a wrong entry back |
| `check_with_records` | Check whether one more payment fits, with the saved figures |
| `get_overview`, `list_commitments`, `list_payments`, `list_checks` | Show what is saved |
| `export_records`, `import_records` | Save the records as a file, or open such a file |
| `records_info` | Show where the records are |

- **A missing balance or reserve gives "unknown",** never zero.
- **After a payment, you are asked whether your saved balance already contains it.** If not, it is subtracted until you save a balance that does. This keeps the same money from being counted twice.
- **The same payment twice:** if a payment for the same commitment, with the same amount and day, is already recorded, you are asked before it is recorded again.
- **The balance is as right as your last entry.** Every answer shows its date. After 7 days it is called old, and it still counts.
- **A check does not set money aside.** If two agents check at the same time, both can get the answer "fits" for the same money. Save a commitment as soon as you agree to it.
- **Labels are optional.** Use a short word such as Rent, at most 60 characters, and no names of people.

### Where they are
| System | Folder |
|---|---|
| Linux | `~/.local/share/tenorlock/` |
| macOS | `~/Library/Application Support/tenorlock/` |
| Windows | `%LOCALAPPDATA%\tenorlock\` |

- The file is called `workspace.db`. It is made when something is saved for the first time. `check_payment` never makes it.
- **Linux:** if `XDG_DATA_HOME` is set to a full path, the folder is `tenorlock` inside that path.
- The setting `TENORLOCK_DATA_DIR` names another folder, as a full path. **Choose an empty folder and use it for nothing else.**
- **The file is not encrypted.** Programs that run under your user account can read it.
- AI apps on the same computer that use the same folder share the records.

### Copy, move and delete
- **`export_records`** writes a new file into the folder `exports` beside the records. It contains commitments, payments and the newest balance and reserve, but not the history or earlier checks. It is not encrypted either.
- **`import_records`** opens such a file, but only while nothing is saved on this computer. It never combines two sets of records. It takes one account per currency and no closed accounts. If a file contains anything this version cannot use, the whole file is refused and the answer names the reason.
- **To delete everything,** close the AI apps that use TENORLOCK and delete the folder `tenorlock`. **This also deletes the files in `exports`,** so move those you want to keep.
- **If you set `TENORLOCK_DATA_DIR`,** do not delete the whole folder when it holds anything else. Delete the files whose names begin with `workspace.db` (the records and their backups), and in `exports` the files whose names begin with `tenorlock-records-`.
- **To remove a label,** ask for it, also after the commitment is paid or cancelled. The program deletes it from your records and from the copies it makes before a format change. Files you exported earlier still contain it.
- **TENORLOCK has no copy** and cannot restore anything.

## Privacy
- **This package** makes no internet connection of its own. `check_payment` saves nothing. The other tools save your figures only in the file on your computer described above.
- **Your AI app and its provider** usually receive what you type, the figures passed to a tool and the answer. That includes saved records and labels that an answer shows. Their own privacy rules apply, and they may keep them.
- **npm** may contact its registry to download, check or update packages. It then sees your IP address and technical details, but not the figures you give the tools. What it does depends on your npm version and settings.
- **TENORLOCK** receives none of this, unless you write to us.

## Limits
- It knows only what your AI app passes on and what you have saved. It does not check the figures, find commitments or read a bank account or wallet.
- AI apps make mistakes. Compare the figures in the answer with your own.
- "Fits" is arithmetic, not advice or approval.
- `check_payment` remembers nothing. It needs all the figures again each time.
- We set no quota on how many checks you run. `check_payment` takes at most 100 commitments, and amounts have at most 18 decimal places. Nothing is rounded.

## If something goes wrong
| What you see | What to do |
|---|---|
| "Nothing was calculated", followed by a field name | A figure is missing or cannot be read. The message says which one. Give it to your AI app and ask again |
| "Unknown", with a balance or reserve that is not saved | Tell your AI app the missing figure and ask it to save it |
| "Another program is using the saved figures" | Try again in a moment |
| "SQLite is an experimental feature" in the log of the AI app | Harmless. Node.js 22 prints this line once |
| "The saved figures cannot be opened" | Your records may still be there. Check that the folder exists, that its drive is connected and that you may read it |
| "The file with the saved figures is damaged" | No figure from it is used. If you have an exported file: close the AI apps that use TENORLOCK, move the files whose names begin with `workspace.db` to another folder, start again and ask your AI app to open the exported file |
| The records seem to be gone | Ask for `records_info`. Another AI app may use another folder |
| The AI app calculates by itself | Ask it to "check this payment with TENORLOCK" |
| The start fails or takes too long | `npx` may be trying to reach the npm registry. Check your internet connection and start the AI app again. For a reliable start without the internet, install the package once as shown above |
| "No matching version found", or "ETARGET", after an update | Wait a few minutes and try again |
| "npx: not found", or "Executable not found" with `npx` | Node.js is missing, or the AI app cannot find it. Install Node.js 22.20 or later, which includes `npx`, then restart the AI app |
| "Unsupported engine" | Your Node.js is older than 22.20. npm only warns and continues. Update Node.js, because we have not tried older versions |
| "A message was unreadable or too large and got no answer." | Restart the AI app and ask again with less text |

To see whether the package starts, run the `npx` command from above, or `tenorlock-mcp`, in a terminal. It says that it "is running and waits for an AI app". Press Ctrl+C to stop it. Normally your AI app starts and stops it for you.

## Updates
The commands above name a fixed version, so nothing new runs without you. `CHANGELOG.md` says what changed in each version. To update, use the new number:

- **Claude Code:** first run `claude mcp remove tenorlock`, then the add command from above.
- **Codex:** run the add command from above. It replaces the old entry.
- **Other apps:** change the number in the settings and restart the app.
- **Installed once:** run `npm install -g` from above.

## License and contact
Apache License 2.0, see `LICENSE`. The licenses of the software built into this package are in `THIRD-PARTY-NOTICES.txt`.

Source code: https://github.com/Tenorlock-dev/tenorlock

Questions: info@tenorlock.com. Please report security problems as described in the repository's security policy, not in public.

TENORLOCK is an independent project. The apps named here belong to their makers, who have not reviewed or endorsed this package.
