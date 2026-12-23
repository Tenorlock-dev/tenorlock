# Security policy

## Scope
TENORLOCK is an early prototype. It reads the public Robinhood Chain Testnet only, and every wallet, obligation, workspace and identity in this repository is synthetic. It holds no keys, signs nothing and moves no funds. The npm package `@tenorlock-dev/mcp` is different: it calculates with the figures its user supplies, on that user's computer. When asked to, it also saves a balance, a reserve, commitments and payments in a file on that computer.

Reports are welcome for anything in this repository, in particular:
- the npm package `@tenorlock-dev/mcp` (`packages/mcp/`, `src/public-mcp/`, `src/local-mcp/`, `src/claims.ts` and `src/records.ts`), for example a wrong result, a network connection, saved figures that are wrong, lost or readable from another user account, anything that `check_payment` saves, figures in a log, or a package that pretends to be ours;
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
For the npm package, only the latest published version is supported. For everything else in this repository, only the latest commit on the default branch is supported.

## License
This project is licensed under the Apache License 2.0. See [LICENSE](LICENSE).
