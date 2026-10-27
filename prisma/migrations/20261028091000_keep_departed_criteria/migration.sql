-- A participant who leaves the room no longer deletes their criteria record: the link is set to
-- NULL so a SUBMITTED record can stay in the generation snapshot after the Included set is locked
-- (Spec v1.1 BR-37). Unlocked rounds delete such records in the leave hook.

-- AlterTable
ALTER TABLE "criteria_records" ALTER COLUMN "participant_id" DROP NOT NULL;

-- DropForeignKey
ALTER TABLE "criteria_records" DROP CONSTRAINT "criteria_records_participant_id_fkey";

-- AddForeignKey
ALTER TABLE "criteria_records" ADD CONSTRAINT "criteria_records_participant_id_fkey" FOREIGN KEY ("participant_id") REFERENCES "participants"("participant_id") ON DELETE SET NULL ON UPDATE CASCADE;
