// The workspace file: one SQLite file for one person. Amounts are whole numbers as text, 1 = 0.000000000000000001 of the unit.
// The tables for budgets and holds are part of the format from the start, so that an older program already counts what a newer one writes.
// Lists that may grow (source, period, op, kind, category) are checked in code, so a new value needs no change to a table.
// Balances, reserves and changes can only be added to. No label is ever written to changes.
export const APPLICATION_ID = 0x544c4b31        // marks the file as ours in its header: "TLK1"
export const FORMAT = 2                         // the newest user_version this program knows. A new file has 1; it becomes 2 with the first repeat

export const FORMAT_1 = `
CREATE TABLE meta (
  id INTEGER PRIMARY KEY CHECK (id = 1), workspace_id TEXT NOT NULL, scale INTEGER NOT NULL CHECK (scale = 18),
  min_reader INTEGER NOT NULL, min_writer INTEGER NOT NULL,          -- oldest format a program must know to read or write
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),         -- one more with every call that changed something; goes into the records file
  boot_id TEXT, up_ms INTEGER NOT NULL, created_at TEXT NOT NULL
) STRICT;
CREATE TABLE changes (                                                -- one row per change of anything: history, order and later copy feed. Never holds a label
  seq INTEGER PRIMARY KEY AUTOINCREMENT, entity TEXT NOT NULL, entity_id TEXT NOT NULL, revision INTEGER NOT NULL CHECK (revision >= 1),
  kind TEXT NOT NULL, state TEXT NOT NULL CHECK (json_valid(state)), agent TEXT, run_id TEXT NOT NULL, at TEXT NOT NULL,
  UNIQUE (entity, entity_id, revision)
) STRICT;
CREATE TABLE accounts (
  id TEXT PRIMARY KEY, unit TEXT NOT NULL CHECK (unit = upper(unit) AND length(unit) BETWEEN 1 AND 10), label TEXT,
  is_default INTEGER NOT NULL CHECK (is_default IN (0, 1)),
  chain_id INTEGER, address TEXT CHECK (address = lower(address)), asset_ref TEXT CHECK (asset_ref = lower(asset_ref)), asset_decimals INTEGER CHECK (asset_decimals BETWEEN 0 AND 18),
  status TEXT NOT NULL CHECK (status IN ('open', 'closed')), revision INTEGER NOT NULL CHECK (revision >= 1), created_at TEXT NOT NULL,
  CHECK ((chain_id IS NULL) = (address IS NULL) AND (address IS NULL) = (asset_ref IS NULL) AND (asset_ref IS NULL) = (asset_decimals IS NULL))
) STRICT;
CREATE UNIQUE INDEX accounts_default ON accounts(unit) WHERE is_default = 1;
CREATE UNIQUE INDEX accounts_wallet ON accounts(chain_id, address, asset_ref) WHERE address IS NOT NULL;
CREATE TABLE balances (                                               -- append only; the newest is the highest seq, never the latest clock time
  seq INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT NOT NULL REFERENCES accounts(id), source TEXT NOT NULL, status TEXT NOT NULL,
  amount TEXT CHECK (amount IS NULL OR (length(amount) BETWEEN 1 AND 36 AND amount NOT GLOB '*[^0-9]*' AND (amount = '0' OR substr(amount, 1, 1) <> '0'))),
  as_of TEXT,                                                         -- NULL = the user did not say when it was true
  block_number TEXT, block_hash TEXT, block_time TEXT, finality TEXT, error_code TEXT,
  agent TEXT, run_id TEXT NOT NULL, recorded_at TEXT NOT NULL, CHECK ((status = 'ok') = (amount IS NOT NULL))
) STRICT;
CREATE INDEX balances_account ON balances(account_id, seq);
CREATE TABLE reserves (                                               -- append only; amount NULL = withdrawn, which is "not set", never zero
  seq INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT NOT NULL REFERENCES accounts(id),
  amount TEXT CHECK (amount IS NULL OR (length(amount) BETWEEN 1 AND 36 AND amount NOT GLOB '*[^0-9]*' AND (amount = '0' OR substr(amount, 1, 1) <> '0'))),
  agent TEXT, run_id TEXT NOT NULL, recorded_at TEXT NOT NULL
) STRICT;
CREATE INDEX reserves_account ON reserves(account_id, seq);
CREATE TABLE budgets (
  id TEXT PRIMARY KEY, unit TEXT NOT NULL CHECK (unit = upper(unit) AND length(unit) BETWEEN 1 AND 10), account_id TEXT REFERENCES accounts(id), label TEXT,
  limit_amount TEXT NOT NULL CHECK (length(limit_amount) BETWEEN 1 AND 36 AND limit_amount NOT GLOB '*[^0-9]*' AND (limit_amount = '0' OR substr(limit_amount, 1, 1) <> '0')),
  period TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('open', 'closed')), revision INTEGER NOT NULL CHECK (revision >= 1), created_at TEXT NOT NULL
) STRICT;
CREATE TABLE commitments (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id), category TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'settled', 'cancelled')),
  outstanding TEXT NOT NULL CHECK (length(outstanding) BETWEEN 1 AND 36 AND outstanding NOT GLOB '*[^0-9]*' AND (outstanding = '0' OR substr(outstanding, 1, 1) <> '0')),
  due_at TEXT, label TEXT, budget_id TEXT REFERENCES budgets(id), budget_period TEXT, from_hold TEXT UNIQUE REFERENCES holds(id),
  source_ns TEXT, source_id TEXT, revision INTEGER NOT NULL CHECK (revision >= 1), created_at TEXT NOT NULL,
  CHECK (status <> 'open' OR outstanding <> '0'), CHECK ((budget_id IS NULL) = (budget_period IS NULL)), CHECK ((source_ns IS NULL) = (source_id IS NULL)),
  UNIQUE (source_ns, source_id)
) STRICT;
CREATE INDEX commitments_open ON commitments(account_id) WHERE status = 'open';
CREATE INDEX commitments_budget ON commitments(budget_id, budget_period) WHERE budget_id IS NOT NULL;
CREATE TABLE holds (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id),
  amount TEXT NOT NULL CHECK (length(amount) BETWEEN 1 AND 36 AND amount NOT GLOB '*[^0-9]*' AND substr(amount, 1, 1) <> '0'),
  commitment_id TEXT REFERENCES commitments(id),                      -- set: a part of that commitment, not extra money
  budget_id TEXT REFERENCES budgets(id), budget_period TEXT,
  state TEXT NOT NULL CHECK (state IN ('active', 'paying', 'settled', 'converted', 'released', 'expired')),
  ttl_ms INTEGER NOT NULL CHECK (ttl_ms BETWEEN 1 AND 86400000),      -- length asked for
  left_ms INTEGER NOT NULL CHECK (left_ms BETWEEN 0 AND ttl_ms), boot_id TEXT, up_ms INTEGER NOT NULL, -- time left when boot_id and up_ms were written
  paying_key TEXT, paying_after INTEGER,                              -- who started the payment, and the newest balance at that moment
  label TEXT, agent TEXT, run_id TEXT NOT NULL, revision INTEGER NOT NULL CHECK (revision >= 1), created_at TEXT NOT NULL,
  CHECK ((budget_id IS NULL) = (budget_period IS NULL)), CHECK (state <> 'paying' OR (paying_key IS NOT NULL AND paying_after IS NOT NULL))
) STRICT;
CREATE INDEX holds_live ON holds(account_id) WHERE state IN ('active', 'paying');
CREATE INDEX holds_budget ON holds(budget_id, budget_period) WHERE state IN ('active', 'paying');
CREATE TABLE payments (                                               -- a payment is a fact: it is always recorded, also late or in conflict
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id),
  amount TEXT NOT NULL CHECK (length(amount) BETWEEN 1 AND 36 AND amount NOT GLOB '*[^0-9]*' AND substr(amount, 1, 1) <> '0'),
  paid_at TEXT, hold_id TEXT REFERENCES holds(id), commitment_id TEXT REFERENCES commitments(id),
  covered TEXT CHECK (covered IS NULL OR (length(covered) BETWEEN 1 AND 36 AND covered NOT GLOB '*[^0-9]*' AND (covered = '0' OR substr(covered, 1, 1) <> '0'))),
  budget_id TEXT REFERENCES budgets(id), budget_period TEXT,
  in_balance TEXT NOT NULL CHECK (in_balance IN ('yes', 'no', 'unknown')), in_balance_seq INTEGER REFERENCES balances(seq),
  external_ref TEXT, conflict TEXT, status TEXT NOT NULL CHECK (status IN ('recorded', 'voided')),
  agent TEXT, run_id TEXT NOT NULL, revision INTEGER NOT NULL CHECK (revision >= 1), created_at TEXT NOT NULL,
  CHECK ((commitment_id IS NULL) = (covered IS NULL)), CHECK ((budget_id IS NULL) = (budget_period IS NULL))
) STRICT;
CREATE UNIQUE INDEX payments_hold ON payments(hold_id) WHERE status = 'recorded' AND hold_id IS NOT NULL;
CREATE INDEX payments_ref ON payments(external_ref) WHERE external_ref IS NOT NULL;
CREATE INDEX payments_pending ON payments(account_id) WHERE status = 'recorded' AND in_balance <> 'yes';
CREATE INDEX payments_budget ON payments(budget_id, budget_period) WHERE status = 'recorded';
CREATE TABLE checks (                                                 -- figures only, no texts
  id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, agent TEXT, run_id TEXT NOT NULL, unit TEXT NOT NULL,
  account_id TEXT REFERENCES accounts(id),                            -- NULL: a check in a unit that has no account yet
  commitment_id TEXT REFERENCES commitments(id), budget_id TEXT REFERENCES budgets(id), hold_id TEXT REFERENCES holds(id),
  amount TEXT NOT NULL CHECK (length(amount) BETWEEN 1 AND 36 AND amount NOT GLOB '*[^0-9]*' AND substr(amount, 1, 1) <> '0'),
  verdict TEXT NOT NULL CHECK (verdict IN ('fits', 'does_not_fit', 'unclear', 'unknown')), rules TEXT NOT NULL, after_change INTEGER NOT NULL,
  result TEXT NOT NULL CHECK (json_valid(result))
) STRICT;
CREATE TABLE requests (                                               -- names the thing that was made, so a repeat answers with its present state
  request_key TEXT PRIMARY KEY CHECK (length(request_key) BETWEEN 8 AND 128), op TEXT NOT NULL, body_sha256 TEXT NOT NULL CHECK (length(body_sha256) = 64),
  entity TEXT NOT NULL, entity_id TEXT NOT NULL, run_id TEXT NOT NULL, at TEXT NOT NULL
) STRICT;
CREATE INDEX requests_body ON requests(run_id, body_sha256);
CREATE TRIGGER commitment_has_live_hold BEFORE UPDATE OF status, account_id ON commitments
  WHEN (NEW.status = 'cancelled' OR NEW.account_id <> OLD.account_id) AND EXISTS (SELECT 1 FROM holds WHERE commitment_id = OLD.id AND state IN ('active', 'paying'))
  BEGIN SELECT RAISE(ABORT, 'commitment_held'); END;
CREATE TRIGGER hold_fixed BEFORE UPDATE OF amount, account_id, commitment_id ON holds
  WHEN OLD.amount <> NEW.amount OR OLD.account_id <> NEW.account_id OR OLD.commitment_id IS NOT NEW.commitment_id BEGIN SELECT RAISE(ABORT, 'hold_fixed'); END;
CREATE TRIGGER hold_transition BEFORE UPDATE OF state ON holds
  WHEN NOT (OLD.state = NEW.state OR OLD.state = 'active' OR (OLD.state = 'paying' AND NEW.state IN ('settled', 'released')) OR (OLD.state = 'expired' AND NEW.state = 'settled'))
  BEGIN SELECT RAISE(ABORT, 'hold_transition'); END;
CREATE TRIGGER balances_no_update BEFORE UPDATE ON balances BEGIN SELECT RAISE(ABORT, 'append_only'); END;
CREATE TRIGGER balances_no_delete BEFORE DELETE ON balances BEGIN SELECT RAISE(ABORT, 'append_only'); END;
CREATE TRIGGER reserves_no_update BEFORE UPDATE ON reserves BEGIN SELECT RAISE(ABORT, 'append_only'); END;
CREATE TRIGGER reserves_no_delete BEFORE DELETE ON reserves BEGIN SELECT RAISE(ABORT, 'append_only'); END;
CREATE TRIGGER changes_no_update BEFORE UPDATE ON changes BEGIN SELECT RAISE(ABORT, 'append_only'); END;
CREATE TRIGGER changes_no_delete BEFORE DELETE ON changes BEGIN SELECT RAISE(ABORT, 'append_only'); END;
`

