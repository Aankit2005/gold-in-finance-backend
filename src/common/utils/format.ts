import { GOLD_SCALE, NPR_SCALE, PRICE_SCALE, formatScaled } from '../money';

export const nprStr = (paisa: bigint): string => formatScaled(paisa, NPR_SCALE);
export const gramsStr = (units: bigint): string => formatScaled(units, GOLD_SCALE);
export const priceStr = (units: bigint): string => formatScaled(units, PRICE_SCALE);
