-- Standalone SQL script (safe to re-run).
-- Database-level guarantees that do not depend on application code being correct.

BEGIN;

-- 1) Posted ledger records can never be changed or removed.
CREATE OR REPLACE FUNCTION forbid_ledger_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Ledger records are immutable (% on %). Post a reversal instead.', TG_OP, TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS ledger_entries_immutable ON ledger_entries;
CREATE TRIGGER ledger_entries_immutable
  BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION forbid_ledger_mutation();

DROP TRIGGER IF EXISTS ledger_journals_immutable ON ledger_journals;
CREATE TRIGGER ledger_journals_immutable
  BEFORE UPDATE OR DELETE ON ledger_journals
  FOR EACH ROW EXECUTE FUNCTION forbid_ledger_mutation();

DROP TRIGGER IF EXISTS ledger_entries_no_truncate ON ledger_entries;
CREATE TRIGGER ledger_entries_no_truncate
  BEFORE TRUNCATE ON ledger_entries
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_ledger_mutation();

-- DB-01-B: Add TRUNCATE protection for ledger_journals
DROP TRIGGER IF EXISTS ledger_journals_no_truncate ON ledger_journals;
CREATE TRIGGER ledger_journals_no_truncate
  BEFORE TRUNCATE ON ledger_journals
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_ledger_mutation();

-- 2) Every journal must balance (debits = credits) per currency, checked at COMMIT.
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

-- 3) Value constraints.
ALTER TABLE ledger_entries DROP CONSTRAINT IF EXISTS ledger_entries_amount_positive;
ALTER TABLE ledger_entries ADD CONSTRAINT ledger_entries_amount_positive CHECK (amount > 0);

ALTER TABLE gold_wallets DROP CONSTRAINT IF EXISTS gold_wallets_non_negative;
ALTER TABLE gold_wallets ADD CONSTRAINT gold_wallets_non_negative CHECK ("availableUnits" >= 0 AND "reservedUnits" >= 0 AND "costBasisPaisa" >= 0 AND "feesBasisPaisa" >= 0);

-- 4) Empty journal protection (DB-01-F): every journal must have at least one entry at COMMIT.
LOCK TABLE ledger_journals IN SHARE ROW EXCLUSIVE MODE;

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

DROP TRIGGER IF EXISTS ledger_journals_has_entries ON ledger_journals;
CREATE CONSTRAINT TRIGGER ledger_journals_has_entries
  AFTER INSERT ON ledger_journals
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_journal_has_entries();

-- 5) Ledger entry / account currency safeguard (20261208203000_ledger_entry_account_currency_safeguard).
LOCK TABLE ledger_accounts IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE ledger_entries IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE
  mismatch_count INTEGER;
BEGIN
  SELECT COUNT(*)
  INTO mismatch_count
  FROM ledger_entries e
  LEFT JOIN ledger_accounts a ON a.id = e."accountId"
  WHERE a.id IS NULL
     OR e.currency IS DISTINCT FROM a.currency;

  IF mismatch_count > 0 THEN
    RAISE EXCEPTION 'Cannot install ledger entry/account currency safeguard: found % existing ledger entry/account currency mismatch(es). Financial records must be audited manually.', mismatch_count;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION check_ledger_entry_account_currency() RETURNS trigger AS $$
DECLARE
  acct_currency "LedgerCurrency";
  acct_code TEXT;
BEGIN
  SELECT currency, code
  INTO acct_currency, acct_code
  FROM ledger_accounts
  WHERE id = NEW."accountId"
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ledger entry % references non-existent ledger account %.', NEW.id, NEW."accountId";
  END IF;

  IF NEW.currency IS DISTINCT FROM acct_currency THEN
    RAISE EXCEPTION 'Ledger entry currency mismatch for entry % in journal %: entry currency % does not match account % (%) currency %.',
      NEW.id, NEW."journalId", NEW.currency, NEW."accountId", acct_code, acct_currency;
  END IF;

  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS ledger_entries_account_currency_match ON ledger_entries;
CREATE CONSTRAINT TRIGGER ledger_entries_account_currency_match
  AFTER INSERT ON ledger_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_ledger_entry_account_currency();

CREATE OR REPLACE FUNCTION forbid_ledger_account_currency_change() RETURNS trigger AS $$
BEGIN
  IF NEW.currency IS DISTINCT FROM OLD.currency THEN
    IF EXISTS (
      SELECT 1
      FROM ledger_entries
      WHERE "accountId" = OLD.id
    ) THEN
      RAISE EXCEPTION 'Cannot change currency of ledger account % (%) from % to % because ledger entries already reference this account.',
        OLD.id, OLD.code, OLD.currency, NEW.currency;
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS ledger_accounts_currency_immutable_once_used ON ledger_accounts;
CREATE TRIGGER ledger_accounts_currency_immutable_once_used
  BEFORE UPDATE ON ledger_accounts
  FOR EACH ROW EXECUTE FUNCTION forbid_ledger_account_currency_change();

COMMIT;
