-- Auto-confirm public bookings (owner decision 2026-12-14): when "autoConfirmBookings" is true,
-- a booking made on the public page is created CONFIRMED; false keeps the manual approval
-- flow (PENDING -> CONFIRMED / REJECTED). Default true for every tenant, existing ones included
-- (owner: "herkes için açılsın").
-- PROPOSAL — apply only after owner approval, and validate in CI (isolated PostgreSQL 17) first.
-- Ordering: after 20261123100000_phone_calendar_account.
-- Additive only: one NOT NULL column with a constant default (no table rewrite on PostgreSQL 11+).
-- Tenant is the root table, intentionally not under RLS; no policy or grant change.
-- Existing PENDING appointments are not touched.
-- DEPLOY ORDER: apply this migration BEFORE deploying the app version that reads the column;
-- otherwise every public booking fails (the booking transaction reads the Tenant row).
--
-- Rollback (only after the application no longer reads/writes the column):
--   ALTER TABLE "Tenant" DROP COLUMN IF EXISTS "autoConfirmBookings";

-- AlterTable (matches `prisma migrate diff` output for model Tenant)
ALTER TABLE "Tenant" ADD COLUMN     "autoConfirmBookings" BOOLEAN NOT NULL DEFAULT true;
