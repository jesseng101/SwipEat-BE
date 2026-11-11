import { prisma } from '../src/lib/prisma.js';
import { seedLockedDeckFixtures } from './fixtures/ballot.fixtures.js';
import { upsertSeedPlaces } from '../src/modules/place/place.seed.js';

/**
 * Default seed (`npm run db:seed`):
 * Loads the place catalog into `places` (idempotent, safe, non-destructive).
 * Safe for any deployment environment where db:seed may be configured in build/start scripts.
 *
 * Destructive demo room fixture seeding is separated:
 * Run `npm run db:seed:fixtures` or set `SEED_DEMO_ROOMS=true` to seed the locked-deck
 * rooms (E3DEC1, E3DC12, E3DC20) and print test bearer tokens.
 */
async function main(): Promise<void> {
  const count = await upsertSeedPlaces();
  console.log(`Seeded ${count} demo places.`);

  if (process.env.SEED_DEMO_ROOMS === 'true') {
    const fixtures = await seedLockedDeckFixtures();
    console.log(`Seeded ${fixtures.length} locked deck fixtures (1, 12, 20 cards):`);
    for (const f of fixtures) {
      console.log(`  Room ${f.room.roomCode} (${f.deck.size} cards):`);
      for (const p of f.participants) {
        console.log(`    - [${p.role}] ${p.nickname} (id: ${p.id}) token: Bearer ${p.token}`);
      }
    }
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
