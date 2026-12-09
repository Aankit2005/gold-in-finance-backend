-- AlterTable
ALTER TABLE "gold_wallets" ADD COLUMN "feesBasisPaisa" BIGINT NOT NULL DEFAULT 0;

-- Migrate existing wallets using actual historical buy orders and remaining units
WITH wallet_buys AS (
  SELECT 
    b."userId",
    COALESCE(SUM(b."feePaisa"), 0)::BIGINT AS total_fees,
    COALESCE(SUM(b."goldValuePaisa"), 0)::BIGINT AS total_gold_val,
    COALESCE(SUM(b."goldUnits"), 0)::BIGINT AS total_units_bought
  FROM "buy_orders" b
  WHERE b.status = 'COMPLETED'
  GROUP BY b."userId"
)
UPDATE "gold_wallets" w
SET 
  "feesBasisPaisa" = CASE 
    WHEN wb.total_units_bought > 0 AND (w."availableUnits" + w."reservedUnits") > 0 THEN
      CASE 
        WHEN (w."availableUnits" + w."reservedUnits") >= wb.total_units_bought THEN wb.total_fees
        ELSE (wb.total_fees * (w."availableUnits" + w."reservedUnits")) / wb.total_units_bought
      END
    ELSE 0
  END,
  "costBasisPaisa" = CASE 
    WHEN wb.total_units_bought > 0 AND (w."availableUnits" + w."reservedUnits") > 0 THEN
      CASE 
        WHEN (w."availableUnits" + w."reservedUnits") >= wb.total_units_bought THEN wb.total_gold_val
        ELSE (wb.total_gold_val * (w."availableUnits" + w."reservedUnits")) / wb.total_units_bought
      END
    ELSE 0
  END
FROM wallet_buys wb
WHERE w."userId" = wb."userId";
