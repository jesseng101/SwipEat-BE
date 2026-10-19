import type { PrismaClient } from '@prisma/client';

import { prisma as defaultClient } from '../../lib/prisma.js';
import { toPlaceRow } from './place.mapper.js';
import { buildSeedPlaces } from './place.seed-data.js';

type Client = Pick<PrismaClient, 'place' | '$transaction'>;

/** Inserts or updates every demo place (used by `npm run db:seed`). Returns how many were written. */
export async function upsertSeedPlaces(client: Client = defaultClient): Promise<number> {
  const rows = buildSeedPlaces().map(toPlaceRow);
  await client.$transaction(
    rows.map(({ id, createdAt: _createdAt, ...data }) =>
      client.place.upsert({ where: { id }, create: { id, ...data }, update: data }),
    ),
  );
  return rows.length;
}

/**
 * Inserts the demo places that are missing and leaves existing rows untouched. Safe to call
 * from several test files at once (ON CONFLICT DO NOTHING).
 */
export async function ensureSeedPlaces(client: Client = defaultClient): Promise<void> {
  const data = buildSeedPlaces().map(({ placeId, ...rest }) => ({ id: placeId, ...rest }));
  await client.place.createMany({ data, skipDuplicates: true });
}
