'use client';

import { useState } from 'react';
import { CheckCircle2, Terminal, XCircle } from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  computeDebugSplitSummary,
  formatRunStatusBadge,
  formatRuntimeError,
  matchPublicCaseMetadata,
  pickInitialDebugOutputTab,
  type DebugRunResultState,
  type ProblemPublicCase,
} from '@/lib/debugMatchUi';

interface DebugOutputPanelProps {
  runResult: DebugRunResultState | null;
  execResult: (DebugRunResultState & { livesRemaining?: number; error?: string }) | null;
  problemCases?: ProblemPublicCase[];
  runCooldownSec: number;
  fallbackLives: number;
  heightPx: number;
  onStartResize: (e: React.MouseEvent<HTMLDivElement>) => void;
}

export default function DebugOutputPanel({
  runResult,
  execResult,
  problemCases,
  runCooldownSec,
  fallbackLives,
  heightPx,
  onStartResize,
}: DebugOutputPanelProps) {
  const activeResult = execResult ?? runResult;
  const isSubmit = Boolean(execResult);

  // Track user's explicit tab selection per result identity without useEffect state resets.
  const resultKey = activeResult
    ? `${isSubmit ? 'sub' : 'run'}:${activeResult.status}:${activeResult.passedCount}:${activeResult.totalCount}:${activeResult.execTimeMs}:${activeResult.peakMemoryKb ?? 0}:${activeResult.stdout?.length ?? 0}:${activeResult.stderr?.length ?? 0}:${activeResult.compileError?.length ?? 0}`
    : 'empty';
  const [tabState, setTabState] = useState<{ key: string; tab: string }>({ key: 'empty', tab: 'console' });

  const publicCases = (activeResult?.testCases ?? []).filter((tc) => tc.isPublic);
  const split = activeResult ? computeDebugSplitSummary(activeResult) : null;
  const hasStdout = Boolean(activeResult?.stdout && activeResult.stdout.trim().length > 0);
  const hasRuntimeStderr = Boolean(!activeResult?.compileError && activeResult?.stderr && activeResult.stderr.trim().length > 0);
  const hasConsole = hasStdout || hasRuntimeStderr;
  const isCooldownOnly = Boolean(activeResult?.cooldown && publicCases.length === 0);
  const isNoticeOnly = Boolean(
    isSubmit &&
    (execResult?.status === 'ERROR' || execResult?.status === 'RUNNER_ERROR') &&
    (execResult?.totalCount ?? 0) === 0
  );

  const defaultTab = activeResult ? pickInitialDebugOutputTab(activeResult) : 'console';
  const selectedTab = tabState.key === resultKey ? tabState.tab : defaultTab;
  const validCaseTabs = new Set(publicCases.map((tc, idx) => `case-${tc.index ?? idx + 1}`));
  const effectiveTab =
    selectedTab === 'console'
      ? (hasConsole || publicCases.length === 0 ? 'console' : defaultTab)
      : validCaseTabs.has(selectedTab)
        ? selectedTab
        : defaultTab;

  const setActiveTab = (tab: string) => setTabState({ key: resultKey, tab });

  const activeCaseIndex = publicCases.findIndex(
    (tc, idx) => `case-${tc.index ?? idx + 1}` === effectiveTab
  );
  const activeCase = activeCaseIndex >= 0 ? publicCases[activeCaseIndex] : null;
  const activeCaseMeta = activeCase
    ? matchPublicCaseMetadata(activeCase.name, activeCase.index ?? activeCaseIndex + 1, problemCases)
    : null;
  // Prefer canonical judge Expected so it matches Actual's exact JSON format.
  const activeCaseExpected = activeCase?.expected || activeCaseMeta?.expected || '';
  const activeCaseActualError =
    activeCase && !activeCase.passed && activeCase.error && !/^Expected .+,\s*got /.test(activeCase.error.trim())
      ? formatRuntimeError(activeCase.error)
      : '';

  const statusTone = !activeResult
    ? 'neutral'
    : activeResult.status === 'ACCEPTED'
      ? 'success'
      : isCooldownOnly || isNoticeOnly
        ? 'warn'
        : 'error';

  const statusLabel = !activeResult
    ? ''
    : isSubmit
      ? execResult?.status === 'ACCEPTED'
        ? `Accepted${execResult.cached ? ' (cached)' : ''}`
        : execResult?.status === 'MEMORY_LIMIT_EXCEEDED' || execResult?.status === 'MLE'
          ? 'Memory Limit Exceeded'
          : isNoticeOnly
            ? 'Notice'
            : (execResult?.status || 'FAILED').replace(/_/g, ' ')
      : formatRunStatusBadge(activeResult, true, runCooldownSec);

  return (
    <div
      data-lenis-prevent
      className="arena-output-section debug-output-resizable flex flex-col shrink-0 bg-[#08070f] border-t border-white/10"
      style={{ height: `${heightPx}px`, maxHeight: 'none' }}
    >
      {/* Top vertical resize handle */}
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize output panel"
        onMouseDown={onStartResize}
        className="h-1.5 w-full cursor-row-resize flex items-center justify-center hover:bg-purple-500/20 transition-colors shrink-0 group"
      >
        <div className="w-10 h-0.5 rounded-full bg-white/15 group-hover:bg-purple-400/70 transition-colors" />
      </div>

      {/* Summary bar */}
      <div className="flex items-center justify-between gap-2 px-3.5 py-2 bg-white/[0.025] border-b border-white/[0.08] shrink-0 flex-wrap">
        <div className="flex items-center gap-2 min-w-0 flex-wrap">
          <span className="text-[10px] font-mono font-bold uppercase tracking-widest text-zinc-400">
            Output
          </span>
          {activeResult && (
            <span
              className={cn(
                'px-2 py-0.5 rounded text-[11px] font-mono font-semibold border whitespace-nowrap',
                statusTone === 'success'
                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                  : statusTone === 'warn'
                    ? 'bg-amber-500/10 border-amber-500/30 text-amber-300'
                    : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
              )}
            >
              {statusLabel}
            </span>
          )}
          {isSubmit && split && !isNoticeOnly && (activeResult?.totalCount ?? 0) > 0 && (
            <div className="flex items-center gap-1.5 text-[11px] font-mono">
              <span
                className={cn(
                  'px-2 py-0.5 rounded border whitespace-nowrap',
                  split.publicPassed === split.publicTotal
                    ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300'
                    : 'bg-white/[0.03] border-white/10 text-zinc-300'
                )}
              >
                Public {split.publicPassed}/{split.publicTotal}
              </span>
              {split.hasHidden && (
                <span
                  className={cn(
                    'px-2 py-0.5 rounded border whitespace-nowrap',
                    split.hiddenPassed === split.hiddenTotal
                      ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300'
                      : 'bg-rose-500/10 border-rose-500/25 text-rose-300'
                  )}
                >
                  Hidden {split.hiddenPassed}/{split.hiddenTotal}
                </span>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 text-[11px] font-mono text-zinc-400 shrink-0">
          {isSubmit && execResult && !isNoticeOnly && (
            <span className="whitespace-nowrap">
              {execResult.livesRemaining ?? fallbackLives} lives left
            </span>
          )}
          {activeResult?.execTimeMs ? (
            <span className="whitespace-nowrap text-zinc-500">
              {activeResult.execTimeMs}ms
            </span>
          ) : null}
          {activeResult?.peakMemoryKb ? (
            <span className="whitespace-nowrap text-zinc-500">
              {(activeResult.peakMemoryKb / 1024).toFixed(1)}MB
            </span>
          ) : null}
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {!activeResult ? (
          <div className="flex-1 flex items-center justify-center px-4 text-xs font-mono text-zinc-500">
            Run tests to inspect case results before submitting.
          </div>
        ) : isCooldownOnly ? (
          <div className="p-3.5 text-xs font-mono text-amber-200 overflow-y-auto">
            {activeResult.stderr || 'Run cooldown active.'}
          </div>
        ) : isNoticeOnly ? (
          <div className="p-3.5 text-xs font-mono text-amber-200 overflow-y-auto">
            {execResult?.error || 'Submission rejected.'} ({execResult?.livesRemaining ?? fallbackLives} lives left)
          </div>
        ) : activeResult.timedOut ? (
          <div className="p-3.5 space-y-2 overflow-y-auto">
            <div className="rounded-lg border border-rose-500/25 bg-rose-500/[0.06] px-3 py-2 text-xs font-mono text-rose-200">
              Time Limit Exceeded ({activeResult.execTimeMs ?? 4000}ms)
            </div>
            {hasRuntimeStderr && (
              <pre className="rounded-lg border border-white/10 bg-black/50 p-3 text-[11px] font-mono text-zinc-300 whitespace-pre-wrap break-words">
                {activeResult.stderr}
              </pre>
            )}
          </div>
        ) : activeResult.status === 'MEMORY_LIMIT_EXCEEDED' || activeResult.status === 'MLE' ? (
          <div className="p-3.5 space-y-2 overflow-y-auto">
            <div className="rounded-lg border border-rose-500/25 bg-rose-500/[0.06] px-3 py-2 text-xs font-mono text-rose-200">
              Memory Limit Exceeded
              {activeResult.peakMemoryKb ? ` (${(activeResult.peakMemoryKb / 1024).toFixed(1)} MB)` : ''}
            </div>
            {hasRuntimeStderr && (
              <pre className="rounded-lg border border-white/10 bg-black/50 p-3 text-[11px] font-mono text-zinc-300 whitespace-pre-wrap break-words">
                {activeResult.stderr}
              </pre>
            )}
          </div>
        ) : activeResult.compileError ? (
          <div className="p-3.5 space-y-2 overflow-y-auto overscroll-contain">
            <div className="text-[10px] font-mono font-semibold uppercase tracking-wider text-rose-300">
              Compile Error
            </div>
            <pre className="rounded-lg border border-rose-500/25 border-l-2 border-l-rose-500 bg-black/70 px-3.5 py-2.5 text-[11.5px] leading-relaxed font-mono text-rose-200 whitespace-pre-wrap break-words">
              {formatRuntimeError(activeResult.compileError)}
            </pre>
          </div>
        ) : publicCases.length === 0 ? (
          <div className="p-3.5 space-y-2.5 overflow-y-auto">
            {execResult?.error && (
              <div className="rounded-lg border border-rose-500/25 bg-rose-500/[0.06] px-3 py-2 text-xs font-mono text-rose-200">
                {execResult.error}
              </div>
            )}
            {hasRuntimeStderr && (
              <div className="space-y-1">
                <div className="text-[10px] font-mono font-semibold uppercase tracking-wider text-zinc-400">
                  Stderr
                </div>
                <pre className="rounded-lg border border-rose-500/20 bg-black/60 p-3 text-[11px] font-mono text-rose-200 whitespace-pre-wrap break-words">
                  {activeResult.stderr}
                </pre>
              </div>
            )}
            {hasStdout && (
              <div className="space-y-1">
                <div className="text-[10px] font-mono font-semibold uppercase tracking-wider text-zinc-400">
                  Stdout
                </div>
                <pre className="rounded-lg border border-white/10 bg-black/60 p-3 text-[11px] font-mono text-zinc-200 whitespace-pre-wrap break-words">
                  {activeResult.stdout}
                </pre>
              </div>
            )}
            {!execResult?.error && !hasRuntimeStderr && !hasStdout && (
              <div className="text-xs font-mono text-zinc-500">No output produced.</div>
            )}
          </div>
        ) : (
          <>
            {/* Tabs: Case 1..N + Console */}
            <div className="flex items-center gap-1.5 px-3 py-2 border-b border-white/[0.06] bg-white/[0.015] overflow-x-auto shrink-0">
              {publicCases.map((tc, idx) => {
                const tabId = `case-${tc.index ?? idx + 1}`;
                const isActive = effectiveTab === tabId;
                return (
                  <button
                    key={tabId}
                    type="button"
                    onClick={() => setActiveTab(tabId)}
                    className={cn(
                      'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-mono font-medium border transition-colors cursor-pointer whitespace-nowrap shrink-0',
                      isActive
                        ? 'bg-white/10 border-white/25 text-white'
                        : 'bg-white/[0.02] border-white/[0.08] text-zinc-400 hover:text-zinc-200 hover:border-white/15'
                    )}
                  >
                    {tc.passed ? (
                      <CheckCircle2 className="size-3.5 text-emerald-400 shrink-0" />
                    ) : (
                      <XCircle className="size-3.5 text-rose-400 shrink-0" />
                    )}
                    <span>Case {tc.index ?? idx + 1}</span>
                  </button>
                );
              })}

              {hasConsole && (
                <button
                  type="button"
                  onClick={() => setActiveTab('console')}
                  className={cn(
                    'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-mono font-medium border transition-colors cursor-pointer whitespace-nowrap shrink-0 ml-auto',
                    effectiveTab === 'console'
                      ? 'bg-white/10 border-white/25 text-white'
                      : 'bg-white/[0.02] border-white/[0.08] text-zinc-400 hover:text-zinc-200 hover:border-white/15'
                  )}
                >
                  <Terminal className="size-3.5 text-zinc-400 shrink-0" />
                  <span>Console</span>
                  {hasRuntimeStderr && (
                    <span className="size-1.5 rounded-full bg-rose-400" />
                  )}
                </button>
              )}
            </div>

            {/* Active tab details */}
            <div data-lenis-prevent className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-3.5 space-y-2.5">
              {effectiveTab === 'console' ? (
                <>
                  {hasStdout && (
                    <div className="space-y-1">
                      <div className="text-[10px] font-mono font-semibold uppercase tracking-wider text-zinc-400">
                        Stdout
                      </div>
                      <pre className="rounded-lg border border-white/10 bg-black/60 px-3 py-2 text-[11px] font-mono text-zinc-200 whitespace-pre-wrap break-words">
                        {activeResult.stdout}
                      </pre>
                    </div>
                  )}
                  {hasRuntimeStderr && (
                    <div className="space-y-1">
                      <div className="text-[10px] font-mono font-semibold uppercase tracking-wider text-rose-300">
                        Stderr
                      </div>
                      <pre className="rounded-lg border border-rose-500/25 border-l-2 border-l-rose-500 bg-black/70 px-3.5 py-2.5 text-[11.5px] leading-relaxed font-mono text-rose-200 whitespace-pre-wrap break-words">
                        {formatRuntimeError(activeResult.stderr || '')}
                      </pre>
                    </div>
                  )}
                </>
              ) : activeCase ? (
                <>
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-xs font-mono font-semibold text-zinc-200 break-all">
                      {activeCase.name || `Case ${activeCase.index ?? activeCaseIndex + 1}`}
                    </span>
                    <span
                      className={cn(
                        'text-[10px] font-mono font-semibold uppercase tracking-wider px-2 py-0.5 rounded border',
                        activeCase.passed
                          ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                          : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
                      )}
                    >
                      {activeCase.passed ? 'Passed' : 'Failed'}
                    </span>
                  </div>

                  {activeCaseMeta?.input && (
                    <div className="space-y-1">
                      <div className="text-[10px] font-mono font-semibold uppercase tracking-wider text-zinc-400">
                        Input
                      </div>
                      <pre className="rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 text-[11px] font-mono text-zinc-200 whitespace-pre-wrap break-words">
                        {activeCaseMeta.input}
                      </pre>
                    </div>
                  )}

                  {activeCaseExpected && (
                    <div className="space-y-1">
                      <div className="text-[10px] font-mono font-semibold uppercase tracking-wider text-zinc-400">
                        Expected
                      </div>
                      <pre className="rounded-lg border border-emerald-500/20 bg-emerald-500/[0.05] px-3 py-2 text-[11px] font-mono text-emerald-200 whitespace-pre-wrap break-words">
                        {activeCaseExpected}
                      </pre>
                    </div>
                  )}

                  {activeCase.actual && (
                    <div className="space-y-1">
                      <div className="text-[10px] font-mono font-semibold uppercase tracking-wider text-zinc-400">
                        Actual
                      </div>
                      <pre
                        className={cn(
                          'rounded-lg border px-3 py-2 text-[11px] font-mono whitespace-pre-wrap break-words',
                          activeCase.passed
                            ? 'border-emerald-500/20 bg-emerald-500/[0.05] text-emerald-200'
                            : 'border-rose-500/25 bg-rose-500/[0.06] text-rose-200'
                        )}
                      >
                        {activeCase.actual}
                      </pre>
                    </div>
                  )}

                  {activeCaseActualError && (
                    <div className="space-y-1">
                      <div className="text-[10px] font-mono font-semibold uppercase tracking-wider text-rose-300">
                        Runtime Error
                      </div>
                      <pre className="rounded-lg border border-rose-500/25 border-l-2 border-l-rose-500 bg-black/70 px-3.5 py-2.5 text-[11.5px] leading-relaxed font-mono text-rose-200 whitespace-pre-wrap break-words">
                        {activeCaseActualError}
                      </pre>
                    </div>
                  )}

                  {isSubmit && split?.hasHidden && split.hiddenPassed < split.hiddenTotal && activeCase.passed && (
                    <div className="rounded-lg border border-white/10 bg-white/[0.025] px-3 py-2 text-[11px] font-mono text-zinc-400">
                      This public case passed. {split.hiddenTotal - split.hiddenPassed} hidden test{split.hiddenTotal - split.hiddenPassed === 1 ? '' : 's'} failed — check edge cases against the Symptoms and function docstrings.
                    </div>
                  )}
                </>
              ) : null}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
