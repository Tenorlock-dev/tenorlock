-- The public holder lab's own database (tenorlock-holder-lab). Disposable state only: hashed single-use nonces,
-- per-day pass counters and a per-day RPC counter. No address, signature or message is ever stored here.
-- The counters carry hard upper bounds above any configurable cap, so a faulty WHERE clause cannot spend without limit.
CREATE TABLE lab_challenge (
  nonce_hash TEXT PRIMARY KEY NOT NULL CHECK (length(nonce_hash) = 64),
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);
CREATE TABLE lab_issue (
  day TEXT NOT NULL CHECK (length(day) = 10),
  address_key TEXT NOT NULL CHECK (length(address_key) = 64),
  count INTEGER NOT NULL CHECK (count BETWEEN 0 AND 5),
  PRIMARY KEY (day, address_key)
);
CREATE TABLE lab_rpc_spend (
  day TEXT PRIMARY KEY NOT NULL CHECK (length(day) = 10),
  used INTEGER NOT NULL CHECK (used BETWEEN 1 AND 200000)
);
