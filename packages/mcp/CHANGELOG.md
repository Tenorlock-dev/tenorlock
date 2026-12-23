# Changelog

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
