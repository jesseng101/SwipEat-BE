import { prisma } from '../src/lib/prisma.js';
import { seedLockedDeckFixtures } from './fixtures/ballot.fixtures.js';
import { upsertSeedPlaces } from '../src/modules/place/place.seed.js';

/** `npm run db:seed` – loads the demo place catalog (E2-T03) and locked deck fixtures (E3-T02). Safe to run repeatedly. */
async function main(): Promise<void> {
  const count = await upsertSeedPlaces();
  console.log(`Seeded ${count} demo places.`);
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
