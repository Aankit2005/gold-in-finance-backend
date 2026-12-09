import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { LedgerService } from './ledger.service';

const integrationDbUrl = process.env.INTEGRATION_DATABASE_URL;
const describeIfPg = integrationDbUrl ? describe : describe.skip;

describeIfPg('Ledger Entry & Account Currency Safeguard (PostgreSQL Integration)', () => {
  let prisma: PrismaClient;
  let ledger: LedgerService;

  let nprClearingId: string;
  let nprRevenueId: string;
  let goldReserveId: string;
  let goldLiabilityId: string;

  beforeAll(async () => {
    prisma = new PrismaClient({
      datasources: {
        db: { url: integrationDbUrl },
      },
    });
    await prisma.$connect();
    ledger = new LedgerService(prisma as unknown as PrismaService);

    // Ensure baseline test accounts exist (2 NPR, 2 GOLD)
    const runTag = randomUUID().slice(0, 8);
    const npr1 = await prisma.ledgerAccount.create({
      data: {
        code: `TEST_NPR_A_${runTag}`,
        name: 'Test NPR Account A',
        type: 'ASSET',
        currency: 'NPR',
      },
    });
    const npr2 = await prisma.ledgerAccount.create({
      data: {
        code: `TEST_NPR_B_${runTag}`,
        name: 'Test NPR Account B',
        type: 'REVENUE',
        currency: 'NPR',
      },
    });
    const gold1 = await prisma.ledgerAccount.create({
      data: {
        code: `TEST_GOLD_A_${runTag}`,
        name: 'Test GOLD Account A',
        type: 'ASSET',
        currency: 'GOLD',
      },
    });
    const gold2 = await prisma.ledgerAccount.create({
      data: {
        code: `TEST_GOLD_B_${runTag}`,
        name: 'Test GOLD Account B',
        type: 'LIABILITY',
        currency: 'GOLD',
      },
    });

    nprClearingId = npr1.id;
    nprRevenueId = npr2.id;
    goldReserveId = gold1.id;
    goldLiabilityId = gold2.id;
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.$disconnect();
    }
  });

  it('installs the deferred constraint trigger on ledger_entries and update trigger on ledger_accounts', async () => {
    const triggers = await prisma.$queryRaw<
      Array<{ tgname: string; tgdeferrable: boolean; tginitdeferred: boolean; relname: string }>
    >`
      SELECT t.tgname, t.tgdeferrable, t.tginitdeferred, c.relname
      FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      WHERE NOT t.tgisinternal
        AND t.tgname IN ('ledger_entries_account_currency_match', 'ledger_accounts_currency_immutable_once_used')
      ORDER BY t.tgname
    `;

    expect(triggers).toEqual([
      {
        tgname: 'ledger_accounts_currency_immutable_once_used',
        tgdeferrable: false,
        tginitdeferred: false,
        relname: 'ledger_accounts',
      },
      {
        tgname: 'ledger_entries_account_currency_match',
        tgdeferrable: true,
        tginitdeferred: true,
        relname: 'ledger_entries',
      },
    ]);
  });

  it('allows valid NPR entries against NPR accounts', async () => {
    const idemKey = `test-valid-npr-${randomUUID()}`;
    const journalId = await prisma.$transaction((tx) =>
      ledger.postJournal(tx, {
        type: 'ADJUSTMENT',
        referenceType: 'TEST',
        referenceId: idemKey,
        idempotencyKey: idemKey,
        description: 'Valid NPR balanced journal',
        lines: [
          { accountId: nprClearingId, currency: 'NPR', direction: 'DEBIT', amount: 1000n },
          { accountId: nprRevenueId, currency: 'NPR', direction: 'CREDIT', amount: 1000n },
        ],
      }),
    );

    const entries = await prisma.ledgerEntry.findMany({ where: { journalId } });
    expect(entries).toHaveLength(2);
    expect(entries.every((e) => e.currency === 'NPR')).toBe(true);
  });

  it('allows valid GOLD entries against GOLD accounts', async () => {
    const idemKey = `test-valid-gold-${randomUUID()}`;
    const journalId = await prisma.$transaction((tx) =>
      ledger.postJournal(tx, {
        type: 'ADJUSTMENT',
        referenceType: 'TEST',
        referenceId: idemKey,
        idempotencyKey: idemKey,
        description: 'Valid GOLD balanced journal',
        lines: [
          { accountId: goldReserveId, currency: 'GOLD', direction: 'DEBIT', amount: 5_000_000_000_000n },
          { accountId: goldLiabilityId, currency: 'GOLD', direction: 'CREDIT', amount: 5_000_000_000_000n },
        ],
      }),
    );

    const entries = await prisma.ledgerEntry.findMany({ where: { journalId } });
    expect(entries).toHaveLength(2);
    expect(entries.every((e) => e.currency === 'GOLD')).toBe(true);
  });

  it('rejects an NPR entry against a GOLD account at commit and rolls back the journal', async () => {
    const idemKey = `test-npr-on-gold-${randomUUID()}`;

    await expect(
      prisma.$transaction((tx) =>
        ledger.postJournal(tx, {
          type: 'ADJUSTMENT',
          referenceType: 'TEST',
          referenceId: idemKey,
          idempotencyKey: idemKey,
          description: 'Mismatched NPR entry on GOLD account',
          lines: [
            { accountId: nprClearingId, currency: 'NPR', direction: 'DEBIT', amount: 500n },
            { accountId: goldReserveId, currency: 'NPR', direction: 'CREDIT', amount: 500n },
          ],
        }),
      ),
    ).rejects.toThrow(/currency mismatch.*entry currency NPR does not match account .* currency GOLD/i);

    const journal = await prisma.ledgerJournal.findUnique({ where: { idempotencyKey: idemKey } });
    expect(journal).toBeNull();
  });

  it('rejects a GOLD entry against an NPR account at commit and rolls back the journal', async () => {
    const idemKey = `test-gold-on-npr-${randomUUID()}`;

    await expect(
      prisma.$transaction((tx) =>
        ledger.postJournal(tx, {
          type: 'ADJUSTMENT',
          referenceType: 'TEST',
          referenceId: idemKey,
          idempotencyKey: idemKey,
          description: 'Mismatched GOLD entry on NPR account',
          lines: [
            { accountId: goldReserveId, currency: 'GOLD', direction: 'DEBIT', amount: 1_000_000_000n },
            { accountId: nprRevenueId, currency: 'GOLD', direction: 'CREDIT', amount: 1_000_000_000n },
          ],
        }),
      ),
    ).rejects.toThrow(/currency mismatch.*entry currency GOLD does not match account .* currency NPR/i);

    const journal = await prisma.ledgerJournal.findUnique({ where: { idempotencyKey: idemKey } });
    expect(journal).toBeNull();
  });

  it('defers the currency check until COMMIT rather than failing immediately on INSERT', async () => {
    const idemKey = `test-deferred-${randomUUID()}`;

    // Inside the transaction, the INSERT itself completes without raising immediately;
    // the PostgreSQL deferred constraint trigger raises when COMMIT runs.
    let insertCompletedBeforeCommit = false;
    await expect(
      prisma.$transaction(async (tx) => {
        await ledger.postJournal(tx, {
          type: 'ADJUSTMENT',
          referenceType: 'TEST',
          referenceId: idemKey,
          idempotencyKey: idemKey,
          description: 'Deferred trigger timing verification',
          lines: [
            { accountId: nprClearingId, currency: 'NPR', direction: 'DEBIT', amount: 100n },
            { accountId: goldReserveId, currency: 'NPR', direction: 'CREDIT', amount: 100n },
          ],
        });
        insertCompletedBeforeCommit = true;
      }),
    ).rejects.toThrow(/currency mismatch/i);

    expect(insertCompletedBeforeCommit).toBe(true);
  });

  it('prevents changing an account currency after ledger entries reference it', async () => {
    await expect(
      prisma.ledgerAccount.update({
        where: { id: nprClearingId },
        data: { currency: 'GOLD' },
      }),
    ).rejects.toThrow(/Cannot change currency of ledger account .* from NPR to GOLD because ledger entries already reference this account/i);

    const account = await prisma.ledgerAccount.findUniqueOrThrow({ where: { id: nprClearingId } });
    expect(account.currency).toBe('NPR');
  });

  it('permits updating account name and metadata when currency is unchanged, even with existing entries', async () => {
    const newName = `Updated Clearing ${randomUUID().slice(0, 6)}`;
    const updatedNameOnly = await prisma.ledgerAccount.update({
      where: { id: nprClearingId },
      data: { name: newName },
    });
    expect(updatedNameOnly.name).toBe(newName);
    expect(updatedNameOnly.currency).toBe('NPR');

    const newName2 = `Updated Clearing Again ${randomUUID().slice(0, 6)}`;
    const updatedWithSameCurrency = await prisma.ledgerAccount.update({
      where: { id: nprClearingId },
      data: { name: newName2, currency: 'NPR' },
    });
    expect(updatedWithSameCurrency.name).toBe(newName2);
    expect(updatedWithSameCurrency.currency).toBe('NPR');
  });

  it('allows changing an unused account currency before entries exist, then locks it once referenced', async () => {
    const tag = randomUUID().slice(0, 8);
    const unused = await prisma.ledgerAccount.create({
      data: {
        code: `TEST_UNUSED_${tag}`,
        name: 'Initially NPR',
        type: 'ASSET',
        currency: 'NPR',
      },
    });

    // Allowed while zero entries reference the account
    const switched = await prisma.ledgerAccount.update({
      where: { id: unused.id },
      data: { currency: 'GOLD', name: 'Switched to GOLD' },
    });
    expect(switched.currency).toBe('GOLD');

    // Now post a GOLD entry referencing it
    const idemKey = `test-lock-after-use-${tag}`;
    await prisma.$transaction((tx) =>
      ledger.postJournal(tx, {
        type: 'ADJUSTMENT',
        referenceType: 'TEST',
        referenceId: idemKey,
        idempotencyKey: idemKey,
        description: 'Reference newly switched GOLD account',
        lines: [
          { accountId: switched.id, currency: 'GOLD', direction: 'DEBIT', amount: 250_000n },
          { accountId: goldLiabilityId, currency: 'GOLD', direction: 'CREDIT', amount: 250_000n },
        ],
      }),
    );

    // Changing currency back must now fail
    await expect(
      prisma.ledgerAccount.update({
        where: { id: switched.id },
        data: { currency: 'NPR' },
      }),
    ).rejects.toThrow(/Cannot change currency of ledger account/i);
  });

  it('preserves existing ledger immutability and balanced-journal protections', async () => {
    const idemKey = `test-existing-protections-${randomUUID()}`;
    const journalId = await prisma.$transaction((tx) =>
      ledger.postJournal(tx, {
        type: 'ADJUSTMENT',
        referenceType: 'TEST',
        referenceId: idemKey,
        idempotencyKey: idemKey,
        description: 'Entry for immutability check',
        lines: [
          { accountId: nprClearingId, currency: 'NPR', direction: 'DEBIT', amount: 250n },
          { accountId: nprRevenueId, currency: 'NPR', direction: 'CREDIT', amount: 250n },
        ],
      }),
    );

    const entry = await prisma.ledgerEntry.findFirstOrThrow({ where: { journalId } });

    // 1) Ledger entry UPDATE and DELETE must fail
    await expect(
      prisma.$executeRaw`UPDATE ledger_entries SET amount = 999 WHERE id = ${entry.id}`,
    ).rejects.toThrow(/Ledger records are immutable/i);

    await expect(
      prisma.$executeRaw`DELETE FROM ledger_entries WHERE id = ${entry.id}`,
    ).rejects.toThrow(/Ledger records are immutable/i);

    // 2) Ledger journal UPDATE and DELETE must fail
    await expect(
      prisma.$executeRaw`UPDATE ledger_journals SET description = 'tampered' WHERE id = ${journalId}`,
    ).rejects.toThrow(/Ledger records are immutable/i);

    await expect(
      prisma.$executeRaw`DELETE FROM ledger_journals WHERE id = ${journalId}`,
    ).rejects.toThrow(/Ledger records are immutable/i);

    // 3) Unbalanced journal with matching currencies must still fail at COMMIT
    const unbalancedId = randomUUID();
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.$executeRaw`
          INSERT INTO ledger_journals (id, type, "referenceType", "referenceId", "idempotencyKey", description)
          VALUES (${unbalancedId}, 'ADJUSTMENT', 'TEST', ${unbalancedId}, ${`unbal-${unbalancedId}`}, 'Unbalanced')
        `;
        await tx.$executeRaw`
          INSERT INTO ledger_entries (id, "journalId", "accountId", currency, direction, amount)
          VALUES
            (${randomUUID()}, ${unbalancedId}, ${nprClearingId}, 'NPR'::"LedgerCurrency", 'DEBIT'::"LedgerDirection", 500),
            (${randomUUID()}, ${unbalancedId}, ${nprRevenueId}, 'NPR'::"LedgerCurrency", 'CREDIT'::"LedgerDirection", 400)
        `;
      }),
    ).rejects.toThrow(/Journal .* is unbalanced in NPR/i);

    // 4) Empty journal must still fail at COMMIT
    const emptyId = randomUUID();
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.$executeRaw`
          INSERT INTO ledger_journals (id, type, "referenceType", "referenceId", "idempotencyKey", description)
          VALUES (${emptyId}, 'ADJUSTMENT', 'TEST', ${emptyId}, ${`empty-${emptyId}`}, 'Empty journal')
        `;
      }),
    ).rejects.toThrow(/Journal .* has no entries/i);

    // 5) Non-positive entry amount must still fail CHECK constraint
    await expect(
      prisma.$transaction(async (tx) => {
        const jid = randomUUID();
        await tx.$executeRaw`
          INSERT INTO ledger_journals (id, type, "referenceType", "referenceId", "idempotencyKey", description)
          VALUES (${jid}, 'ADJUSTMENT', 'TEST', ${jid}, ${`nonpos-${jid}`}, 'Non-positive amount')
        `;
        await tx.$executeRaw`
          INSERT INTO ledger_entries (id, "journalId", "accountId", currency, direction, amount)
          VALUES (${randomUUID()}, ${jid}, ${nprClearingId}, 'NPR'::"LedgerCurrency", 'DEBIT'::"LedgerDirection", 0)
        `;
      }),
    ).rejects.toThrow(/ledger_entries_amount_positive/i);
  });

  it('aborts migration preflight check if existing ledger entries have mismatched account currency', async () => {
    const schemaName = `preflight_test_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const migrationSql = fs.readFileSync(
      path.resolve(
        __dirname,
        '../../../prisma/migrations/20261208203000_ledger_entry_account_currency_safeguard/migration.sql',
      ),
      'utf8',
    );
    // Extract the exact preflight DO $$ ... $$; block from migration.sql so it executes
    // as a single statement over Prisma's extended query protocol.
    const preflightMatch = migrationSql.match(/DO \$\$[\s\S]*?END \$\$;/);
    if (!preflightMatch) {
      throw new Error('Could not locate preflight DO block in migration.sql');
    }
    const preflightBlock = preflightMatch[0];

    try {
      await prisma.$executeRawUnsafe(`CREATE SCHEMA "${schemaName}"`);
      await prisma.$executeRawUnsafe(`CREATE TYPE "${schemaName}"."LedgerCurrency" AS ENUM ('NPR', 'GOLD')`);
      await prisma.$executeRawUnsafe(`
        CREATE TABLE "${schemaName}".ledger_accounts (
          id TEXT PRIMARY KEY,
          code TEXT UNIQUE NOT NULL,
          name TEXT NOT NULL,
          currency "${schemaName}"."LedgerCurrency" NOT NULL
        )
      `);
      await prisma.$executeRawUnsafe(`
        CREATE TABLE "${schemaName}".ledger_entries (
          id TEXT PRIMARY KEY,
          "journalId" TEXT NOT NULL,
          "accountId" TEXT NOT NULL REFERENCES "${schemaName}".ledger_accounts(id),
          currency "${schemaName}"."LedgerCurrency" NOT NULL
        )
      `);
      await prisma.$executeRawUnsafe(`
        INSERT INTO "${schemaName}".ledger_accounts (id, code, name, currency)
        VALUES ('acc-1', 'CORRUPT_TEST', 'Corrupt Test', 'NPR'::"${schemaName}"."LedgerCurrency")
      `);
      await prisma.$executeRawUnsafe(`
        INSERT INTO "${schemaName}".ledger_entries (id, "journalId", "accountId", currency)
        VALUES ('ent-1', 'j-1', 'acc-1', 'GOLD'::"${schemaName}"."LedgerCurrency")
      `);

      await expect(
        prisma.$transaction(async (tx) => {
          await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${schemaName}", public`);
          await tx.$executeRawUnsafe(preflightBlock);
        }),
      ).rejects.toThrow(/Cannot install ledger entry\/account currency safeguard: found 1 existing ledger entry\/account currency mismatch\(es\)/i);
    } finally {
      await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
    }
  });
});
