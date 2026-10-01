import { beforeEach, describe, expect, it } from 'vitest';

import { ConnectionRegistry } from './connection-registry.js';

describe('ConnectionRegistry', () => {
  let registry: ConnectionRegistry;

  beforeEach(() => {
    registry = new ConnectionRegistry();
  });

  it('two tabs: closing one leaves 1, closing the other leaves 0', () => {
    registry.add('p1', 's1');
    registry.add('p1', 's2');

    expect(registry.remove('p1', 's1')).toBe(1);
    expect(registry.remove('p1', 's2')).toBe(0);
    expect(registry.socketsOf('p1')).toEqual([]);
  });

  it('a single tab closing leaves 0 – the last socket is gone', () => {
    registry.add('p1', 's1');

    expect(registry.remove('p1', 's1')).toBe(0);
  });

  it('keeps participants separate', () => {
    registry.add('p1', 's1');
    registry.add('p2', 's2');

    expect(registry.remove('p1', 's1')).toBe(0);
    expect(registry.socketsOf('p2')).toEqual(['s2']);
  });

  it('adding the same socket twice counts it once', () => {
    registry.add('p1', 's1');
    registry.add('p1', 's1');

    expect(registry.socketsOf('p1')).toEqual(['s1']);
    expect(registry.remove('p1', 's1')).toBe(0);
  });

  it('removing an unknown socket does not change the count', () => {
    registry.add('p1', 's1');

    expect(registry.remove('p1', 'other')).toBe(1);
    expect(registry.socketsOf('p1')).toEqual(['s1']);
  });

  it('removing from an unknown participant returns 0', () => {
    expect(registry.remove('nobody', 's1')).toBe(0);
  });

  it('socketsOf returns a copy, not the internal set', () => {
    registry.add('p1', 's1');
    registry.socketsOf('p1').push('injected');

    expect(registry.socketsOf('p1')).toEqual(['s1']);
  });

  it('removeParticipant drops every socket and returns their ids (Leave / close room)', () => {
    registry.add('p1', 's1');
    registry.add('p1', 's2');
    registry.add('p2', 's3');

    expect(registry.removeParticipant('p1').sort()).toEqual(['s1', 's2']);
    expect(registry.socketsOf('p1')).toEqual([]);
    expect(registry.socketsOf('p2')).toEqual(['s3']);
  });

  it('removeParticipant on an unknown participant returns []', () => {
    expect(registry.removeParticipant('nobody')).toEqual([]);
  });

  it('a participant can reconnect after all sockets were removed', () => {
    registry.add('p1', 's1');
    registry.remove('p1', 's1');
    registry.add('p1', 's2');

    expect(registry.socketsOf('p1')).toEqual(['s2']);
  });
});
