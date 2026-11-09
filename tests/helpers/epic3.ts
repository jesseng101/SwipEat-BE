import { prisma } from '../../src/lib/prisma.js';
import {
  createLockedDeckFixture,
  type CreateLockedDeckOptions,
  type LockedDeckFixture,
} from '../../src/modules/ballot/ballot.fixtures.js';

export { createLockedDeckFixture, type CreateLockedDeckOptions, type LockedDeckFixture };

export const createdEpic3Rooms = new Set<string>();

/**
 * Creates a locked deck fixture and tracks the room code for automatic cleanup.
 */
export async function createTrackedLockedDeck(
  options: CreateLockedDeckOptions,
): Promise<LockedDeckFixture> {
  const fixture = await createLockedDeckFixture(options);
  createdEpic3Rooms.add(fixture.room.roomCode);
  return fixture;
}

/**
 * Removes all rooms created during Epic 3 tests.
 */
export async function cleanupEpic3Rooms(): Promise<void> {
  if (createdEpic3Rooms.size > 0) {
    await prisma.room.deleteMany({
      where: {
        roomCode: { in: [...createdEpic3Rooms] },
      },
    });
    createdEpic3Rooms.clear();
  }
}

