export const SYSTEM_ACCOUNTS = [
  { code: 'PAYMENT_CLEARING', name: 'Payment clearing (money received from / paid to customers)', type: 'ASSET', currency: 'NPR' },
  { code: 'PLATFORM_FEE_REVENUE', name: 'Platform fee revenue', type: 'REVENUE', currency: 'NPR' },
  { code: 'SUPPLIER_SETTLEMENT', name: 'Supplier settlement (owed to / from gold supplier)', type: 'LIABILITY', currency: 'NPR' },
  { code: 'CUSTOMER_PAYOUT_PAYABLE', name: 'Sale proceeds owed to customers', type: 'LIABILITY', currency: 'NPR' },
  { code: 'PLATFORM_GOLD_RESERVE', name: 'Physical gold held for customers', type: 'ASSET', currency: 'GOLD' },
] as const;

export type SystemAccountCode = (typeof SYSTEM_ACCOUNTS)[number]['code'];
