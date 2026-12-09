# Digital Gold Nepal: Backend

NestJS + TypeScript + PostgreSQL (Prisma) modular monolith. **DEMO mode only**: simulated payments, simulated supplier, demo gold rate. Real-money mode (`APP_MODE=LIVE`) is refused at startup until legal, supplier and payment approvals exist.

> **Status:** the money/gold math, ledger rules, rate-staleness rules and webhook signatures are unit-tested (42 tests).
> The NestJS wiring and Prisma/PostgreSQL code were written without being able to install or run them, so **your first run is the first real test.** Run `npm run typecheck`, `npm test`, then follow the steps below and report any error.

## 1. First-time setup

```bash
# 1) install
npm install

# 2) create your .env, then EDIT it (see section 2)
cp .env.example .env
npm run secret            # prints strong values for JWT_ACCESS_SECRET / MOCK_PAYMENT_WEBHOOK_SECRET

# 3) start Postgres + Redis (needs Docker). Or point DATABASE_URL at your own Postgres.
docker compose up -d

# 4) create tables, add database safety triggers, seed admin + settings + demo rate
npx prisma migrate dev --name init   # if you ran an older version first: npx prisma migrate reset
npm run db:triggers
npm run db:seed

# 5) run
npm run start:dev
```

- API: `http://localhost:3000/api/v1`   |   Swagger docs: `http://localhost:3000/docs`
- Health check: `GET /api/v1/health`
- Tests: `npm test`

### Upgrading from the previous version
```bash
npx prisma migrate dev --name kyc_documents                      # adds the KYC documents table; keeps your data
npm run db:triggers                                              # refreshes the safety constraints
npm run db:seed                                                  # adds the new settings (safe to re-run)
```

## 2. What to put in `.env`

| Variable | What to write |
|---|---|
| `DATABASE_URL` | `postgresql://USER:PASSWORD@HOST:5432/DBNAME` (must match the `POSTGRES_*` values if you use docker-compose) |
| `POSTGRES_USER / PASSWORD / DB` | Used by docker-compose to create the local database |
| `JWT_ACCESS_SECRET` | 32+ random characters (`npm run secret`) |
| `ADMIN_EMAIL` / `ADMIN_PHONE` / `ADMIN_PASSWORD` | Your first super-admin. Log in with email **or** phone + password (password 12+ chars). Created by `npm run db:seed` |
| `MOCK_PAYMENT_WEBHOOK_SECRET` | 16+ random characters. Signs the simulated payment provider's callbacks |
| `CORS_ORIGINS` | Frontend URL(s), comma separated (e.g. the Next.js site) |
| `APP_MODE` | Keep `DEMO` |

`.env` is git-ignored. Never commit it. The seed refuses to run while `ADMIN_PASSWORD` still starts with `CHANGE_ME`.

## 3. Folder structure

```
backend/
├── prisma/
│   ├── schema.prisma            database models (all money = BigInt smallest units)
│   ├── seed.ts                  creates admin, settings, ledger accounts, demo rate
│   └── sql/ledger-integrity.sql DB triggers: immutable ledger, balanced journals, no negative balances
├── src/
│   ├── main.ts                  startup: security headers, CORS, validation, Swagger
│   ├── app.module.ts            wires all modules together
│   ├── config/                  .env validation (fails fast with a readable message)
│   ├── prisma/                  database client
│   ├── common/
│   │   ├── money/               ★ exact BigInt math: parsing, rounding, fees, tola, buy/sell quotes (tested)
│   │   ├── decorators/          @Public, @Roles, @CurrentUser
│   │   ├── guards/              JWT login guard, role guard
│   │   ├── filters/             business errors -> clean 422 responses
│   │   ├── dto/  utils/         pagination, crypto + formatting helpers
│   └── modules/
│       ├── auth/                register, OTP (DEMO), login, refresh rotation, logout
│       ├── users/               /me, trade-eligibility check
│       ├── kyc/                 submit + admin review (DEMO: no document upload)
│       ├── settings/            fees, limits, pause switch (stored in DB, admin editable)
│       ├── gold-pricing/        daily FENEGOSIDA rate, stale/pause rules, history
│       ├── quotes/              time-limited, price-locked buy/sell quotes
│       ├── ledger/              ★ double-entry journals, reconciliation
│       ├── wallet/              balance, valuation, P/L, transaction history
│       ├── orders/              buy order (+payment request), sell order
│       ├── payments/            signed webhook verification, duplicate protection
│       ├── bank-accounts/       customer payout accounts
│       ├── redemptions/         physical gold requests (customer request, admin approve/complete/reject)
│       ├── withdrawals/         admin pays out sale proceeds
│       ├── audit/               audit log of sensitive actions
│       ├── admin/               dashboard, customers, KYC, rates, settings, reconciliation
│       └── health/
└── docs/                        ARCHITECTURE.md, API-WALKTHROUGH.md
```

