import { prisma } from '../src/lib/prisma.js';
import { upsertSeedPlaces } from '../src/modules/place/place.seed.js';

/** `npm run db:seed` – loads the demo place catalog (E2-T03). Safe to run repeatedly. */
async function main(): Promise<void> {
  const count = await upsertSeedPlaces();
  console.log(`Seeded ${count} demo places.`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
