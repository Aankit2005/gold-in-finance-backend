# Try the full DEMO flow (replace values; use Swagger at /docs or curl)

Base URL: `http://localhost:3000/api/v1`

1. **Admin login** `POST /auth/login` `{ "identifier": ADMIN_EMAIL or ADMIN_PHONE, "password": ADMIN_PASSWORD }` → copy `accessToken` (call it ADMIN).
2. **Publish today's rate** `POST /admin/gold-rates` (Bearer ADMIN) `{ "perTolaNpr": "284000" }`  *(use the real FENEGOSIDA number)*
3. **Register a customer** `POST /auth/register` `{ "fullName", "email", "phone": "9812345678", "password" }` (phone is required) → response includes `demoOtp` (DEMO only).
4. `POST /auth/verify-otp` `{ "identifier": phone or email, "code" }`, then `POST /auth/login` `{ "identifier": phone or email, "password" }` → CUSTOMER token.
5. **KYC** upload photos `POST /kyc/documents` (multipart: `type`=ID_FRONT / ID_BACK / SELFIE, `file`=JPEG/PNG), then `POST /kyc` (customer); admin views photos `GET /admin/kyc/{userId}/documents`, then `POST /admin/kyc/{userId}/approve`.
6. **Quote** `POST /gold/quotes/buy` `{ "mode": "MONEY", "amount": "20" }` → shows fee, net value, grams, `quoteId`, expiry.
7. **Order** `POST /orders/buy` `{ "quoteId": "..." }` with header `Idempotency-Key: any-unique-string` → returns `payment.reference`.
8. **Pay (DEMO)** `POST /demo/payments/{reference}/simulate` `{ "outcome": "SUCCEEDED" }`
9. `GET /wallet` → grams, estimated cash-out, P/L.  `GET /transactions`.
10. **Sell**: `POST /bank-accounts`, `POST /gold/quotes/sell`, `POST /orders/sell` `{ "quoteId", "bankAccountId" }` + `Idempotency-Key`.
11. **Admin**: `GET /admin/withdrawals?status=PENDING`, `POST /admin/withdrawals/{id}/mark-paid` `{ "reference": "BANK-TXN-1" }`.
12. `GET /admin/dashboard` and `GET /admin/reconciliation` should show `MATCH`.
