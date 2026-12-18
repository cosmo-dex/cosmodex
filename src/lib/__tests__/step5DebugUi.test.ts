import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  formatRunStatusBadge,
  resolveDebugRunResultUpdate,
  type DebugRunResultState,
} from '../debugMatchUi';

test('resolveDebugRunResultUpdate starts 4s cooldown on uncached debug run and preserves prior tests on cooldown rejection', () => {
  const initialRun: DebugRunResultState = {
    status: 'WRONG_ANSWER',
    passedCount: 1,
    totalCount: 3,
    testCases: [
      { index: 1, name: 'compute_subtotal_basic', passed: true, isPublic: true },
      { index: 2, name: 'normalize_cart', passed: false, isPublic: true },
    ],
  };

  const first = resolveDebugRunResultUpdate(null, initialRun, true);
  assert.equal(first.nextCooldownSec, 4);
  assert.equal(first.notice, null);
  assert.equal(first.nextResult.testCases?.length, 2);

  const cooldownRejection: DebugRunResultState = {
    status: 'COOLDOWN',
    passedCount: 0,
    totalCount: 0,
    cooldown: true,
    retryAfterSec: 3,
    stderr: 'Run cooldown active. Please wait 3s.',
  };

  const second = resolveDebugRunResultUpdate(first.nextResult, cooldownRejection, true);
  assert.equal(second.nextCooldownSec, 3);
  assert.equal(second.notice, 'Run cooldown active. Please wait 3s.');
  assert.equal(second.nextResult.passedCount, 1);
  assert.equal(second.nextResult.totalCount, 3);
  assert.equal(second.nextResult.testCases?.length, 2);
});

test('formatRunStatusBadge renders Wait Ns instead of Public 0/0 on empty cooldown payloads', () => {
  const badge = formatRunStatusBadge(
    {
      status: 'COOLDOWN',
      passedCount: 0,
      totalCount: 0,
      cooldown: true,
      retryAfterSec: 3,
    },
    true,
    3
  );
  assert.equal(badge, 'Wait 3s');

  const preservedBadge = formatRunStatusBadge(
    {
      status: 'WRONG_ANSWER',
      passedCount: 1,
      totalCount: 3,
      cooldown: true,
      retryAfterSec: 2,
      testCases: [{ index: 1, name: 't1', passed: true, isPublic: true }],
    },
    true,
    2
  );
  assert.equal(preservedBadge, '1/3 passed · Wait 2s');
});

test('globals.css layers .arena-main, .arena-left, and .arena-right inside @layer components without unlayered grid override', () => {
  const cssPath = path.join(process.cwd(), 'src/app/globals.css');
  const css = fs.readFileSync(cssPath, 'utf8');
  assert.equal(/\.arena-main\s*\{[^}]*grid-template-columns:\s*340px\s+1fr/.test(css), false);
  assert.match(css, /@layer components\s*\{[\s\S]*?\.arena-main\s*\{[\s\S]*?display:\s*flex;/);
  assert.match(css, /@layer components\s*\{[\s\S]*?\.arena-right\s*\{[\s\S]*?display:\s*flex;/);
});

test('battle page socket effect guards against React StrictMode orphaned double sockets and MatchmakingPanel verifies match_ready emit', () => {
  const pageSrc = fs.readFileSync(path.join(process.cwd(), 'src/app/battle/page.tsx'), 'utf8');
  assert.match(pageSrc, /let isMounted = true;/);
  assert.match(pageSrc, /if \(!isMounted\) return;/);

  const panelSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/battle/MatchmakingPanel.tsx'), 'utf8');
  assert.match(panelSrc, /pendingReadyRoomIdRef\.current = matchPayload\.roomId/);
  assert.match(panelSrc, /const sent = socket\?\.emit\("match_ready"/);
});
