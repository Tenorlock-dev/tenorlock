-- D33: the ledger records CONTROL's narrowing-chain position after each narrowing change it mirrors (in the same
-- batch as the mirror rows). At recovery, a ledger whose position equals the checkpoint's still holds every change
-- the checkpoint confirmed, so a control-only restore can be reconciled from the ledger mirror; when neither store
-- reaches the checkpoint, the changes are lost and every credential is re-issued.
ALTER TABLE control_sync ADD COLUMN chain_seq INTEGER NOT NULL DEFAULT 0 CHECK (chain_seq >= 0);
ALTER TABLE control_sync ADD COLUMN chain_head TEXT NOT NULL DEFAULT '0000000000000000000000000000000000000000000000000000000000000000' CHECK (length(chain_head) = 64);
