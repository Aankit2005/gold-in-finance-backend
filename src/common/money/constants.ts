/**
 * Fixed-point scales. Every monetary or gold value in the system is an integer
 * count of the smallest unit (a BigInt). No floating point is used anywhere.
 */

/** NPR amounts customers pay or receive: integer paisa (1 NPR = 100 paisa). */
export const NPR_SCALE = 2;

/** Gold quantity: integer count of 1e-12 gram. */
export const GOLD_SCALE = 12;

/** Price of 1 gram in NPR: integer count of 1e-4 NPR. */
export const PRICE_SCALE = 4;

/** Fee rates are stored as parts-per-million of a fraction (5% = 50_000). */
export const PPM = 1_000_000n;
/** A percent string such as "5" or "2.5" is parsed with this many decimals. */
export const RATE_PERCENT_SCALE = 4;

/**
 * Tola -> gram. SINGLE SOURCE OF TRUTH.
 * 11.6638038 g, expressed with 7 decimals. (Nepal's market often rounds this to
 * 11.664 g; the blueprint specifies 11.6638038. Confirm which one FENEGOSIDA's
 * per-tola rate is meant to be divided by before going live.)
 */
export const TOLA_GRAMS_SCALE = 7;
export const TOLA_GRAMS_UNITS = 116_638_038n;

export const pow10 = (n: number): bigint => 10n ** BigInt(n);

/**
 * gold_units * price_units / GOLD_PRICE_DIVISOR = paisa
 * (GOLD_SCALE + PRICE_SCALE - NPR_SCALE = 14)
 */
export const GOLD_PRICE_DIVISOR = pow10(GOLD_SCALE + PRICE_SCALE - NPR_SCALE);
