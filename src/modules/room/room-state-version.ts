// src/modules/room/room-state-version.ts
// Shared helper for Epic 4 (BR-29):
// Transactionally increments Room.stateVersion by 1 and returns the new version.
// Must be called within the mutation transaction once per actual mutation.

import type { Prisma } from '@prisma/client';

export async function bumpRoomStateVersion(
  tx: Prisma.TransactionClient,
  roomId: string,
): Promise<number> {
  const updated = await tx.room.update({
    where: { id: roomId },
    data: { stateVersion: { increment: 1 } },
    select: { stateVersion: true },
  });
  return updated.stateVersion;
}
