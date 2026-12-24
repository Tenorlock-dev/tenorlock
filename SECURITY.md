# Security policy

## Scope
TENORLOCK is an early prototype. It reads the public Robinhood Chain Testnet only, and every wallet, obligation, workspace and identity in this repository is synthetic. It holds no keys, signs nothing and moves no funds. The npm package `@tenorlock-dev/mcp` is different: it calculates with the figures its user supplies, on that user's computer. When asked to, it also saves a balance, a reserve, commitments, payments, budgets and holds in a file on that computer.

Reports are welcome for anything in this repository, in particular:
- the npm package `@tenorlock-dev/mcp` (`packages/mcp/`, `src/public-mcp/`, `src/local-mcp/`, `src/claims.ts`, `src/records.ts` and `src/scenarios.ts`), for example a wrong result, a network connection, saved figures that are wrong, lost or readable from another user account, anything that `check_payment` saves, figures in a log, or a package that pretends to be ours;
- authentication or authorization in the private app (`src/app/`), including workspace isolation and agent grants;
- the recovery checkpoint (`src/checkpoint/`) and restore safeguards;
- anything that could make an assessment wrong without saying so, such as missing data treated as zero;
- leaks of identifiers or secrets into logs or responses;
- the public website and demo Worker.

## Reporting a vulnerability
Please report privately through GitHub's private vulnerability reporting: open the repository's **Security** tab and choose **Report a vulnerability**. Please do not open a public issue, pull request or discussion for a security problem.

A useful report says what is affected, how to reproduce it (with synthetic data) and what you expect the impact to be.

Please do not test against deployed services. Everything can be reproduced locally (see the README), with no account or network access.

## Supported versions
Before you report a problem in the npm package, please check whether it is also in the latest published version. For everything else in this repository, please check the latest commit on the default branch. Older versions are not updated.

## License
This project is licensed under the Apache License 2.0. See [LICENSE](LICENSE).
