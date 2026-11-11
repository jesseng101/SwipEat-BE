-- Spec v1.1 BR-17 / §11: keep the estimated typical spend per person (VND) that price_level is
-- derived from, so QA can verify the 60,000 and 150,000 VND boundaries. npm run db:seed fills it.

-- AlterTable
ALTER TABLE "places" ADD COLUMN "typical_price_vnd" INTEGER;
