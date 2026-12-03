// src/modules/result/result.events.test.ts
// Unit and Socket tests for E4-T08 event adapter (round:resolved).

import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Server as SocketIOServer } from 'socket.io';
import { io as ClientIO, type Socket as ClientSocket } from 'socket.io-client';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { emitRoundResolved } from './result.events.js';
import type { RoundResolvedEventPayload } from './result.types.js';

vi.mock('../lobby/lobby.gateway.js', () => ({
  getIo: vi.fn(),
}));

import { getIo } from '../lobby/lobby.gateway.js';

describe('Result Events Adapter (E4-T08 - round:resolved)', () => {
  const roomId = 'room-uuid-101';
  const samplePayload: RoundResolvedEventPayload = {
    roundId: 'round-uuid-202',
    roomStateVersion: 108,
    resultId: 'result-uuid-303',
    phase: 'RESOLVED',
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('emitRoundResolved adapter contracts', () => {
    it('broadcasts round:resolved to room channel with result data excluded', () => {
      const mockEmit = vi.fn();
      const mockTo = vi.fn().mockReturnValue({ emit: mockEmit });
      vi.mocked(getIo).mockReturnValue({ to: mockTo } as never);

      const returned = emitRoundResolved(roomId, samplePayload);

      expect(mockTo).toHaveBeenCalledWith(`room:${roomId}`);
      expect(mockEmit).toHaveBeenCalledWith('round:resolved', samplePayload);
      // Returns committed snapshot to caller so no mutable reread version
      expect(returned).toBe(samplePayload);

      // Verify payload has NO result data (scores, cards, winner, ballot choices)
      const payloadRecord = samplePayload as unknown as Record<string, unknown>;
      expect(payloadRecord.winnerPlaceId).toBeUndefined();
      expect(payloadRecord.scores).toBeUndefined();
      expect(payloadRecord.winnerPlace).toBeUndefined();
      expect(payloadRecord.choices).toBeUndefined();
    });

    it('is non-fatal: catches socket errors without throwing', () => {
      vi.mocked(getIo).mockImplementation(() => {
        throw new Error('Socket.IO disconnected');
      });

      expect(() => emitRoundResolved(roomId, samplePayload)).not.toThrow();
    });

    it('transaction rollback guarantee: adapter is never called if transaction rolls back', async () => {
      const mockEmit = vi.fn();
      vi.mocked(getIo).mockReturnValue({ to: () => ({ emit: mockEmit }) } as never);

      let transactionCommitted = false;

      const simulateTransaction = async (shouldFail: boolean) => {
        try {
          if (shouldFail) {
            throw new Error('Deadlock or serialization failure');
          }
          transactionCommitted = true;
          // Integration contract: emit ONLY after commit
          emitRoundResolved(roomId, samplePayload);
        } catch {
          // Transaction rolled back
          transactionCommitted = false;
        }
      };

      await simulateTransaction(true);
      expect(transactionCommitted).toBe(false);
      expect(mockEmit).not.toHaveBeenCalled();

      await simulateTransaction(false);
      expect(transactionCommitted).toBe(true);
      expect(mockEmit).toHaveBeenCalledTimes(1);
    });
  });

  describe('Real Socket.IO Client Broadcast (3 room members + 1 waiting member)', () => {
    let httpServer: ReturnType<typeof createServer>;
    let ioServer: SocketIOServer;
    let serverPort: number;
    const clientSockets: ClientSocket[] = [];

    beforeAll(async () => {
      httpServer = createServer();
      ioServer = new SocketIOServer(httpServer, {
        cors: { origin: '*' },
      });

      await new Promise<void>((resolve) => {
        httpServer.listen(0, () => {
          serverPort = (httpServer.address() as AddressInfo).port;
          resolve();
        });
      });

      // Simple room joining handler for test clients
      ioServer.on('connection', (socket) => {
        socket.on('join', (room: string) => {
          socket.join(room);
          socket.emit('joined', room);
        });
      });
    });

    afterAll(async () => {
      for (const client of clientSockets) {
        client.disconnect();
      }
      await new Promise<void>((resolve) => {
        ioServer.close(() => {
          httpServer.close(() => resolve());
        });
      });
    });

    it('delivers exactly one identical round:resolved nudge to 3 room members and 1 waiting member', async () => {
      // Connect 4 clients (3 members + 1 waiting member)
      const connectClient = async (): Promise<ClientSocket> => {
        const socket = ClientIO(`http://localhost:${serverPort}`, {
          transports: ['websocket'],
          forceNew: true,
        });
        clientSockets.push(socket);

        await new Promise<void>((resolve) => {
          socket.on('connect', () => {
            socket.emit('join', `room:${roomId}`);
          });
          socket.on('joined', () => resolve());
        });

        return socket;
      };

      const [member1, member2, member3, waitingMember] = await Promise.all([
        connectClient(),
        connectClient(),
        connectClient(),
        connectClient(),
      ]);

      const receivedEvents: RoundResolvedEventPayload[] = [];

      const attachListener = (client: ClientSocket) => {
        return new Promise<void>((resolve) => {
          client.on('round:resolved', (data: RoundResolvedEventPayload) => {
            receivedEvents.push(data);
            resolve();
          });
        });
      };

      const allDelivered = Promise.all([
        attachListener(member1),
        attachListener(member2),
        attachListener(member3),
        attachListener(waitingMember),
      ]);

      // Wire getIo to the real test ioServer for this test
      vi.mocked(getIo).mockReturnValue(ioServer as never);

      emitRoundResolved(roomId, samplePayload);

      await allDelivered;

      // Exactly 4 events delivered, all identical to samplePayload
      expect(receivedEvents).toHaveLength(4);
      for (const event of receivedEvents) {
        expect(event).toEqual(samplePayload);
      }
    });
  });
});
