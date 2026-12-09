-- Migration: 20261208203000_ledger_entry_account_currency_safeguard
-- Database-level safeguard ensuring every ledger entry uses the same currency
-- as its referenced ledger account, and preventing account currency changes once referenced.

BEGIN;

-- 1) Acquire exclusive write locks in consistent parent -> child order to prevent
-- concurrent writes between the preflight integrity check and trigger installation.
LOCK TABLE ledger_accounts IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE ledger_entries IN SHARE ROW EXCLUSIVE MODE;

-- 2) Preflight check: abort immediately if any existing ledger entry disagrees with
-- its referenced ledger account's currency. Never silently mutate financial records.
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

-- 3) Deferred constraint trigger on ledger_entries (AFTER INSERT):
-- At transaction COMMIT, verify that the inserted entry's currency matches the
-- referenced ledger account's currency. FOR SHARE prevents concurrent updates to
-- the account's currency while allowing concurrent ledger entry inserts.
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

-- 4) Protect ledger_accounts currency integrity once entries reference the account.
-- Normal updates to name or other metadata (where currency is unchanged) remain permitted.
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
