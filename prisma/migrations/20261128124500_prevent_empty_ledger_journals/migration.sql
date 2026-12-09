-- Migration: 20261128124500_prevent_empty_ledger_journals
-- Implements DB-01-F: Enforce at the database level that every ledger_journal contains at least one entry at COMMIT.

BEGIN;

-- 1) Acquire exclusive lock on ledger_journals to prevent concurrent inserts during migration.
-- Waits for any in-flight write transactions to finish, then blocks new concurrent writes until COMMIT.
LOCK TABLE ledger_journals IN SHARE ROW EXCLUSIVE MODE;

-- 2) Preflight check: Verify no existing empty journals exist before installing the constraint.
-- Fails immediately if empty journals are detected, rolling back the transaction.
DO $$
DECLARE
  empty_count INTEGER;
BEGIN
  SELECT COUNT(*)
  INTO empty_count
  FROM ledger_journals j
  WHERE NOT EXISTS (
    SELECT 1 FROM ledger_entries e WHERE e."journalId" = j.id
  );

  IF empty_count > 0 THEN
    RAISE EXCEPTION 'Cannot install empty journal constraint: found % existing empty journal(s). Financial records must be audited manually.', empty_count;
  END IF;
END $$;

-- 3) Function to verify that a journal has associated entries at commit time
CREATE OR REPLACE FUNCTION check_journal_has_entries() RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM ledger_entries WHERE "journalId" = NEW.id
  ) THEN
    RAISE EXCEPTION 'Journal % has no entries. Every journal must contain balanced ledger entries.', NEW.id;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

-- 4) Deferred constraint trigger on ledger_journals
-- Evaluated at COMMIT time so that journals and their child entries can be inserted in the same transaction.
DROP TRIGGER IF EXISTS ledger_journals_has_entries ON ledger_journals;
CREATE CONSTRAINT TRIGGER ledger_journals_has_entries
  AFTER INSERT ON ledger_journals
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_journal_has_entries();

COMMIT;
