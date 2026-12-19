-- D33: the narrowing chain. Every narrowing change recorded in CONTROL (a deletion or revocation hash, an operator
-- block, a grant-version raise) is also appended here, with a running SHA-256 head. The recovery checkpoint K
-- (the tenorlock-checkpoint Durable Object) holds only the last confirmed (seq, head), so a restore that loses any
-- of these rows is detected. Entries hold the same hashes CONTROL already holds, and nothing else.
CREATE TABLE narrowing_chain (
  seq INTEGER PRIMARY KEY NOT NULL CHECK (seq >= 1),
  entry TEXT NOT NULL CHECK (length(entry) BETWEEN 1 AND 200),
  head TEXT NOT NULL CHECK (length(head) = 64),
  at TEXT NOT NULL
);

-- One row per recovery epoch: whether the checkpoint showed changes lost from the stores (lost = 1 is sticky), and
-- the reconciliation mode used. confirmReopen refuses to reopen a lost epoch unless every credential was re-issued.
CREATE TABLE recovery_runs (
  epoch TEXT PRIMARY KEY NOT NULL CHECK (length(epoch) BETWEEN 1 AND 9 AND epoch NOT GLOB '*[^0-9]*' AND epoch NOT GLOB '0*'),
  lost INTEGER NOT NULL CHECK (lost IN (0, 1)),
  mode TEXT CHECK (mode IN ('ledger_current', 'invalidate'))
);
