export interface DebugRunResultState {
  status?: string;
  passedCount?: number;
  totalCount?: number;
  stdout?: string;
  stderr?: string;
  compileError?: string;
  timedOut?: boolean;
  execTimeMs?: number;
  peakMemoryKb?: number;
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
  if (runResult.status === 'MEMORY_LIMIT_EXCEEDED' || runResult.status === 'MLE') {
    return isDebug ? 'Memory Limit Exceeded' : 'MLE';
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

export interface ProblemPublicCase {
  id?: string;
  name?: string;
  input: string;
  expected: string;
  isPublic: boolean;
}

export interface DebugSplitSummary {
  publicPassed: number;
  publicTotal: number;
  hiddenPassed: number;
  hiddenTotal: number;
  hasHidden: boolean;
}

/**
 * Computes public vs hidden pass counts for Submit results using only aggregate totals,
 * without exposing any hidden case names, inputs, or errors.
 */
export function computeDebugSplitSummary(result: DebugRunResultState): DebugSplitSummary {
  const publicCases = (result.testCases ?? []).filter((tc) => tc.isPublic);
  const publicTotal = publicCases.length;
  const publicPassed = publicCases.filter((tc) => tc.passed).length;
  const totalCount = typeof result.totalCount === 'number' ? result.totalCount : publicTotal;
  const passedCount = typeof result.passedCount === 'number' ? result.passedCount : publicPassed;
  const hiddenTotal = Math.max(0, totalCount - publicTotal);
  const hiddenPassed = Math.max(0, Math.min(hiddenTotal, passedCount - publicPassed));
  return {
    publicPassed,
    publicTotal,
    hiddenPassed,
    hiddenTotal,
    hasHidden: hiddenTotal > 0,
  };
}

/**
 * Strips leading `[case_name]` metadata prefix from seeded test case display inputs.
 */
export function stripCasePrefix(raw: string): string {
  return raw.replace(/^\[[^\]]+\]\s*/, '').trim();
}

/**
 * Matches a runtime public verdict to its problem definition by `[case_name]` prefix
 * (immune to DB UUID sorting order), returning display-ready input/expected strings.
 */
export function matchPublicCaseMetadata(
  caseName: string | undefined,
  caseIndex: number | undefined,
  problemCases: ProblemPublicCase[] | undefined
): { input: string; expected: string } | null {
  const pub = (problemCases ?? []).filter((tc) => tc.isPublic);
  if (pub.length === 0) return null;

  let matched: ProblemPublicCase | undefined;
  if (caseName) {
    matched = pub.find((tc) => tc.name === caseName);
    if (!matched) {
      const prefix = `[${caseName}]`;
      matched = pub.find((tc) => tc.input.startsWith(prefix));
    }
  }
  if (!matched && typeof caseIndex === 'number' && caseIndex >= 1 && caseIndex <= pub.length) {
    matched = pub[caseIndex - 1];
  }
  if (!matched) return null;

  const cleanedInput = caseName && matched.input.startsWith(`[${caseName}]`)
    ? matched.input.slice(caseName.length + 2).trim()
    : stripCasePrefix(matched.input);

  return {
    input: cleanedInput,
    expected: matched.expected,
  };
}

/**
 * Formats a runtime/compile error string into a clean multi-line HackerRank-style log,
 * stripping internal sandbox paths and worker harness frames.
 */
export function formatRuntimeError(raw: string): string {
  if (!raw) return '';
  const expanded = raw
    .replace(/\r\n/g, '\n')
    .replace(/ \| /g, '\n')
    .replace(/\/tmp\/runs\/[^/\s):]+\//g, '');

  const cleaned = expanded
    .split('\n')
    .filter((line, idx) => {
      if (idx === 0) return true;
      return (
        !line.includes('__cdx_worker') &&
        !line.includes('DebugWorker') &&
        !line.includes('node:internal') &&
        !line.includes('node:readline') &&
        !line.includes('(node:')
      );
    })
    .map((line) => line.trimEnd());

  return cleaned.join('\n').trim();
}

/**
 * Selects the default active tab for a new debug execution result:
 * first failing public case, else Case 1, else Console.
 */
export function pickInitialDebugOutputTab(result: DebugRunResultState): string {
  const pub = (result.testCases ?? []).filter((tc) => tc.isPublic);
  if (pub.length === 0) return 'console';
  const firstFail = pub.findIndex((tc) => !tc.passed);
  const target = firstFail !== -1 ? pub[firstFail] : pub[0];
  return `case-${target.index ?? (firstFail !== -1 ? firstFail + 1 : 1)}`;
}