// Format 2 only adds a table. The step is made when the first repeat is saved and not before, so a file without one stays as it was.
// One row is one rule of repeats.ts. 'ended': it is over or was stopped, and stands here only so that the user can go on with it.
// While a rule is running, a program that does not know repeats must not read the file: it would leave the coming months out and show too
// much money. So min_reader and min_writer are 2 as long as one is running, and 1 again when none is.
export const REPEATS_FORMAT = 2
export const FORMAT_2 = `
CREATE TABLE repeats (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id), category TEXT NOT NULL,
  amount TEXT NOT NULL CHECK (length(amount) BETWEEN 1 AND 36 AND amount NOT GLOB '*[^0-9]*' AND substr(amount, 1, 1) <> '0'),
  label TEXT, every_months INTEGER NOT NULL CHECK (every_months BETWEEN 1 AND 12), day INTEGER NOT NULL CHECK (day BETWEEN 1 AND 31),
  first TEXT NOT NULL, last TEXT, days_before INTEGER NOT NULL CHECK (days_before BETWEEN 1 AND 30), counts_from TEXT, budget_id TEXT REFERENCES budgets(id),
  status TEXT NOT NULL CHECK (status IN ('running', 'ended')), revision INTEGER NOT NULL CHECK (revision >= 1), created_at TEXT NOT NULL
) STRICT;
`
