-- E4-T23: DECK_READY is now only a transient handoff into VOTING (BR-31, FR-35).
-- Rounds that were already waiting in DECK_READY before this release move to VOTING,
-- otherwise their ballots would be rejected with ROUND_NOT_VOTING.
-- Runs after the migration that adds the enum value, so the new value is usable here.
UPDATE "rounds" SET "phase" = 'VOTING' WHERE "phase" = 'DECK_READY';
