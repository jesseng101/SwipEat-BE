import { prisma } from '../src/lib/prisma.js';
import { seedLockedDeckFixtures } from './fixtures/ballot.fixtures.js';

/**
 * Dedicated fixture seed (`npm run db:seed:fixtures`):
 * Explicitly provisions deterministic staging / manual test rooms (E3DEC1, E3DC12, E3DC20)
 * with predictable bearer tokens for Epic 3 voting verification.
 * Note: Cleans up existing rooms with these fixture codes on execution.
 */
async function main(): Promise<void> {
  const fixtures = await seedLockedDeckFixtures();
  console.log(`Seeded ${fixtures.length} locked deck fixtures (1, 12, 20 cards):`);
  for (const f of fixtures) {
    console.log(`  Room ${f.room.roomCode} (${f.deck.size} cards):`);
    for (const p of f.participants) {
      console.log(`    - [${p.role}] ${p.nickname} (id: ${p.id}) token: Bearer ${p.token}`);
    }
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
