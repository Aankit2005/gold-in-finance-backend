import { TOLA_GRAMS_SCALE, TOLA_GRAMS_UNITS, pow10 } from './constants';
import { floorDiv, roundHalfUpDiv } from './bigint-math';

const TOLA_DIVISOR = pow10(TOLA_GRAMS_SCALE);

/** Gold units (1e-12 g) -> tola, also scaled by 1e-12. Rounded down; display only. */
export function goldUnitsToTolaUnits(goldUnits: bigint): bigint {
  return floorDiv(goldUnits * TOLA_DIVISOR, TOLA_GRAMS_UNITS);
}

/** Tola (scaled 1e-12) -> gold units (1e-12 g). Rounded down. */
export function tolaUnitsToGoldUnits(tolaUnits: bigint): bigint {
  return floorDiv(tolaUnits * TOLA_GRAMS_UNITS, TOLA_DIVISOR);
}

/**
 * Per-tola price (paisa) -> per-gram price (1e-4 NPR). Half-up.
 * This is how a published FENEGOSIDA per-tola rate becomes the internal per-gram price.
 */
export function pricePerTolaToPricePerGram(pricePerTolaPaisa: bigint): bigint {
  return roundHalfUpDiv(pricePerTolaPaisa * 100n * TOLA_DIVISOR, TOLA_GRAMS_UNITS);
}

/** Per-gram price (1e-4 NPR) -> per-tola price (paisa). Half-up. Display only. */
export function pricePerGramToPricePerTola(pricePerGramUnits: bigint): bigint {
  return roundHalfUpDiv(pricePerGramUnits * TOLA_GRAMS_UNITS, TOLA_DIVISOR * 100n);
}
