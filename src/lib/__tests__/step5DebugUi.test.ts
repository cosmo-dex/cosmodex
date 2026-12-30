import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  computeDebugSplitSummary,
  formatRunStatusBadge,
  formatRuntimeError,
  matchPublicCaseMetadata,
  pickInitialDebugOutputTab,
  resolveDebugRunResultUpdate,
  stripCasePrefix,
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

test('event battle hook excludes matchInfo from socket lifecycle deps and event battle page syncs selectedMode cleanly', () => {
  const hookSrc = fs.readFileSync(path.join(process.cwd(), 'src/hooks/useEventBattleManager.ts'), 'utf8');
  assert.match(hookSrc, /\}, \[eventId, isBattleArenaEnabled, lazy, hasRequestedConnect\]\);/);
  assert.match(hookSrc, /matchInfoRef\.current/);

  const eventPageSrc = fs.readFileSync(path.join(process.cwd(), 'src/app/events/[eventId]/battle/page.tsx'), 'utf8');
  assert.match(eventPageSrc, /selectedMode=\{effectiveSelectedMode\}/);
  assert.match(eventPageSrc, /onModeChange=\{setSelectedMode\}/);
  assert.equal(/key=\{`\$\{eventBattleContext\?\.queueRefreshKey\}-\$\{effectiveSelectedMode\}`\}/.test(eventPageSrc), false);

  const tokenSrc = fs.readFileSync(path.join(process.cwd(), 'src/app/api/battle/token/route.ts'), 'utf8');
  assert.match(tokenSrc, /INSECURE_PLACEHOLDER_SECRETS/);
  assert.match(tokenSrc, /phase-production-build/);
  assert.match(tokenSrc, /secret\.length < 32/);
});

test('debug output helpers compute public/hidden split, match reordered cases by name prefix, and auto-pick first failing tab', () => {
  const submitRes: DebugRunResultState = {
    status: 'WRONG_ANSWER',
    passedCount: 5,
    totalCount: 8,
    testCases: [
      { index: 1, name: 'compute_subtotal_basic', passed: true, isPublic: true },
      { index: 2, name: 'normalize_cart_merges_duplicates', passed: false, isPublic: true },
      { index: 3, name: 'apply_coupon_case_and_unknown', passed: true, isPublic: true },
    ],
  };

  const split = computeDebugSplitSummary(submitRes);
  assert.deepEqual(split, {
    publicPassed: 2,
    publicTotal: 3,
    hiddenPassed: 3,
    hiddenTotal: 5,
    hasHidden: true,
  });

  assert.equal(pickInitialDebugOutputTab(submitRes), 'case-2');

  const reorderedProblemCases = [
    { input: '[apply_coupon_case_and_unknown] subtotal=100', expected: 'save10=90.0', isPublic: true },
    { input: '[normalize_cart_merges_duplicates] items=[A1,A1]', expected: 'A1.qty=5', isPublic: true },
    { input: '[compute_subtotal_basic] items=[A1,B2]', expected: '40.0', isPublic: true },
  ];
  const matched = matchPublicCaseMetadata('normalize_cart_merges_duplicates', 2, reorderedProblemCases);
  assert.deepEqual(matched, {
    input: 'items=[A1,A1]',
    expected: 'A1.qty=5',
  });
  assert.equal(
    stripCasePrefix('[resetUser_clears_bucket]\nconst rl = createRateLimiter();\nrl.resetUser("u1")'),
    'const rl = createRateLimiter();\nrl.resetUser("u1")'
  );

  const seedSrc = fs.readFileSync(path.join(process.cwd(), 'prisma/seed-debug-battles.ts'), 'utf8');
  assert.equal(/Bug [0-9]/.test(seedSrc), false);

  const problemsDir = path.join(process.cwd(), 'prisma/debug-problems');
  const problemFiles = fs.readdirSync(problemsDir).filter((f) => f.endsWith('.ts'));
  assert.equal(problemFiles.length >= 7, true);
  for (const file of problemFiles) {
    const src = fs.readFileSync(path.join(problemsDir, file), 'utf8');
    assert.equal(/Bug [0-9]/.test(src), false, `Unexpected Bug N comment in prisma/debug-problems/${file}`);
  }
});

test('ActiveMatchView prevents Lenis from hijacking scroll and omits Failure Log from left problem panel', () => {
  const activeViewSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/battle/ActiveMatchView.tsx'), 'utf8');
  assert.match(activeViewSrc, /data-lenis-prevent/);
  assert.match(activeViewSrc, /lenis\.stop\(\)/);
  assert.match(activeViewSrc, /lenis\.start\(\)/);
  assert.equal(activeViewSrc.includes('Failure Log'), false);
  assert.equal(activeViewSrc.includes('debugConfig.errorLog'), false);

  const outputPanelSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/battle/DebugOutputPanel.tsx'), 'utf8');
  assert.match(outputPanelSrc, /data-lenis-prevent/);
  assert.match(outputPanelSrc, /activeCase\?\.expected \|\| activeCaseMeta\?\.expected/);
  assert.match(outputPanelSrc, /Expected \.\+,\\s\*got /);
  assert.match(outputPanelSrc, /Runtime Error/);
});

test('formatRunStatusBadge handles Memory Limit Exceeded and DebugOutputPanel renders limits', () => {
  assert.equal(formatRunStatusBadge({ status: 'MEMORY_LIMIT_EXCEEDED' }, true, 0), 'Memory Limit Exceeded');
  assert.equal(formatRunStatusBadge({ status: 'MLE' }, false, 0), 'MLE');

  const activeViewSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/battle/ActiveMatchView.tsx'), 'utf8');
  assert.match(activeViewSrc, /timeLimitSec/);
  assert.match(activeViewSrc, /memoryLimitMb/);

  const outputPanelSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/battle/DebugOutputPanel.tsx'), 'utf8');
  assert.match(outputPanelSrc, /Memory Limit Exceeded/);
  assert.match(outputPanelSrc, /peakMemoryKb/);
});

test('formatRuntimeError expands flattened tracebacks and strips sandbox/worker frames', () => {
  const jsRaw =
    "TypeError: Cannot read properties of undefined (reading 'type') |     at Object.applyCoupon (/tmp/runs/d0e88090-5c4d-45a3-9972-d4568249eda3/order_processor.js:60:25) |     at dispatch (/tmp/runs/d0e88090-5c4d-45a3-9972-d4568249eda3/__cdx_worker.js:42:10)";
  assert.equal(
    formatRuntimeError(jsRaw),
    "TypeError: Cannot read properties of undefined (reading 'type')\n    at Object.applyCoupon (order_processor.js:60:25)"
  );

  const javaRaw =
    'java.lang.NullPointerException: null\n\tat BookingEngine.bookSlot(BookingEngine.java:49)\n\tat DebugWorker.dispatch(DebugWorker.java:21)';
  assert.equal(
    formatRuntimeError(javaRaw),
    'java.lang.NullPointerException: null\n\tat BookingEngine.bookSlot(BookingEngine.java:49)'
  );
});
