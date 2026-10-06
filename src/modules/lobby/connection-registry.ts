/**
 * Which Socket.IO connections belong to which participant (H4).
 *
 * Several tabs of the same browser share one participantToken, so one
 * participant can have several sockets. The lobby treats them as one person:
 * the grace period starts only when `remove()` reports that the last socket is
 * gone (returns 0).
 *
 * In-memory only – valid for a single backend instance.
 */
export class ConnectionRegistry {
  private readonly socketsByParticipant = new Map<string, Set<string>>();

  /** Registers a newly connected socket. Adding the same socket twice is a no-op. */
  add(participantId: string, socketId: string): void {
    let sockets = this.socketsByParticipant.get(participantId);
    if (!sockets) {
      sockets = new Set();
      this.socketsByParticipant.set(participantId, sockets);
    }
    sockets.add(socketId);
  }

  /**
   * Unregisters a disconnected socket and returns how many sockets the
   * participant still has. `0` means the last tab is gone → start the grace
   * period.
   *
   * Also returns 0 for a participant that is not registered (e.g. already
   * removed by `removeParticipant()`), so sockets closed by the server itself
   * must be marked and ignored by the caller before reaching this point.
   */
  remove(participantId: string, socketId: string): number {
    const sockets = this.socketsByParticipant.get(participantId);
    if (!sockets) return 0;

    sockets.delete(socketId);
    if (sockets.size === 0) this.socketsByParticipant.delete(participantId);
    return sockets.size;
  }

  /** Socket ids currently open for the participant (empty if none). */
  socketsOf(participantId: string): string[] {
    return [...(this.socketsByParticipant.get(participantId) ?? [])];
  }

  /**
   * Drops every socket of the participant and returns their ids, so the caller
   * can notify and disconnect them (Leave, room closed, room expired).
   */
  removeParticipant(participantId: string): string[] {
    const sockets = this.socketsOf(participantId);
    this.socketsByParticipant.delete(participantId);
    return sockets;
  }
}
