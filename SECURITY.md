# Security policy

## Scope
This repository contains software that is in use, and software for development only.

**In use:** the npm package `@tenorlock-dev/mcp` and the holder check (`src/lab/`). TENORLOCK holds no wallet keys, makes no transactions and moves no funds.

**For development only:** the demo server and the private app. The demo server uses fixed, made-up data. The private app reads the public Robinhood Chain Testnet only. Every wallet, obligation, workspace and identity in the demos and tests is synthetic.

**The holder check** reads how much of one token a wallet holds on Robinhood Chain, after the owner of the wallet has signed a text message.

**The npm package** calculates on its user's computer, with the figures the user supplies. If the user names a network, an endpoint and one public address in the settings, it also reads the balance of that wallet from that endpoint. It then also reads the USDG transfers out of that wallet. It has no key and signs nothing. When asked to, it also saves a balance, a reserve, commitments, repeating commitments, payments, budgets and holds in a file on that computer. It can also make backups of that file in the same folder.

Reports are welcome for anything in this repository, in particular:
- the npm package `@tenorlock-dev/mcp` (`packages/mcp/`, `src/public-mcp/`, `src/local-mcp/`, `src/chain/`, `src/claims.ts`, `src/records.ts`, `src/repeats.ts` and `src/scenarios.ts`), for example a wrong result, a connection to anything other than the endpoint its user set, the reading of a wallet its user did not set, an endpoint address shown in an answer, a log or a file, a full wallet address or a transaction in an answer or an exported file, saved figures that are wrong, lost or readable from another user account, anything that `check_payment` saves, figures in a log, or a package that pretends to be ours;
- authentication or authorization in the private app (`src/app/`), including workspace isolation and agent grants;
- the recovery checkpoint (`src/checkpoint/`) and restore safeguards;
- anything that could make an assessment wrong without saying so, such as missing data treated as zero;
- leaks of identifiers or secrets into logs or responses;
- the holder check (`src/lab/`), for example a pass for a wallet that does not hold the required amount, a signature that can be used twice, or a wallet address in a log or in the database;
- the public website and the demo Worker.

## Reporting a vulnerability
Please report privately through GitHub's private vulnerability reporting: open the repository's **Security** tab and choose **Report a vulnerability**. Please do not open a public issue, pull request or discussion for a security problem.

A useful report says what is affected, how to reproduce it (with synthetic data) and what you expect the impact to be.

Please do not test against deployed services. Reproduce the problem on your own computer instead (see the README).

## Supported versions
Before you report a problem in the npm package, please check whether it is also in the latest published version. For everything else in this repository, please check the latest commit on the default branch. Older versions are not updated.

## License
This project is licensed under the Apache License 2.0. See [LICENSE](LICENSE).
