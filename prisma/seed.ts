/* Run with:  npm run db:seed   (safe to re-run) */
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { TOLA_GRAMS_UNITS, pricePerTolaToPricePerGram } from '../src/common/money';
import { seedAdmin } from '../src/modules/admin/seed-admin';
import { SYSTEM_ACCOUNTS } from '../src/modules/ledger/system-accounts';
import { SETTING_DEFS } from '../src/modules/settings/settings.definitions';

const prisma = new PrismaClient();

async function main() {
  const adminResult = await seedAdmin(prisma, {
    email: process.env.ADMIN_EMAIL,
    password: process.env.ADMIN_PASSWORD,
    phone: process.env.ADMIN_PHONE,
    fullName: process.env.ADMIN_FULL_NAME,
  });
  console.log(adminResult.message);

  for (const def of SYSTEM_ACCOUNTS) {
    await prisma.ledgerAccount.upsert({
      where: { code: def.code },
      update: {},
      create: { code: def.code, name: def.name, type: def.type, currency: def.currency },
    });
  }

  for (const [key, def] of Object.entries(SETTING_DEFS)) {
    await prisma.systemSetting.upsert({ where: { key }, update: {}, create: { key, value: def.default } });
  }

  if ((await prisma.goldRate.count()) === 0) {
    const perTolaPaisa = 28_400_000n; // NPR 2,84,000 per tola. DEMO FIGURE ONLY, not a real rate.
    await prisma.goldRate.create({
      data: {
        perTolaPaisa,
        perGramUnits: pricePerTolaToPricePerGram(perTolaPaisa),
        tolaGramsUnits: TOLA_GRAMS_UNITS,
        source: 'DEMO_SEED',
        effectiveFrom: new Date(),
      },
    });
    console.log('Created a DEMO gold rate. Publish the real FENEGOSIDA rate from the admin API.');
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
