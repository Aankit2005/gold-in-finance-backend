-- Migration: 20261128184500_physical_gold_inventory_and_immutability
-- BACKEND-06: Create physical_gold_inventory_movements table, positive check constraint, and append-only immutability triggers

-- 1) Create enums if not exist
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'InventoryMovementType') THEN
    CREATE TYPE "InventoryMovementType" AS ENUM ('OWNER_INITIAL_CAPITAL', 'OWNER_REPLENISHMENT', 'PHYSICAL_REDEMPTION_OUT', 'INVENTORY_AUDIT_ADJUST');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'InventoryDirection') THEN
    CREATE TYPE "InventoryDirection" AS ENUM ('IN', 'OUT');
  END IF;
END $$;

-- 2) Create physical_gold_inventory_movements table
CREATE TABLE IF NOT EXISTS "physical_gold_inventory_movements" (
  "id" TEXT NOT NULL,
  "type" "InventoryMovementType" NOT NULL,
  "direction" "InventoryDirection" NOT NULL,
  "goldUnits" BIGINT NOT NULL,
  "purity" TEXT NOT NULL DEFAULT '24K',
  "barRef" TEXT,
  "vaultLocation" TEXT NOT NULL DEFAULT 'PRIMARY_VAULT',
  "referenceId" TEXT,
  "notes" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "physical_gold_inventory_movements_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "physical_gold_inventory_movements_goldUnits_positive" CHECK ("goldUnits" > 0)
);

-- 3) Create indexes matching Prisma schema
CREATE INDEX IF NOT EXISTS "physical_gold_inventory_movements_type_createdAt_idx"
  ON "physical_gold_inventory_movements" ("type", "createdAt");

CREATE INDEX IF NOT EXISTS "physical_gold_inventory_movements_direction_createdAt_idx"
  ON "physical_gold_inventory_movements" ("direction", "createdAt");

-- 4) Append-only database immutability triggers (forbid UPDATE, DELETE, TRUNCATE)
CREATE OR REPLACE FUNCTION forbid_inventory_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Physical gold inventory movements are immutable (% on %). Record a new offsetting movement instead.', TG_OP, TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS inventory_movements_immutable ON "physical_gold_inventory_movements";
CREATE TRIGGER inventory_movements_immutable
  BEFORE UPDATE OR DELETE ON "physical_gold_inventory_movements"
  FOR EACH ROW EXECUTE FUNCTION forbid_inventory_mutation();

DROP TRIGGER IF EXISTS inventory_movements_no_truncate ON "physical_gold_inventory_movements";
CREATE TRIGGER inventory_movements_no_truncate
  BEFORE TRUNCATE ON "physical_gold_inventory_movements"
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_inventory_mutation();
