import { beforeAll, describe, expect, it } from 'vitest';

import { haversineMeters } from '../src/modules/deck/deck.engine.js';
import { LocalSeedProvider } from '../src/modules/place/place.provider.local-seed.js';
import { ensureSeedPlaces, upsertSeedPlaces } from '../src/modules/place/place.seed.js';
import { buildSeedPlaces } from '../src/modules/place/place.seed-data.js';

const HCMUT1 = { latitude: 10.7733495, longitude: 106.6596319 };
const KTX_B = { latitude: 10.8836771, longitude: 106.7811436 };

const provider = new LocalSeedProvider();

beforeAll(async () => {
  await ensureSeedPlaces();
});

describe('LocalSeedProvider', () => {
  it('returns every seeded place within the radius, as normalized Places', async () => {
    const candidates = await provider.findCandidates({ ...HCMUT1, radiusKm: 3 });
    const ids = new Set(candidates.map((p) => p.placeId));

    const expected = buildSeedPlaces().filter((p) => haversineMeters(HCMUT1, p) <= 3000);
    expect(expected.length).toBeGreaterThanOrEqual(40);
    for (const place of expected) expect(ids.has(place.placeId)).toBe(true);
  });

  it('keeps clusters apart: HCMUT Campus 1 never returns Dĩ An places', async () => {
    const candidates = await provider.findCandidates({ ...HCMUT1, radiusKm: 3 });

    expect(candidates.every((p) => p.placeId.startsWith('seed-hcmut1-'))).toBe(true);
  });

  it('returns places in a stable placeId order', async () => {
    const candidates = await provider.findCandidates({ ...KTX_B, radiusKm: 3 });
    const ids = candidates.map((p) => p.placeId);

    expect(ids.length).toBeGreaterThan(0);
    expect(ids).toEqual([...ids].sort());
  });

  it('round-trips every field of a place', async () => {
    const [stored] = (await provider.findCandidates({ ...HCMUT1, radiusKm: 3 })).filter(
      (p) => p.placeId === 'seed-hcmut1-007',
    );
    const source = buildSeedPlaces().find((p) => p.placeId === 'seed-hcmut1-007');

    expect(stored).toEqual(source);
  });

  it('returns nothing far from every seeded area', async () => {
    const candidates = await provider.findCandidates({
      latitude: 21.0285,
      longitude: 105.8542,
      radiusKm: 15,
    });

    expect(candidates).toEqual([]);
  });
});

describe('seeding', () => {
  it('can be run again without creating duplicates', async () => {
    const written = await upsertSeedPlaces();
    const again = await upsertSeedPlaces();
    await ensureSeedPlaces();

    expect(written).toBe(buildSeedPlaces().length);
    expect(again).toBe(written);
  });
});
