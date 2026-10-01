/**
 * One reconnect grace-period timer per participant (H6, BR-11, FR-16).
 *
 * When a participant's last socket closes, the lobby starts a timer; if they
 * reconnect in time the timer is cancelled, otherwise `onExpire` removes them
 * (or transfers / closes for a Host). In-memory only – valid for a single
 * backend instance; after a restart, timers are rebuilt from `disconnectedAt`.
 */

type ExpireHandler = () => Promise<void> | void;

interface PendingTimer {
  handle: NodeJS.Timeout;
  expiresAt: number;
}

export class GraceTimerManager {
  private readonly timers = new Map<string, PendingTimer>();

  /** `logger` is injectable for tests; errors from `onExpire` are logged, never thrown. */
  constructor(private readonly logger: Pick<Console, 'error'> = console) {}

  /**
   * Starts (or restarts) the participant's timer. An existing timer for the
   * same participant is replaced, so `onExpire` runs at most once per start.
   */
  start(participantId: string, ms: number, onExpire: ExpireHandler): void {
    this.cancel(participantId);

    const delay = Math.max(0, ms);
    const handle = setTimeout(() => {
      // Forget the timer before running the handler, so the handler may start a new one.
      if (this.timers.get(participantId)?.handle === handle) this.timers.delete(participantId);
      void this.runSafely(participantId, onExpire);
    }, delay);
    // A pending grace period must not keep the process alive during shutdown.
    handle.unref();

    this.timers.set(participantId, { handle, expiresAt: Date.now() + delay });
  }

  /** Stops the participant's timer. Returns true if one was running (i.e. they reconnected in time). */
  cancel(participantId: string): boolean {
    const timer = this.timers.get(participantId);
    if (!timer) return false;

    clearTimeout(timer.handle);
    this.timers.delete(participantId);
    return true;
  }

  has(participantId: string): boolean {
    return this.timers.has(participantId);
  }

  /** Milliseconds until the timer fires, or null if none is running. */
  remainingMs(participantId: string): number | null {
    const timer = this.timers.get(participantId);
    return timer ? Math.max(0, timer.expiresAt - Date.now()) : null;
  }

  /** Cancels the timers of these participants (room closed or expired). */
  cancelAll(participantIds: Iterable<string>): void {
    for (const participantId of participantIds) this.cancel(participantId);
  }

  private async runSafely(participantId: string, onExpire: ExpireHandler): Promise<void> {
    try {
      await onExpire();
    } catch (error) {
      this.logger.error(`[grace-timer] onExpire failed for participant ${participantId}`, error);
    }
  }
}