## 4. Agreed business rules (as implemented)

- Customers trade at the **FENEGOSIDA published rate, 24K fine gold only**. One price for buy and sell; the fee is the only charge.
- Rate is entered by an admin (`POST /admin/gold-rates`, per tola). Effective from publication time, not midnight.
- No new rate yet → **last rate carried forward with a notice**. Trading pauses automatically if the rate is older than `pricing.max_rate_age_hours` (default **72**, editable) or `trading.paused=true`.
- A rate that differs >10% from the previous one is rejected unless `confirmLargeChange=true` (typo protection).
- Buy by money: fee is taken out of the amount paid (NPR 20 → fee 1, gold value 19). Buy by grams: fee is added on top.
- Defaults (all editable in the admin settings): buy fee 5%, sell fee 0%, min NPR 20, max NPR 10,00,000, max 1,000 g.
- Rounding: gold allocated rounds down; fees and amounts paid round up. Defined once in `common/money/gold-math.ts`.
- 1 tola = 11.6638038 g (`common/money/constants.ts`). **Confirm this against FENEGOSIDA's convention.**

## 4b. Physical gold requests

- Customer requests grams (min `redemption.min_grams`, default **5**) for PICKUP or DELIVERY with a location/address. The gold is **reserved** immediately: still owned, but not sellable.
- Admin: **Approve** → **Complete** (gold handed over: posted to the ledger and removed from the wallet) or **Reject** (reserved gold is released). Customer can **Cancel** while PENDING.
- The whole feature is behind the `redemption.enabled` setting (default `true` in DEMO). Switch it off in admin settings until legal, supplier, custody, tax and delivery arrangements are confirmed.
- Password reset: `POST /auth/forgot-password` then `POST /auth/reset-password` (6-digit code, 10 minutes, 5 attempts, signs out all sessions). In DEMO the code is returned in the response.

## 4c. KYC document upload

- Customers upload **ID front, ID back (not for passports) and a selfie** (`POST /kyc/documents`, multipart: text field `type`, file field `file`, JPEG/PNG, max 5 MB). They must be uploaded before `POST /kyc` is accepted (setting `kyc.documents_required`, default `true`).
- The file type is decided by reading the file's first bytes, never from its name or the client's Content-Type. Files get random names, are stored owner-only under `UPLOAD_DIR` (default `./storage`, git-ignored), and **never in the database** (only metadata is).
- Admins list a customer's documents (`GET /admin/kyc/:userId/documents`) and open one (`GET /admin/kyc/documents/:docId/file`, never cached). **Every photo view is written to the audit log.**
- Re-uploading replaces the old photo (and deletes the old file). Uploads are blocked once KYC is approved.
- For production move `UPLOAD_DIR` to private encrypted storage (swap `LocalDiskStorage` for an object-storage class) and confirm Nepal data-residency and retention rules.

## 5. Safety design

- **No floating point anywhere.** DB columns are integers (BigInt). API amounts are decimal *strings*.
- **Ledger is the truth.** Wallet balance is a fast projection; `GET /admin/reconciliation` compares both. Posted ledger rows cannot be updated or deleted (DB trigger); journals must balance per currency (checked in code AND at DB commit).
- **No double-spend.** Selling locks the customer's wallet row (`SELECT … FOR UPDATE`) inside one transaction.
- **Payments:** only a signed server-to-server callback completes a purchase. Duplicate callbacks are ignored (unique event id). Amount mismatches are rejected. A payment arriving after the price lock expired is flagged `REFUND_REQUIRED` and no gold is allocated.
- **Idempotency:** buy/sell orders require an `Idempotency-Key` header; retries return the same order. A quote can be used once.
- **Accounts:** every customer must register with an email **and a phone number** (stored in one canonical form like `+9779812345678`, so one number = one account). Login accepts **phone or email** plus password; OTP verify/resend also accept either.
- **Auth:** bcrypt passwords, account lockout, hashed OTPs with attempt limits, short-lived JWT, rotating refresh tokens with reuse detection, rate limiting, security headers.

## 6. NOT built yet (deliberately)

Physical gold *delivery/handover itself* (the app only records requests; an admin completes them), real eSewa/Khalti/bank adapters, real supplier/custodian integration, a real KYC provider (automatic ID/face checks), real SMS/email OTP (currently printed to the console and returned in the response in DEMO mode), password change while logged in, MFA/re-authentication for admin actions (marked TODO in `admin.controller.ts`), refunds/reversal endpoints, daily payment reconciliation job, vault/reserve verification records, Redis usage (container is provided), notifications, price alerts, Dockerfile/CI.
Legal, NRB/IRD/SEBON, custody and payment-provider approvals remain **open business questions** and must be resolved before any live use.
