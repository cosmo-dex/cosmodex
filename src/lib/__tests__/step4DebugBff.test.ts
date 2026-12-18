import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isBattleMode,
  sanitizeDebugConfig,
  getStoredActiveMatch,
  setStoredActiveMatch,
  ACTIVE_MATCH_STORAGE_KEY,
} from '@/lib/battleEvent';
import { sanitizeBattleArenaConfig } from '@/lib/publicEvents';
import {
  aggregateIndividualLeaderboard,
  aggregateTeamLeaderboard,
  type EventMatchRecord,
  type EventRegistrationRecord,
} from '@/lib/battleLeaderboard';

test('isBattleMode and sanitizeDebugConfig strip harness and validate fields', () => {
  assert.equal(isBattleMode('code'), true);
  assert.equal(isBattleMode('mcq'), true);
  assert.equal(isBattleMode('debug'), true);
  assert.equal(isBattleMode('invalid'), false);

  const sanitized = sanitizeDebugConfig({
    filename: 'order_processor.py',
    errorLog: 'Traceback...',
    symptoms: ['Bug A', 'Bug B'],
    baselinePassed: 2,
    bugCount: 5,
    harness: {
      runTemplate: 'SECRET_RUN_TEMPLATE',
      submitTemplate: 'SECRET_SUBMIT_TEMPLATE',
    },
  });

  assert.deepEqual(sanitized, {
    filename: 'order_processor.py',
    errorLog: 'Traceback...',
    symptoms: ['Bug A', 'Bug B'],
    baselinePassed: 2,
    bugCount: 5,
  });
  assert.equal('harness' in (sanitized as unknown as Record<string, unknown>), false);
  assert.equal(sanitizeDebugConfig({ filename: '' }), undefined);
  assert.equal(sanitizeDebugConfig(null), undefined);
});

test('sanitizeBattleArenaConfig accepts opt-in debug mode and rejects malformed entries', () => {
  assert.deepEqual(
    sanitizeBattleArenaConfig({ enabled: true, allowed_modes: ['code', 'debug', 'debug'] }),
    { enabled: true, allowed_modes: ['code', 'debug'] }
  );
  assert.equal(
    sanitizeBattleArenaConfig({ enabled: true, allowed_modes: ['code', 'bogus'] }),
    undefined
  );
  assert.equal(
    sanitizeBattleArenaConfig({ enabled: false, allowed_modes: ['debug'] }),
    undefined
  );
});

test('getStoredActiveMatch recovers debug matches cleanly from sessionStorage', () => {
  const store = new Map<string, string>();
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevStorage = (globalThis as { sessionStorage?: unknown }).sessionStorage;

  const mockStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  };
  (globalThis as { window?: unknown }).window = {};
  (globalThis as { sessionStorage?: unknown }).sessionStorage = mockStorage;

  try {
    const evId = '11111111-1111-1111-1111-111111111111';
    setStoredActiveMatch({
      roomId: 'room-1',
      opponentId: 'u2',
      opponentUsername: 'beta',
      opponentElo: 1020,
      mode: 'debug',
      eventId: evId,
    });
    const recovered = getStoredActiveMatch();
    assert.equal(recovered?.mode, 'debug');
    assert.equal(recovered?.roomId, 'room-1');
    assert.equal(recovered?.eventId, evId);

    store.set(ACTIVE_MATCH_STORAGE_KEY, JSON.stringify({ roomId: 'room-2', mode: 'unknown' }));
    assert.equal(getStoredActiveMatch(), null);
  } finally {
    if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = prevWindow;
    if (prevStorage === undefined) delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
    else (globalThis as { sessionStorage?: unknown }).sessionStorage = prevStorage;
  }
});

test('event leaderboard splits coding, mcq, and debug cleanly without cross-contamination', () => {
  const regs: EventRegistrationRecord[] = [
    { user_id: 'u1', team_code: 'T1', team_name: 'Alpha', users: { username: 'alpha', avatar_url: null } },
    { user_id: 'u2', team_code: 'T2', team_name: 'Beta', users: { username: 'beta', avatar_url: null } },
  ];
  const coding: EventMatchRecord[] = [{ id: 'c1', player1_id: 'u1', player2_id: 'u2', winner_id: 'u1' }];
  const mcq: EventMatchRecord[] = [{ id: 'm1', player1_id: 'u1', player2_id: 'u2', winner_id: 'u2' }];
  const debug: EventMatchRecord[] = [{ id: 'd1', player1_id: 'u1', player2_id: 'u2', winner_id: 'u1' }];

  const indiv = aggregateIndividualLeaderboard('ev-1', regs, coding, mcq, debug);
  const alpha = indiv.leaderboard[0] as unknown as {
    userId: string;
    wins: number;
    losses: number;
    coding: { wins: number };
    mcq: { losses: number };
    debug: { wins: number };
  };
  assert.equal(alpha.userId, 'u1');
  assert.equal(alpha.wins, 2);
  assert.equal(alpha.losses, 1);
  assert.equal(alpha.coding.wins, 1);
  assert.equal(alpha.mcq.losses, 1);
  assert.equal(alpha.debug.wins, 1);

  const team = aggregateTeamLeaderboard('ev-1', regs, coding, mcq, debug);
  const teamAlpha = team.leaderboard[0] as unknown as {
    teamId: string;
    wins: number;
    debug: { wins: number };
    coding: { wins: number };
  };
  assert.equal(teamAlpha.teamId, 'T1');
  assert.equal(teamAlpha.wins, 2);
  assert.equal(teamAlpha.coding.wins, 1);
  assert.equal(teamAlpha.debug.wins, 1);
});
