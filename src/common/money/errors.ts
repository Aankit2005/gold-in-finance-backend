export type DomainErrorCode =
  | 'INVALID_AMOUNT'
  | 'INVALID_PRICE'
  | 'INVALID_FEE_RATE'
  | 'BELOW_MIN_AMOUNT'
  | 'ABOVE_MAX_AMOUNT'
  | 'BELOW_MIN_GOLD'
  | 'ABOVE_MAX_GOLD'
  | 'GOLD_AMOUNT_TOO_SMALL'
  | 'TRADING_UNAVAILABLE'
  | 'MODE_DISABLED'
  | 'QUOTE_NOT_FOUND'
  | 'QUOTE_EXPIRED'
  | 'QUOTE_USED'
  | 'INSUFFICIENT_GOLD'
  | 'KYC_REQUIRED'
  | 'ORDER_NOT_PAYABLE'
  | 'LARGE_PRICE_CHANGE'
  | 'INVALID_SETTING'
  | 'INVALID_BANK_ACCOUNT'
  | 'REDEMPTION_DISABLED'
  | 'BELOW_MIN_REDEMPTION'
  | 'INSUFFICIENT_PHYSICAL_INVENTORY'
  | 'KYC_DOCUMENTS_REQUIRED'
  | 'INVALID_FILE'
  | 'FILE_TOO_LARGE';

/** A business-rule violation that is safe to show to the customer. */
export class DomainError extends Error {
  constructor(
    public readonly code: DomainErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'DomainError';
  }
}
