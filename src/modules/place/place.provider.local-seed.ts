import { prisma } from '../../lib/prisma.js';
import { toPlace } from './place.mapper.js';
import type { Place, PlaceProvider, PlaceSearchArea } from './place.types.js';

/** Kilometres per degree of latitude (and of longitude at the equator). */
const KM_PER_DEGREE = 111.32;

/**
 * Candidates from the `places` table filled by the Prisma seed (data decision §3).
 * A latitude/longitude bounding box keeps the query small; the engine applies the
 * exact Haversine distance afterwards.
 */
export class LocalSeedProvider implements PlaceProvider {
  async findCandidates(area: PlaceSearchArea): Promise<Place[]> {
    const latDelta = area.radiusKm / KM_PER_DEGREE;
    // Keep the box slightly generous: longitude degrees shrink with cos(latitude).
    const cosLat = Math.max(Math.cos((area.latitude * Math.PI) / 180), 0.01);
    const lngDelta = area.radiusKm / (KM_PER_DEGREE * cosLat);

    const rows = await prisma.place.findMany({
      where: {
        latitude: { gte: area.latitude - latDelta, lte: area.latitude + latDelta },
        longitude: { gte: area.longitude - lngDelta, lte: area.longitude + lngDelta },
      },
      // Stable order, so the same data always reaches the engine the same way.
      orderBy: { id: 'asc' },
    });
    return rows.map(toPlace);
  }
}
