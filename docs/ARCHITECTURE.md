# Architecture notes

## Units (the single most important rule)
| Thing | Stored as | Example |
|---|---|---|
| NPR | integer paisa | NPR 20 = `2000` |
| Gold | integer of 1e-12 gram | 0.000253333333 g = `253333333` |
| Price per gram | integer of 1e-4 NPR | NPR 75,000 = `750000000` |
| Fee rate | parts per million | 5% = `50000` |

## Ledger accounts
| Code | Type | Currency | Meaning |
|---|---|---|---|
| `PAYMENT_CLEARING` | asset | NPR | money received from / paid to customers |
| `PLATFORM_FEE_REVENUE` | revenue | NPR | fees earned |
| `SUPPLIER_SETTLEMENT` | liability | NPR | owed to / from the gold supplier |
| `CUSTOMER_PAYOUT_PAYABLE` | liability | NPR | sale proceeds owed to customers |
| `PLATFORM_GOLD_RESERVE` | asset | GOLD | physical gold held |
| `CUSTOMER_GOLD:<userId>` | liability | GOLD | one per customer |

## Journals
**BUY** (NPR 20, fee 1, gold 0.000253333333 g)
```
NPR : Dr PAYMENT_CLEARING 20.00 | Cr SUPPLIER_SETTLEMENT 19.00 | Cr PLATFORM_FEE_REVENUE 1.00
GOLD: Dr PLATFORM_GOLD_RESERVE g | Cr CUSTOMER_GOLD:<user> g
```
**SELL**
```
GOLD: Dr CUSTOMER_GOLD:<user> g | Cr PLATFORM_GOLD_RESERVE g
NPR : Dr SUPPLIER_SETTLEMENT gross | Cr CUSTOMER_PAYOUT_PAYABLE payout | Cr PLATFORM_FEE_REVENUE fee
```
**PAYOUT** (admin marks bank transfer done)
```
NPR : Dr CUSTOMER_PAYOUT_PAYABLE amount | Cr PAYMENT_CLEARING amount
```
Corrections are new REVERSAL/ADJUSTMENT journals; never edits.

## Known simplifications to revisit with your accountant/lawyer
- `SUPPLIER_SETTLEMENT` models gold "bought from the supplier" at purchase. How and when you actually buy physical gold (pooled batches vs per-order) is an open business decision and will change this flow.
- Rounding residue (a few 1e-12 g or paisa) is not yet booked to a dedicated rounding account.
- The ledger reserve is a bookkeeping number, not proof of physical gold.
