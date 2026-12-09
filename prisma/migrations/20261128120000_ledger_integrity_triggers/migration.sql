-- Migration: 20261128120000_ledger_integrity_triggers
-- Implements DB-01-A (migration-managed triggers) and DB-01-B (truncate protection for ledger_journals)
-- Database-level guarantees for double-entry ledger immutability and balance enforcement.

-- 1) Function to forbid mutation on immutable ledger tables
CREATE OR REPLACE FUNCTION forbid_ledger_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Ledger records are immutable (% on %). Post a reversal instead.', TG_OP, TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

-- 2) Immutability triggers for ledger_entries (UPDATE, DELETE, TRUNCATE)
DROP TRIGGER IF EXISTS ledger_entries_immutable ON ledger_entries;
CREATE TRIGGER ledger_entries_immutable
  BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION forbid_ledger_mutation();

DROP TRIGGER IF EXISTS ledger_entries_no_truncate ON ledger_entries;
CREATE TRIGGER ledger_entries_no_truncate
  BEFORE TRUNCATE ON ledger_entries
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_ledger_mutation();

-- 3) Immutability triggers for ledger_journals (UPDATE, DELETE, TRUNCATE)
DROP TRIGGER IF EXISTS ledger_journals_immutable ON ledger_journals;
CREATE TRIGGER ledger_journals_immutable
  BEFORE UPDATE OR DELETE ON ledger_journals
  FOR EACH ROW EXECUTE FUNCTION forbid_ledger_mutation();

-- DB-01-B: Add TRUNCATE protection for ledger_journals
DROP TRIGGER IF EXISTS ledger_journals_no_truncate ON ledger_journals;
CREATE TRIGGER ledger_journals_no_truncate
  BEFORE TRUNCATE ON ledger_journals
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_ledger_mutation();

-- 4) Balance enforcement trigger: every journal must balance (debits = credits) per currency, checked at COMMIT
CREATE OR REPLACE FUNCTION check_journal_balanced() RETURNS trigger AS $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT currency,
           SUM(CASE WHEN direction = 'DEBIT' THEN amount ELSE -amount END) AS diff
    FROM ledger_entries
    WHERE "journalId" = NEW."journalId"
    GROUP BY currency
  LOOP
    IF r.diff <> 0 THEN
      RAISE EXCEPTION 'Journal % is unbalanced in %', NEW."journalId", r.currency;
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS ledger_entries_balanced ON ledger_entries;
CREATE CONSTRAINT TRIGGER ledger_entries_balanced
  AFTER INSERT ON ledger_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_journal_balanced();

-- 5) Financial value check constraints
ALTER TABLE ledger_entries DROP CONSTRAINT IF EXISTS ledger_entries_amount_positive;
ALTER TABLE ledger_entries ADD CONSTRAINT ledger_entries_amount_positive CHECK (amount > 0);

ALTER TABLE gold_wallets DROP CONSTRAINT IF EXISTS gold_wallets_non_negative;
ALTER TABLE gold_wallets ADD CONSTRAINT gold_wallets_non_negative CHECK ("availableUnits" >= 0 AND "reservedUnits" >= 0 AND "costBasisPaisa" >= 0 AND "feesBasisPaisa" >= 0);
