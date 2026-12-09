-- Migration: 20261128191500_redemption_inventory_foreign_key_restrict
-- BACKEND-09: Update physical_gold_inventory_movements.redemptionId foreign key from ON DELETE SET NULL to ON DELETE RESTRICT

-- 1. Drop existing foreign key constraint if exists
ALTER TABLE "physical_gold_inventory_movements"
  DROP CONSTRAINT IF EXISTS "physical_gold_inventory_movements_redemptionId_fkey";

-- 2. Add foreign key constraint with ON DELETE RESTRICT
ALTER TABLE "physical_gold_inventory_movements"
  ADD CONSTRAINT "physical_gold_inventory_movements_redemptionId_fkey"
  FOREIGN KEY ("redemptionId")
  REFERENCES "physical_gold_requests"("id")
  ON DELETE RESTRICT
  ON UPDATE CASCADE;
