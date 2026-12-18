export interface DebugRunResultState {
  status?: string;
  passedCount?: number;
  totalCount?: number;
  stdout?: string;
  stderr?: string;
  compileError?: string;
  timedOut?: boolean;
  execTimeMs?: number;
  cached?: boolean;
  cooldown?: boolean;
  retryAfterSec?: number;
  testCases?: Array<{
    index?: number;
    name?: string;
    input?: string;
    expected?: string;
    actual?: string;
    passed?: boolean;
    error?: string;
    isPublic?: boolean;
  }>;
}

/**
 * Merges an incoming `run_result` event with prior verdicts so Debug cooldown
 * notices update the retry timer without erasing visible public test results.
 */
export function resolveDebugRunResultUpdate<T extends DebugRunResultState>(
  prev: T | null,
  incoming: T,
  isDebug: boolean
): { nextResult: T; nextCooldownSec: number; notice: string | null } {
  if (incoming.cooldown) {
    const retrySec =
      typeof incoming.retryAfterSec === 'number' && incoming.retryAfterSec > 0
        ? incoming.retryAfterSec
        : 4;
    const notice = incoming.stderr || `Run cooldown active. Please wait ${retrySec}s.`;
    const preserved =
      prev && (prev.testCases?.length ?? 0) > 0
        ? { ...prev, cooldown: true, retryAfterSec: retrySec }
        : incoming;
    return { nextResult: preserved, nextCooldownSec: retrySec, notice };
  }

  return {
    nextResult: incoming,
    nextCooldownSec: isDebug && incoming.status !== 'ERROR' ? 4 : 0,
    notice: null,
  };
}

/**
 * Formats the Debug/Code Run status pill, ensuring cooldown rejections never
 * render misleading zero-value `Public 0/0` counts.
 */
export function formatRunStatusBadge(
  runResult: DebugRunResultState,
  isDebug: boolean,
  runCooldownSec: number
): string {
  if (runResult.timedOut) {
    return isDebug ? 'Time Limit Exceeded' : '⏱ TLE';
  }
  const hasVerdicts = (runResult.testCases?.length ?? 0) > 0;
  if (runResult.cooldown && !hasVerdicts) {
    const secs = runResult.retryAfterSec ?? (runCooldownSec > 0 ? runCooldownSec : 4);
    return isDebug ? `Wait ${secs}s` : `⏳ Wait ${secs}s`;
  }
  if (
    isDebug &&
    typeof runResult.passedCount === 'number' &&
    typeof runResult.totalCount === 'number'
  ) {
    const cachedSuffix = runResult.cached ? ' (cached)' : '';
    const cooldownSuffix =
      runResult.cooldown && runCooldownSec > 0 ? ` · Wait ${runCooldownSec}s` : '';
    return `${runResult.passedCount}/${runResult.totalCount} passed${cachedSuffix}${cooldownSuffix}`;
  }
  if (runResult.cooldown) {
    const secs = runResult.retryAfterSec ?? runCooldownSec;
    return isDebug ? `Wait ${secs}s` : `⏳ Wait ${secs}s`;
  }
  if (isDebug) {
    return runResult.stderr ? 'Error' : 'Passed';
  }
  return runResult.stderr ? '❌ Error' : '✓ Success';
}
