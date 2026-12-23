# TENORLOCK MCP

**Know what your agent can afford before it commits.**

TENORLOCK is a local MCP server that helps AI agents check whether a proposed payment fits within available funds after accounting for existing financial commitments and reserves.

- Runs locally on your computer.
- No TENORLOCK-imposed usage quotas.
- No financial data transmitted to TENORLOCK.
- Exact decimal arithmetic.

**Your AI app and its provider usually still see what you type and the answer.** This package cannot change that.

**It only calculates.** It pays, reserves and approves nothing, and it gives no advice.

**The official package is `@tenorlock-dev/mcp`,** published by the npm account `tenorlock-dev`. Packages under any other name are not from us.

The package adds one tool, `check_payment`, to AI apps that support MCP, a common way to connect AI apps to tools.

## An example
All figures are made up. Your AI app words the answer in its own way; the sums are the tool's.

**It does not fit**

> **You:** I have 9,000 USD and want to keep 1,000. I have promised 3,200 in 5 days, 1,800 in 12 days and 2,500 in 26 days. Can I agree to pay 1,200 more?
>
> **AI app:** No, you would be 700 USD short. 9,000 minus 7,500 committed minus 1,000 reserve leaves 500 USD available. Of the 7,500 committed, 3,200 falls due within the next 7 days.

## Before you start
- An AI app on your computer that can start local MCP servers. AI apps in a browser or on a phone cannot do this.
- Node.js 22.20 or later.

## Install

Choose one way.

**With npx.** Nothing to install first. `npx` downloads the package and may contact the npm registry when it starts. Your AI app runs this command for you:

```
npx -y @tenorlock-dev/mcp@0.1.0
```

**Installed once.** Choose this if the tool should start reliably without the internet:

```
npm install -g @tenorlock-dev/mcp@0.1.0
```

The command is then `tenorlock-mcp`.

## Set up your AI app

**Claude Code.** With `--scope user` it works in all your folders, without it only in the present one.

```
claude mcp add --scope user tenorlock -- npx -y @tenorlock-dev/mcp@0.1.0
```

**Codex**

```
codex mcp add tenorlock -- npx -y @tenorlock-dev/mcp@0.1.0
```

**Claude Desktop,** in `claude_desktop_config.json`, **and Cursor,** in `~/.cursor/mcp.json`

```json
{
  "mcpServers": {
    "tenorlock": {
      "command": "npx",
      "args": ["-y", "@tenorlock-dev/mcp@0.1.0"]
    }
  }
}
```

If the file already lists other servers, add only the `tenorlock` part. Restart the app afterwards.

**VS Code:** open the command palette, choose "MCP: Add Server", then "Command (stdio)", and enter `npx -y @tenorlock-dev/mcp@0.1.0`.

If you installed the package once, use `tenorlock-mcp` in place of `npx` and everything after it. In the settings files, `args` is then `[]`.

**To remove it again:** `claude mcp remove tenorlock` or `codex mcp remove tenorlock`. In the other apps, delete the `tenorlock` entry. If you installed the package, also run `npm uninstall -g @tenorlock-dev/mcp`.

### What we have tried
| | State |
|---|---|
| Claude Code, Codex | Tried, with made-up figures |
| Claude Desktop, Cursor, VS Code | Follows the app's documentation, not tried |
| Linux | Tried |
| macOS, Windows | Not tried |
| Node.js 22.20, 24.15 and 26.13 | Tried |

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

## What the tool needs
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

**Please do not type** names, descriptions, account numbers, wallet addresses, passwords, recovery phrases or private keys. The tool has no field for them.

## Privacy
- **This package** makes no internet connection of its own, saves nothing and keeps no log of your figures.
- **Your AI app and its provider** usually receive what you type, the figures passed to the tool and the answer. Their own privacy rules apply, and they may keep them.
- **npm** may contact its registry to download, check or update packages. It then sees your IP address and technical details, but not the figures you give the tool. What it does depends on your npm version and settings.
- **TENORLOCK** receives none of this, unless you write to us.

## Limits
- It knows only what your AI app passes on. It does not check the figures, find commitments or read a bank account or wallet.
- AI apps make mistakes. Compare the figures in the answer with your own.
- "Fits" is arithmetic, not advice or approval.
- It remembers nothing. Every check needs all the figures again.
- We set no quota on how many checks you run. One check takes at most 100 commitments, and amounts have at most 18 decimal places. Nothing is rounded.

## If something goes wrong
| What you see | What to do |
|---|---|
| "Nothing was calculated", followed by a field name | A figure is missing or cannot be read. The message says which one. Give it to your AI app and ask again |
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
