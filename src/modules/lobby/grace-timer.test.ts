import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import { GraceTimerManager } from './grace-timer.js';

const GRACE_MS = 60_000;

describe('GraceTimerManager', () => {
  let logger: { error: Mock<(...args: unknown[]) => void> };
  let timers: GraceTimerManager;

  beforeEach(() => {
    vi.useFakeTimers();
    logger = { error: vi.fn<(...args: unknown[]) => void>() };
    timers = new GraceTimerManager(logger);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('fires once, exactly after ms', async () => {
    const onExpire = vi.fn(async () => {});
    timers.start('p1', GRACE_MS, onExpire);

    await vi.advanceTimersByTimeAsync(GRACE_MS - 1);
    expect(onExpire).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(onExpire).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(GRACE_MS * 2);
    expect(onExpire).toHaveBeenCalledOnce();
    expect(timers.has('p1')).toBe(false);
  });

  it('cancel before ms → never fires; returns true only while running', async () => {
    const onExpire = vi.fn(async () => {});
    timers.start('p1', GRACE_MS, onExpire);

    await vi.advanceTimersByTimeAsync(GRACE_MS / 3);
    expect(timers.cancel('p1')).toBe(true);
    expect(timers.cancel('p1')).toBe(false);

    await vi.advanceTimersByTimeAsync(GRACE_MS * 2);
    expect(onExpire).not.toHaveBeenCalled();
  });

  it('cancel on an unknown participant returns false', () => {
    expect(timers.cancel('nobody')).toBe(false);
  });

  it('start twice → fires once, counted from the second start', async () => {
    const first = vi.fn(async () => {});
    const second = vi.fn(async () => {});

    timers.start('p1', GRACE_MS, first);
    await vi.advanceTimersByTimeAsync(GRACE_MS / 2);
    timers.start('p1', GRACE_MS, second);

    await vi.advanceTimersByTimeAsync(GRACE_MS / 2);
    expect(first).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(GRACE_MS / 2);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledOnce();
  });

  it('keeps participants independent', async () => {
    const a = vi.fn(async () => {});
    const b = vi.fn(async () => {});
    timers.start('a', GRACE_MS, a);
    timers.start('b', GRACE_MS, b);

    timers.cancel('a');
    await vi.advanceTimersByTimeAsync(GRACE_MS);

    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledOnce();
  });

  it('an async error in onExpire is caught and logged', async () => {
    const failure = new Error('db down');
    timers.start('p1', GRACE_MS, async () => {
      throw failure;
    });

    await vi.advanceTimersByTimeAsync(GRACE_MS);

    expect(logger.error).toHaveBeenCalledOnce();
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('p1'), failure);
    expect(timers.has('p1')).toBe(false);
  });

  it('a synchronous throw in onExpire is caught and logged too', async () => {
    timers.start('p1', GRACE_MS, () => {
      throw new Error('boom');
    });

    await vi.advanceTimersByTimeAsync(GRACE_MS);

    expect(logger.error).toHaveBeenCalledOnce();
  });

  it('a failing handler does not affect other timers', async () => {
    const ok = vi.fn(async () => {});
    timers.start('bad', GRACE_MS, async () => {
      throw new Error('boom');
    });
    timers.start('good', GRACE_MS, ok);

    await vi.advanceTimersByTimeAsync(GRACE_MS);

    expect(ok).toHaveBeenCalledOnce();
  });

  it('has() and remainingMs() track the running timer', async () => {
    expect(timers.has('p1')).toBe(false);
    expect(timers.remainingMs('p1')).toBeNull();

    timers.start('p1', GRACE_MS, async () => {});
    expect(timers.has('p1')).toBe(true);
    expect(timers.remainingMs('p1')).toBe(GRACE_MS);

    await vi.advanceTimersByTimeAsync(20_000);
    expect(timers.remainingMs('p1')).toBe(40_000);

    await vi.advanceTimersByTimeAsync(40_000);
    expect(timers.has('p1')).toBe(false);
    expect(timers.remainingMs('p1')).toBeNull();
  });

  it('cancelAll cancels only the listed participants (room closed / expired)', async () => {
    const fired: string[] = [];
    for (const id of ['a', 'b', 'c']) {
      timers.start(id, GRACE_MS, async () => {
        fired.push(id);
      });
    }

    timers.cancelAll(['a', 'b', 'unknown']);
    await vi.advanceTimersByTimeAsync(GRACE_MS);

    expect(fired).toEqual(['c']);
  });

  it('a remaining time after a restart can be scheduled directly', async () => {
    const onExpire = vi.fn(async () => {});
    timers.start('p1', 15_000, onExpire);

    await vi.advanceTimersByTimeAsync(15_000);
    expect(onExpire).toHaveBeenCalledOnce();
  });

  it('ms ≤ 0 fires on the next tick (grace period already over)', async () => {
    const onExpire = vi.fn(async () => {});
    timers.start('p1', -500, onExpire);
    expect(timers.remainingMs('p1')).toBe(0);

    await vi.advanceTimersByTimeAsync(0);
    expect(onExpire).toHaveBeenCalledOnce();
  });

  it('onExpire may start a new timer for the same participant', async () => {
    const second = vi.fn(async () => {});
    timers.start('p1', GRACE_MS, async () => {
      timers.start('p1', GRACE_MS, second);
    });

    await vi.advanceTimersByTimeAsync(GRACE_MS);
    expect(timers.has('p1')).toBe(true);

    await vi.advanceTimersByTimeAsync(GRACE_MS);
    expect(second).toHaveBeenCalledOnce();
  });
});
