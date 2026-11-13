import { beforeEach, describe, expect, it, vi } from 'vitest';

const emit = vi.fn();
const to = vi.fn((_rooms: string[]) => ({ emit }));
const roundFindFirst = vi.fn();
const rpFindMany = vi.fn();

vi.mock('../lobby/lobby.gateway.js', () => ({ getIo: () => ({ to }) }));
vi.mock('../../lib/prisma.js', () => ({
  prisma: {
    round: { findFirst: (...a: unknown[]) => roundFindFirst(...a) },
    roundParticipant: { findMany: (...a: unknown[]) => rpFindMany(...a) },
  },
}));
vi.mock('./voting.service.js', () => ({
  ALLOWED_VOTING_PHASES: ['DECK_READY'],
  loadVotingRosterSnapshot: vi.fn(),
}));

const { emitVotingTerminated, emitVotingTerminatedToRound, notifyVotingEligibilityLost } =
  await import('./voting.events.js');

const ROUND = '5e1d7c3a-0b2f-4c8e-9d61-0123456789ab';
const P1 = '00000000-0000-4000-8000-000000000001';
const P2 = '00000000-0000-4000-8000-000000000002';

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('emitVotingTerminated', () => {
  it('targets only the given participants with { roundId, reason }', () => {
    emitVotingTerminated(ROUND, [P1, P2], 'ROUND_CANCELLED');
    expect(to).toHaveBeenCalledWith([`participant:${P1}`, `participant:${P2}`]);
    expect(emit).toHaveBeenCalledWith('voting:terminated', {
      roundId: ROUND,
      reason: 'ROUND_CANCELLED',
    });
  });

  it('does nothing for an empty target list', () => {
    emitVotingTerminated(ROUND, [], 'ROUND_ADVANCED');
    expect(to).not.toHaveBeenCalled();
  });

  it('never throws when the socket layer fails', () => {
    to.mockImplementationOnce(() => {
      throw new Error('io not ready');
    });
    expect(() => emitVotingTerminated(ROUND, [P1], 'ELIGIBILITY_LOST')).not.toThrow();
  });
});

describe('emitVotingTerminatedToRound', () => {
  it('sends to every non-excluded member of the round', async () => {
    rpFindMany.mockResolvedValue([{ participantId: P1 }, { participantId: P2 }]);
    await emitVotingTerminatedToRound(ROUND, 'ROUND_ADVANCED');
    expect(rpFindMany).toHaveBeenCalledWith({
      where: { roundId: ROUND, excluded: false },
      select: { participantId: true },
    });
    expect(to).toHaveBeenCalledWith([`participant:${P1}`, `participant:${P2}`]);
  });
});

describe('notifyVotingEligibilityLost', () => {
  it.each(['PARTICIPANT_LEFT', 'PARTICIPANT_TIMED_OUT'] as const)(
    'emits ELIGIBILITY_LOST on %s while the round is DECK_READY',
    async (type) => {
      roundFindFirst.mockResolvedValue({ id: ROUND, phase: 'DECK_READY' });
      await notifyVotingEligibilityLost('room-1', { type, participantId: P1 });
      expect(to).toHaveBeenCalledWith([`participant:${P1}`]);
      expect(emit).toHaveBeenCalledWith('voting:terminated', {
        roundId: ROUND,
        reason: 'ELIGIBILITY_LOST',
      });
    },
  );

  it.each(['COLLECTING', 'GENERATING', 'NO_MATCH'])(
    'stays silent while the round is %s (nobody is voting)',
    async (phase) => {
      roundFindFirst.mockResolvedValue({ id: ROUND, phase });
      await notifyVotingEligibilityLost('room-1', { type: 'PARTICIPANT_LEFT', participantId: P1 });
      expect(to).not.toHaveBeenCalled();
    },
  );

  it('ignores other events, a missing participant id and a room without a round', async () => {
    roundFindFirst.mockResolvedValue({ id: ROUND, phase: 'DECK_READY' });
    await notifyVotingEligibilityLost('room-1', { type: 'PARTICIPANT_JOINED', participantId: P1 });
    await notifyVotingEligibilityLost('room-1', { type: 'PARTICIPANT_LEFT' });
    roundFindFirst.mockResolvedValue(null);
    await notifyVotingEligibilityLost('room-1', { type: 'PARTICIPANT_LEFT', participantId: P1 });
    expect(to).not.toHaveBeenCalled();
  });
});
