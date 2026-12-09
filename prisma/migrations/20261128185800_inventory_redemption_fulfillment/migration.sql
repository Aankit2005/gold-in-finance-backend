-- Migration: 20261128185800_inventory_redemption_fulfillment
-- BACKEND-07: Add redemptionId column and unique constraint to physical_gold_inventory_movements

-- 1) Add redemptionId column if not exists
ALTER TABLE "physical_gold_inventory_movements"
  ADD COLUMN IF NOT EXISTS "redemptionId" TEXT;

-- 2) Add unique constraint on redemptionId (only one physical fulfillment movement per redemption request)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'physical_gold_inventory_movements_redemptionId_key'
  ) THEN
    ALTER TABLE "physical_gold_inventory_movements"
      ADD CONSTRAINT "physical_gold_inventory_movements_redemptionId_key" UNIQUE ("redemptionId");
  END IF;
END $$;

-- 3) Add foreign key constraint to physical_gold_requests(id)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'physical_gold_inventory_movements_redemptionId_fkey'
  ) THEN
    ALTER TABLE "physical_gold_inventory_movements"
      ADD CONSTRAINT "physical_gold_inventory_movements_redemptionId_fkey"
      FOREIGN KEY ("redemptionId") REFERENCES "physical_gold_requests"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
