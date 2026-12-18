/* eslint-disable @next/next/no-img-element */
'use client';

import { useCallback, useEffect, useState, useRef } from 'react';
import { ArenaSocket } from '@/lib/arenaWsClient';
import dynamic from 'next/dynamic';
import type { Monaco } from '@monaco-editor/react';

const Editor = dynamic(() => import('@monaco-editor/react'), {
  ssr: false,
  loading: () => (
    <div className="flex flex-col items-center justify-center h-full w-full bg-[#050508] text-white/50 text-sm gap-2">
      <div className="w-5 h-5 border-2 border-purple-500 border-t-transparent rounded-full animate-spin" />
      <span>Loading Code Editor...</span>
    </div>
  ),
});
import { motion } from 'motion/react';
import { CheckCircle2, Clock, FileCode2, Heart, Minus, Play, Trophy, XCircle } from 'lucide-react';
import { cn } from '@/lib/utils';
import DashboardBackground from '@/components/dashboard/DashboardBackground';
import { Starfield } from '../leaderboard/Starfield';
import { getAvatarUrl } from '@/lib/avatar';
import type { BattleMode, SanitizedDebugConfig } from '@/lib/battleEvent';
import { formatRunStatusBadge, resolveDebugRunResultUpdate } from '@/lib/debugMatchUi';
import AnimatedEloCard, { EloUpdateData } from './AnimatedEloCard';

const STARTERS: Record<string, string> = {
  python: "# Write your solution here\n",
  javascript: "// Write your solution here\n",
  java: 'import java.util.Scanner;\npublic class Main {\n  public static void main(String[] args) {\n    Scanner sc = new Scanner(System.in);\n    // Write your solution here\n  }\n}',
  cpp: "#include <bits/stdc++.h>\nusing namespace std;\nint main() {\n  // Write your solution here\n  return 0;\n}",
};

const DEBUG_LANG_LABELS: Record<string, string> = {
  python: 'Python 3',
  javascript: 'JavaScript',
  java: 'Java 21',
  cpp: 'C++17',
};

const MONACO_LANG_MAP: Record<string, string> = {
  python: 'python',
  javascript: 'javascript',
  java: 'java',
  cpp: 'cpp',
};

const hearts = (n = 5, max = 5) =>
  Array.from({ length: max }, (_, i) => (
    <span key={i} className={`h ${i < n ? "" : "dead"}`}>
      ❤
    </span>
  ));

interface ProblemDetails {
  id: string;
  title: string;
  description: string;
  difficulty: string;
  problemType?: string;
  language?: string | null;
  basePoints: number;
  totalTestCount?: number;
  debugConfig?: SanitizedDebugConfig | null;
  testCases: { id: string; input: string; expected: string; isPublic: boolean }[];
  starterCodes?: Record<string, string>;
  starter_codes_json?: Record<string, string>;
}


interface CodePlayerState {
  status?: string;
  currentStage?: number;
  points?: number;
  lives?: number;
  currentDraft?: string;
  stageTimeRemaining?: number;
  submissionsCount?: number;
  bestPassed?: number;
  bestPassedTotal?: number;
  fixesCount?: number;
  baselinePassed?: number;
  solved?: boolean;
}

interface CodeMatchState {
  roomId?: string;
  mode?: string;
  language?: string;
  currentStage?: number;
  stageTimeRemaining?: number;
  problems?: string[];
  playerIds?: string[];
  players?: Record<string, CodePlayerState>;
}

interface McqQuestion {
  category: string;
  difficulty: string;
  question: string;
  options: string[];
}

interface McqPlayerState {
  userId?: string;
  score?: number;
  points?: number;
  totalTimeTaken?: number;
  roundTimes?: Record<number, number>;
  streak?: number;
}

interface McqMatchState {
  currentRound?: number;
  status?: string;
  currentQuestion?: McqQuestion;
  players?: Record<string, McqPlayerState>;
  timeRemaining?: number;
  roundTimeRemaining?: number;
  roundEndTime?: number;
  roundStartTime?: number;
}

interface RoundRevealData {
  round?: number;
  correctIndex: number;
  players?: Record<
    string,
    {
      answer: number | null;
      correct: boolean;
      score: number;
    }
  >;
}

interface DebugCaseItem {
  id?: string;
  index?: number;
  name?: string;
  input?: string;
  expected?: string;
  actual?: string;
  error?: string;
  passed?: boolean;
  isPublic?: boolean;
}

interface ExecResult {
  status?: string;
  passedCount?: number;
  totalCount?: number;
  pointsAwarded?: number;
  livesRemaining?: number;
  stdout?: string;
  error?: string;
  stderr?: string;
  compileError?: string;
  timedOut?: boolean;
  execTimeMs?: number;
  cached?: boolean;
  testCases?: DebugCaseItem[];
}

interface RunResult {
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
  testCases?: DebugCaseItem[];
}

interface XpUpdateData {
  awarded: number;
  totalXp?: number;
}

interface MatchInfo {
  roomId: string;
  opponentId: string;
  opponentUsername: string;
  opponentElo: number;
  opponentAvatar?: string | null;
  mode: BattleMode;
  language?: string | null;
  eventId?: string | null;
}

interface Props {
  socket: ArenaSocket | null;
  matchInfo: MatchInfo;
  userId: string;
  username: string;
  onLeave: () => void;
  onMatchCompleted?: (data: { roomId: string; winnerId: string | null; reason: string }) => void;
}

export default function ActiveMatchView({ socket, matchInfo, userId, username, onLeave, onMatchCompleted }: Props) {
  const isMcq = matchInfo.mode === 'mcq';
  const isDebug = matchInfo.mode === 'debug';
  const isEventMatch = Boolean(matchInfo.eventId);
  const hasTriggeredCompletionRef = useRef(false);

  const [userAvatar, setUserAvatar] = useState<string | null>(null);
  const [codeState, setCodeState] = useState<CodeMatchState | null>(null);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);

  useEffect(() => {
    fetch('/api/user/stats')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.avatarUrl) setUserAvatar(data.avatarUrl);
      })
      .catch(() => { });
  }, []);

  const initialLang = matchInfo.language || 'python';
  const [code, setCode] = useState(STARTERS[initialLang] || STARTERS.python);
  const [language, setLanguage] = useState(initialLang);
  const [customStdin, setCustomStdin] = useState('');
  const [showStdin, setShowStdin] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [running, setRunning] = useState(false);
  const [execResult, setExecResult] = useState<ExecResult | null>(null);
  const [runResult, setRunResult] = useState<RunResult | null>(null);
  const runResultRef = useRef<RunResult | null>(null);
  const [runCooldownSec, setRunCooldownSec] = useState(0);
  const [debugTimeLeft, setDebugTimeLeft] = useState(600);
  const [roomNotice, setRoomNotice] = useState<string | null>(null);
  const [waitingDecision, setWaitingDecision] = useState(false);
  const [decTimer, setDecTimer] = useState(0);
  const [waitTimer, setWaitTimer] = useState(0);

  const [leftWidth, setLeftWidth] = useState(40);
  const isDragging = useRef(false);

  const [mcqState, setMcqState] = useState<McqMatchState | null>(null);
  const [selectedAnswer, setSelectedAnswer] = useState<number | null>(null);
  const [roundReveal, setRoundReveal] = useState<RoundRevealData | null>(null);

  const [mcqTimer, setMcqTimer] = useState(30);
  const [matchElapsedSeconds, setMatchElapsedSeconds] = useState(0);

  const [matchResult, setMatchResult] = useState<{
    winnerId: string | null;
    reason: string;
    eloUpdates?: Record<string, EloUpdateData>;
    xpUpdates?: Record<string, XpUpdateData>;
  } | null>(null);
  const draftRestoredRef = useRef(false);
  const hasUserEditedRef = useRef(false);
  const codeRef = useRef(code);
  const monacoEditorRef = useRef<{ getValue: () => string; setValue: (v: string) => void } | null>(null);
  const isProgrammaticEditRef = useRef(false);

  const syncEditorCode = useCallback((nextCode: string) => {
    codeRef.current = nextCode;
    setCode(nextCode);
    if (monacoEditorRef.current && monacoEditorRef.current.getValue() !== nextCode) {
      isProgrammaticEditRef.current = true;
      try {
        monacoEditorRef.current.setValue(nextCode);
      } finally {
        isProgrammaticEditRef.current = false;
      }
    }
  }, []);

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!isDragging.current) return;
      const newWidth = (e.clientX / window.innerWidth) * 100;
      if (newWidth > 20 && newWidth < 80) setLeftWidth(newWidth);
    };
    const handleMouseUp = () => {
      if (isDragging.current) {
        isDragging.current = false;
        document.body.style.cursor = 'default';
      }
    };
    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);
    return () => {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
    };
  }, []);

  const startDrag = () => {
    isDragging.current = true;
    document.body.style.cursor = 'col-resize';
  };

  useEffect(() => {
    if (!socket) return;

    const handleRoomError = (err: { message?: string }) => {
      setRunning(false);
      setSubmitting(false);
      if (err?.message && /room does not exist|expired|not a participant/i.test(err.message)) {
        onLeave();
      } else if (err?.message) {
        setRoomNotice(err.message);
      }
    };
    socket.on('error', handleRoomError);

    if (isMcq) {
      socket.emit('mcq_join_room', { roomId: matchInfo.roomId, userId });

      socket.on('mcq_room_state', (state: McqMatchState) => {
        setMcqState(state);
        if (state.status === 'ACTIVE') {
          setRoundReveal(null);
          if (typeof state.roundTimeRemaining === 'number') {
            setMcqTimer(state.roundTimeRemaining);
          }
        } else if (state.status === 'REVEAL') {
          setMcqTimer(0);
        }
      });

      socket.on('mcq_round_reveal', (data: RoundRevealData) => {
        setRoundReveal(data);
        setMcqTimer(0);
      });

      socket.on('mcq_match_start', (state: McqMatchState) => {
        setMcqState(state);
        setRoundReveal(null);
        setSelectedAnswer(null);
        setMcqTimer(typeof state.roundTimeRemaining === 'number' ? state.roundTimeRemaining : 30);
      });

      socket.on('mcq_next_round', (state: McqMatchState) => {
        setMcqState(state);
        setRoundReveal(null);
        setSelectedAnswer(null);
        setMcqTimer(typeof state.roundTimeRemaining === 'number' ? state.roundTimeRemaining : 30);
      });

      socket.on('mcq_match_ended', (data: {
        winnerId: string | null;
        reason: string;
        eloUpdates?: Record<string, EloUpdateData>;
        finalMarks?: Record<string, number>;
        finalScores?: Record<string, number>;
        totalTimes?: Record<string, number>;
      }) => {
        setMatchResult(data);
        if (!hasTriggeredCompletionRef.current) {
          hasTriggeredCompletionRef.current = true;
          onMatchCompleted?.({
            roomId: matchInfo.roomId,
            winnerId: data.winnerId,
            reason: data.reason,
          });
        }

        setMcqState((latest) => {
          try {
            const myPlayer = latest?.players?.[userId];
            const isWinner = data.winnerId === userId;
            const pointsEarned = myPlayer?.points ?? (isWinner ? 100 : 0);
            const myEloUpdate = data.eloUpdates?.[userId];
            localStorage.setItem('cosmodex_match_result', JSON.stringify({
              points: pointsEarned,
              livesLeft: 0,
              submissions: myPlayer?.score ?? 0,
              timeTaken: myPlayer?.totalTimeTaken ?? 0,
              opponentName: matchInfo.opponentUsername,
              myName: username,
              eloDelta: isEventMatch ? null : (myEloUpdate?.delta ?? null),
              oldElo: isEventMatch ? null : (myEloUpdate?.oldElo ?? null),
              newElo: isEventMatch ? null : (myEloUpdate?.newElo ?? null),
              matchId: matchInfo.roomId,
              isWinner: isWinner,
              eventId: matchInfo.eventId ?? null,
            }));
          } catch {
            // Ignored
          }
          return latest;
        });
      });
    } else {
      const emitJoinRoom = () => {
        socket.emit('join_room', { roomId: matchInfo.roomId, userId });
      };
      if (socket.connected) {
        emitJoinRoom();
      }
      socket.on('connect', emitJoinRoom);

      socket.on('room_state_update', (state: CodeMatchState) => {
        setCodeState(state);
        if (isDebug) {
          if (typeof state.stageTimeRemaining === 'number') {
            setDebugTimeLeft(Math.max(0, state.stageTimeRemaining));
          }
          if (state.language) {
            setLanguage(state.language);
          }
        }
        const myPlayer = state.players?.[userId];

        if (myPlayer?.currentDraft && !draftRestoredRef.current && !hasUserEditedRef.current) {
          draftRestoredRef.current = true;
          syncEditorCode(myPlayer.currentDraft);
        }

        if (myPlayer?.status === 'WAITING_DECISION') {
          setWaitingDecision(true);
          setDecTimer((prev) => (prev > 0 ? prev : 15));
        } else {
          setWaitingDecision(false);
          setDecTimer(0);
        }
      });

      socket.on('submission_result', (result: ExecResult) => {
        setSubmitting(false);
        setRoomNotice(null);
        setExecResult(result);
      });

      socket.on('run_result', (res: RunResult) => {
        setRunning(false);
        const outcome = resolveDebugRunResultUpdate(runResultRef.current, res, isDebug);
        runResultRef.current = outcome.nextResult;
        setRunResult(outcome.nextResult);
        setRoomNotice(outcome.notice);
        if (outcome.nextCooldownSec > 0) {
          setRunCooldownSec(outcome.nextCooldownSec);
        }
      });

      socket.on('opponent_completed_stage', () => {
        setWaitingDecision(true);
        setDecTimer(15);
      });

      socket.on('waiting_for_opponent', (data: { time: number }) => {
        setWaitTimer(data?.time || 15);
      });

      socket.on('match_ended', (data: {
        winnerId: string | null;
        reason: string;
        eloUpdates?: Record<string, EloUpdateData>;
        xpUpdates?: Record<string, XpUpdateData>;
      }) => {
        setMatchResult(data);
        if (!hasTriggeredCompletionRef.current) {
          hasTriggeredCompletionRef.current = true;
          onMatchCompleted?.({
            roomId: matchInfo.roomId,
            winnerId: data.winnerId,
            reason: data.reason,
          });
        }

        setCodeState((latest) => {
          const myPlayer = latest?.players?.[userId];
          const myEloUpdate = data.eloUpdates?.[userId];
          try {
            localStorage.setItem('cosmodex_match_result', JSON.stringify({
              points: myPlayer?.points ?? 0,
              livesLeft: myPlayer?.lives ?? 0,
              submissions: myPlayer?.submissionsCount ?? 0,
              opponentName: matchInfo.opponentUsername,
              myName: username,
              eloDelta: isEventMatch ? null : (myEloUpdate?.delta ?? null),
              oldElo: isEventMatch ? null : (myEloUpdate?.oldElo ?? null),
              newElo: isEventMatch ? null : (myEloUpdate?.newElo ?? null),
              xpAwarded: data.xpUpdates?.[userId]?.awarded ?? null,
              matchId: latest?.roomId ?? null,
              isWinner: data.winnerId === userId,
              eventId: matchInfo.eventId ?? null,
            }));
            localStorage.setItem('cosmodex_last_room_state', JSON.stringify(latest));
            if (latest?.roomId) localStorage.setItem('cosmodex_last_match_id', latest.roomId);
          } catch {
            // Ignored
          }
          return latest;
        });
      });

      return () => {
        socket.off('connect', emitJoinRoom);
        socket.off('room_state_update');
        socket.off('submission_result');
        socket.off('run_result');
        socket.off('opponent_completed_stage');
        socket.off('waiting_for_opponent');
        socket.off('match_ended');
        socket.off('error', handleRoomError);
      };
    }

    return () => {
      socket.off('mcq_room_state');
      socket.off('mcq_round_reveal');
      socket.off('mcq_next_round');
      socket.off('mcq_match_ended');
      socket.off('error', handleRoomError);
    };
  }, [socket, isMcq, isDebug, matchInfo.roomId, matchInfo.opponentUsername, matchInfo.eventId, isEventMatch, onMatchCompleted, userId, username, onLeave, syncEditorCode]);

  useEffect(() => {
    if (!isDebug || matchResult) return;
    const interval = setInterval(() => {
      setDebugTimeLeft((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(interval);
  }, [isDebug, matchResult]);

  const hasRunCooldown = runCooldownSec > 0;

  useEffect(() => {
    if (!hasRunCooldown) return;
    const interval = setInterval(() => {
      setRunCooldownSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(interval);
  }, [hasRunCooldown]);

  useEffect(() => {
    if (waitTimer <= 0) return;
    const interval = setInterval(() => {
      setWaitTimer((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(interval);
  }, [waitTimer]);

  useEffect(() => {
    if (!waitingDecision) return;
    const interval = setInterval(() => {
      setDecTimer((prev) => {
        if (prev <= 1) {
          clearInterval(interval);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [waitingDecision]);

  const currentMcqRound = mcqState?.currentRound;
  const currentMcqQuestion = mcqState?.currentQuestion?.question;

  // Countdown timer decreases by 1s ONLY while status is ACTIVE
  useEffect(() => {
    if (!isMcq || mcqState?.status !== 'ACTIVE' || roundReveal || matchResult) return;

    const interval = setInterval(() => {
      setMcqTimer((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);

    return () => clearInterval(interval);
  }, [isMcq, mcqState?.status, roundReveal, matchResult, currentMcqRound, currentMcqQuestion]);

  useEffect(() => {
    if (matchResult) return;
    const interval = setInterval(() => {
      setMatchElapsedSeconds((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(interval);
  }, [matchResult]);

  useEffect(() => {
    if (isMcq || !socket || !matchInfo.roomId || !code) return;
    const timer = setTimeout(() => {
      socket.emit('auto_save_draft', {
        roomId: matchInfo.roomId,
        userId,
        code,
      });
    }, 1200);

    return () => clearTimeout(timer);
  }, [code, isMcq, socket, matchInfo.roomId, userId]);

  const myPlayer = codeState?.players?.[userId];
  const currentStage = myPlayer?.currentStage ?? codeState?.currentStage ?? 1;
  const problemId = codeState?.problems?.[currentStage - 1];

  useEffect(() => {
    if (isMcq || !problemId) return;

    let ignore = false;

    fetch(`/api/battle/problems/${problemId}`)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((data) => {
        if (ignore) return;
        if (data && !data.error && data.id && data.title) {
          setProblem(data);
          setExecResult(null);
          runResultRef.current = null;
          setRunResult(null);
          const effectiveLang = (isDebug && data.language) ? data.language : language;
          if (isDebug && data.language && data.language !== language) {
            setLanguage(data.language);
          }
          if (!isDebug || (!draftRestoredRef.current && !hasUserEditedRef.current)) {
            const starter = data.starterCodes?.[effectiveLang] || data.starter_codes_json?.[effectiveLang] || STARTERS[effectiveLang] || "";
            syncEditorCode(starter);
          }
        }
      })
      .catch(() => { });

    return () => {
      ignore = true;
    };
  }, [problemId, isMcq, isDebug, language, syncEditorCode]);

  const handleForfeit = () => {
    if (socket && matchInfo.roomId) {
      if (isMcq) {
        socket.emit('mcq_leave_room', { roomId: matchInfo.roomId, userId });
      } else {
        socket.emit('leave_match', { roomId: matchInfo.roomId, userId });
      }
    }
    onLeave();
  };

  const handleLangChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const newLang = e.target.value;
    setLanguage(newLang);
    const starter = problem?.starterCodes?.[newLang] || problem?.starter_codes_json?.[newLang] || STARTERS[newLang] || "";
    syncEditorCode(starter);
  };

  const handleRunCode = () => {
    const activeCode = monacoEditorRef.current?.getValue() ?? codeRef.current ?? code;
    if (running || !activeCode || (isDebug && runCooldownSec > 0)) return;
    setRunning(true);
    if (!isDebug) {
      runResultRef.current = null;
      setRunResult(null);
    }
    setExecResult(null);
    setRoomNotice(null);
    if (isDebug) {
      socket?.emit("run_code", { roomId: matchInfo.roomId, code: activeCode });
    } else {
      socket?.emit("run_code", { code: activeCode, language, stdin: customStdin });
    }
  };

  const handleSubmitCode = () => {
    const activeCode = monacoEditorRef.current?.getValue() ?? codeRef.current ?? code;
    if (!socket || !problem || submitting) return;
    setSubmitting(true);
    setExecResult(null);
    if (!isDebug) {
      runResultRef.current = null;
      setRunResult(null);
    }
    setRoomNotice(null);
    if (isDebug) {
      socket.emit('submit_code', {
        roomId: matchInfo.roomId,
        code: activeCode,
      });
    } else {
      socket.emit('submit_code', {
        roomId: matchInfo.roomId,
        userId,
        problemId: problem.id,
        code: activeCode,
        language,
      });
    }
  };

  const handleDecision = (choice: 'skip' | 'stay') => {
    if (!socket) return;
    socket.emit('decide_skip_stay', {
      roomId: matchInfo.roomId,
      userId,
      choice,
    });
    setWaitingDecision(false);
  };

  const handleRedeem = () => {
    if (!socket) return;
    socket.emit('redeem_life', { roomId: matchInfo.roomId, userId });
  };

  const handleMcqAnswer = (answerIndex: number) => {
    if (!socket || selectedAnswer !== null) return;
    setSelectedAnswer(answerIndex);
    socket.emit('mcq_answer', {
      roomId: matchInfo.roomId,
      userId,
      answerIndex,
    });
  };

  const myPlayerCode = codeState?.players?.[userId];
  const oppPlayerCode = codeState?.players?.[matchInfo.opponentId];

  const myPlayerMcq = mcqState?.players?.[userId] || Object.values(mcqState?.players || {}).find(p => p.userId === userId);
  const oppPlayerMcq = mcqState?.players?.[matchInfo.opponentId] || Object.values(mcqState?.players || {}).find(p => p.userId !== userId);

  const myReveal = roundReveal?.players?.[userId] || Object.entries(roundReveal?.players || {}).find(([k]) => k === userId)?.[1];
  const oppReveal = roundReveal?.players?.[matchInfo.opponentId] || Object.entries(roundReveal?.players || {}).find(([k]) => k !== userId)?.[1];
  const myChosenIdx = selectedAnswer !== null ? selectedAnswer : (myReveal?.answer ?? null);
  const oppChosenIdx = oppReveal?.answer ?? null;

  const myStage = myPlayerCode?.currentStage ?? codeState?.currentStage ?? 1;
  const isBoss = myStage === 6;

  const inDecision = waitingDecision || myPlayerCode?.status === 'WAITING_DECISION';
  const isWaiting = myPlayerCode?.status === 'DONE';
  const isElim = myPlayerCode?.status === 'ELIMINATED';

  const activeProblem = problem;
  const effectiveDecTimer = waitingDecision ? decTimer : 0;
  const debugFilename = activeProblem?.debugConfig?.filename || `debug.${language}`;
  const debugTotalCases = activeProblem?.totalTestCount || myPlayerCode?.bestPassedTotal || 8;
  const myBestPassed = myPlayerCode?.bestPassed ?? 0;
  const oppBestPassed = oppPlayerCode?.bestPassed ?? 0;

  if (matchResult) {
    const won = matchResult.winnerId === userId;
    const draw = !matchResult.winnerId;
    const myXpAwarded = matchResult.xpUpdates?.[userId]?.awarded;
    const reasonText = isDebug
      ? draw
        ? matchResult.reason === 'abandoned'
          ? 'Both players disconnected. Match closed with no rating change.'
          : 'Time expired with tied progress.'
        : won
          ? matchResult.reason === 'solved'
            ? 'All tests passed.'
            : matchResult.reason === 'opponent_eliminated'
              ? `${matchInfo.opponentUsername} ran out of lives.`
              : matchResult.reason === 'opponent_disconnect' || matchResult.reason === 'opponent_forfeit'
                ? `${matchInfo.opponentUsername} left the match.`
                : 'Higher test score before time expired.'
          : matchResult.reason === 'opponent_disconnect' || matchResult.reason === 'opponent_forfeit'
            ? 'You forfeited the match.'
            : matchResult.reason === 'opponent_eliminated'
              ? 'Out of lives.'
              : `${matchInfo.opponentUsername} finished first.`
      : draw
        ? isEventMatch
          ? "Both fighters competed hard. Event points have been recorded."
          : "Both fighters competed hard. The battle ends in a draw."
        : won
          ? matchResult.reason === 'opponent_disconnect' || matchResult.reason === 'opponent_forfeit'
            ? isEventMatch
              ? `${matchInfo.opponentUsername} disconnected. You won by forfeit (+100 event pts)!`
              : `${matchInfo.opponentUsername} disconnected. You won by forfeit (+100 pts)!`
            : isEventMatch
              ? "You defeated your opponent! Event points recorded."
              : "You defeated your opponent! Your ELO has been updated."
          : matchResult.reason === 'opponent_disconnect' || matchResult.reason === 'opponent_forfeit'
            ? "You left the match and forfeited."
            : `${matchInfo.opponentUsername} won this battle. Keep practicing!`;
    return (
      <div className="fixed inset-0 z-[9999] bg-[#050508] text-text-primary flex flex-col font-fira overflow-hidden items-center justify-center p-4">
        <div className={cn(
          "absolute size-[500px] rounded-full blur-[140px] pointer-events-none opacity-40 animate-pulse",
          draw ? "bg-amber-500" : won ? "bg-emerald-500" : "bg-rose-600"
        )} />

        <div className="relative z-10 max-w-md w-full bg-gradient-to-b from-[#180f33]/90 via-[#0e0724]/95 to-[#060212]/98 border border-white/15 p-8 md:p-10 rounded-3xl shadow-[0_20px_60px_-15px_rgba(0,0,0,0.8)] backdrop-blur-2xl text-center flex flex-col items-center">
          <div className={cn(
            "absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r",
            draw ? "from-transparent via-amber-400 to-transparent" : won ? "from-transparent via-emerald-400 to-transparent" : "from-transparent via-rose-500 to-transparent"
          )} />

          {isDebug ? (
            <div className={cn(
              "w-14 h-14 rounded-2xl border flex items-center justify-center mb-4",
              draw
                ? "bg-white/5 border-white/15 text-zinc-300"
                : won
                  ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-400"
                  : "bg-rose-500/10 border-rose-500/30 text-rose-400"
            )}>
              {draw ? <Minus className="size-7" /> : won ? <Trophy className="size-7" /> : <XCircle className="size-7" />}
            </div>
          ) : (
            <div className="text-7xl mb-4 animate-[bounce_1s_infinite]">
              {draw ? "🤝" : won ? "🏆" : "💀"}
            </div>
          )}

          <h2
            className={cn(
              "text-4xl md:text-5xl font-black tracking-widest uppercase mb-2 drop-shadow-lg",
              draw ? "text-amber-400 drop-shadow-[0_0_15px_rgba(245,200,66,0.5)]" : won ? "text-emerald-400 drop-shadow-[0_0_20px_rgba(52,211,153,0.6)]" : "text-rose-500 drop-shadow-[0_0_20px_rgba(244,63,94,0.6)]"
            )}
          >
            {draw ? "DRAW" : won ? "VICTORY" : "DEFEATED"}
          </h2>

          <p className="text-sm text-text-muted mb-6 leading-relaxed max-w-xs">
            {reasonText}
          </p>

          <div className="flex flex-col gap-3 w-full mb-6">
            {isEventMatch ? (
              <div className="flex-1 bg-[#8D37D6]/10 border border-[#8D37D6]/35 p-4 rounded-2xl backdrop-blur-md shadow-inner text-center relative overflow-hidden">
                <div className="flex flex-col items-center justify-center py-1">
                  <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-mono font-bold bg-[#8D37D6]/25 text-purple-200 border border-[#8D37D6]/40 uppercase tracking-wider mb-1.5 shadow-[0_0_10px_rgba(141,55,214,0.3)]">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#E873C3] animate-pulse" />
                    Event Battle Match
                  </div>
                  <span className="text-xl md:text-2xl font-black text-white font-mono tracking-tight">
                    Global ELO Protected
                  </span>
                  <span className="text-[11px] text-text-muted mt-1 leading-snug">
                    Match results recorded for event standings without altering global Arena ratings.
                  </span>
                </div>
              </div>
            ) : (
              <AnimatedEloCard
                eloUpdate={matchResult.eloUpdates?.[userId]}
                won={won}
                draw={draw}
              />
            )}

            <div className="flex gap-3 w-full justify-center">
              {isDebug ? (
                <>
                  <div className="flex-1 bg-white/[0.04] border border-white/10 p-3 rounded-xl text-center">
                    <div className="text-xl font-bold font-mono text-white">
                      +{myXpAwarded ?? 0}
                    </div>
                    <div className="text-[10px] text-zinc-400 mt-1 uppercase tracking-wider font-semibold">
                      XP
                    </div>
                  </div>
                  <div className="flex-1 bg-white/[0.04] border border-white/10 p-3 rounded-xl text-center">
                    <div className="text-xl font-bold font-mono text-white">
                      {myBestPassed}/{debugTotalCases}
                    </div>
                    <div className="text-[10px] text-zinc-400 mt-1 uppercase tracking-wider font-semibold">
                      Tests
                    </div>
                  </div>
                  <div className="flex-1 bg-white/[0.04] border border-white/10 p-3 rounded-xl text-center">
                    <div className="text-xl font-bold font-mono text-white">
                      {myPlayerCode?.lives ?? 0}/5
                    </div>
                    <div className="text-[10px] text-zinc-400 mt-1 uppercase tracking-wider font-semibold">
                      Lives
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <div className="flex-1 bg-white/[0.05] border border-white/10 p-3 rounded-2xl backdrop-blur-md shadow-inner text-center">
                    <div className="text-xl md:text-2xl font-black text-amber-400">
                      {isMcq ? (myPlayerMcq?.points ?? (won ? 100 : 0)) : (myPlayerCode?.points || 0)}
                    </div>
                    <div className="text-[10px] text-text-muted mt-1 uppercase tracking-widest font-bold">
                      Points
                    </div>
                  </div>

                  {isMcq && (
                    <>
                      <div className="flex-1 bg-white/[0.05] border border-white/10 p-3 rounded-2xl backdrop-blur-md shadow-inner text-center">
                        <div className="text-2xl md:text-3xl font-black text-purple-400">
                          {myPlayerMcq?.score ?? 0}/5
                        </div>
                        <div className="text-[10px] text-text-muted mt-1 uppercase tracking-widest font-bold">
                          Correct
                        </div>
                      </div>

                      <div className="flex-1 bg-white/[0.05] border border-white/10 p-3 rounded-2xl backdrop-blur-md shadow-inner text-center">
                        <div className="text-2xl md:text-3xl font-black text-cyan-400">
                          {typeof myPlayerMcq?.totalTimeTaken === 'number' ? `${Number(myPlayerMcq.totalTimeTaken).toFixed(2)}s` : '—'}
                        </div>
                        <div className="text-[10px] text-text-muted mt-1 uppercase tracking-widest font-bold">
                          Total Time
                        </div>
                      </div>
                    </>
                  )}
                </>
              )}
            </div>
          </div>

          <button
            className="w-full py-4 rounded-2xl bg-gradient-to-r from-purple-600 via-fuchsia-600 to-pink-600 hover:from-purple-500 hover:to-pink-500 text-white font-black tracking-wider uppercase text-sm shadow-[0_0_25px_rgba(192,38,211,0.5)] transition-all duration-300 hover:scale-[1.02] cursor-pointer"
            onClick={onLeave}
          >
            {isEventMatch ? "Back to Event Arena" : "Back to Arena"}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-[9999] w-screen h-screen bg-[#060212] text-text-primary flex flex-col font-fira overflow-hidden arena-active">
      <DashboardBackground />
      <Starfield />

      <div className="pointer-events-none absolute inset-0 z-0 overflow-hidden">
        <div className="absolute top-[10%] left-[15%] w-[45rem] h-[45rem] bg-purple-600/25 rounded-full blur-[130px] animate-pulse" />
        <div className="absolute bottom-[10%] right-[15%] w-[40rem] h-[40rem] bg-fuchsia-600/20 rounded-full blur-[140px] animate-pulse" />
        <div className="absolute top-[35%] right-[30%] w-[30rem] h-[30rem] bg-cyan-600/15 rounded-full blur-[110px]" />
      </div>

      <div className="arena-game-wrapper relative z-10 flex flex-col h-full" style={{ paddingTop: 0, height: '100vh' }}>
        <div className="relative w-full h-16 bg-[#080312]/90 border-b border-purple-900/30 backdrop-blur-xl px-6 flex items-center justify-between z-30 shadow-md">
          <div className="flex items-center gap-3">
            <span className="px-4 py-1.5 rounded-full text-xs font-mono font-bold uppercase tracking-wider bg-purple-500/10 backdrop-blur-md text-purple-200 border border-purple-400/30 shadow-[inset_0_1px_1px_rgba(255,255,255,0.2),0_4px_16px_rgba(168,85,247,0.15)] flex items-center gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-purple-400 animate-pulse" />
              {isMcq ? `ROUND ${mcqState?.currentRound ?? 1} / 5` : isDebug ? `DEBUG · ${language.toUpperCase()}` : `STAGE ${myStage} / 6`}
            </span>
            {isDebug ? (
              <span className={cn(
                "inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1 rounded-full text-[11px] sm:text-xs font-mono font-bold border whitespace-nowrap",
                debugTimeLeft <= 60
                  ? "bg-rose-500/15 border-rose-500/40 text-rose-300"
                  : debugTimeLeft <= 120
                    ? "bg-amber-500/15 border-amber-400/40 text-amber-300"
                    : "bg-white/5 border-white/10 text-zinc-200"
              )}>
                <Clock className="size-3.5 text-zinc-400" />
                {Math.floor(debugTimeLeft / 60).toString().padStart(2, "0")}:{(debugTimeLeft % 60).toString().padStart(2, "0")}
              </span>
            ) : (
              <span className="px-2.5 sm:px-3 py-1 rounded-full text-[11px] sm:text-xs font-mono font-bold bg-white/5 border border-white/10 text-white/70 whitespace-nowrap">
                ⏱ {Math.floor(matchElapsedSeconds / 60).toString().padStart(2, "0")}:{(matchElapsedSeconds % 60).toString().padStart(2, "0")}
              </span>
            )}
            {isEventMatch && (
              <span className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-mono font-bold bg-[#8D37D6]/20 border border-[#8D37D6]/40 text-purple-300 shadow-[0_0_10px_rgba(141,55,214,0.3)]">
                <span className="w-1.5 h-1.5 rounded-full bg-[#E873C3] animate-pulse" />
                EVENT BATTLE
              </span>
            )}
          </div>

          <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 flex items-center justify-center">
            <span className="font-display text-xl md:text-3xl text-white uppercase tracking-[0.08em]">
              {isEventMatch ? (
                <>
                  EVENT <span style={{ background: 'linear-gradient(135deg, #E873C3 0%, #D95FD1 35%, #C453D6 65%, #8D37D6 100%)', WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent' }}>{isMcq ? 'MCQ SPEED' : isDebug ? 'DEBUG ARENA' : 'CODE ARENA'}</span> BATTLE
                </>
              ) : (
                <>
                  {isMcq ? 'MCQ' : isDebug ? '1V1' : '1V1'} <span style={{ background: 'linear-gradient(135deg, #E873C3 0%, #D95FD1 35%, #C453D6 65%, #8D37D6 100%)', WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent' }}>{isMcq ? 'SPEED' : isDebug ? 'DEBUG' : 'ARENA'}</span> BATTLE
                </>
              )}
            </span>
          </div>

          <motion.button
            whileHover={{
              scale: 1.06,
              y: -1,
              boxShadow: "0 0 12px rgba(236,72,153,0.4), 0 0 20px rgba(217,70,239,0.2)"
            }}
            whileTap={{ scale: 0.94 }}
            onClick={handleForfeit}
            className="group relative overflow-hidden px-6 py-1.5 rounded-full border border-pink-500/60 hover:border-pink-400 bg-pink-500/10 hover:bg-gradient-to-r hover:from-pink-600/30 hover:to-fuchsia-600/40 text-pink-400 hover:text-pink-100 text-xs font-mono font-bold tracking-widest uppercase transition-colors duration-300 cursor-pointer shadow-[0_0_12px_rgba(217,70,239,0.3)] backdrop-blur-md"
          >
            <span className="absolute inset-0 -translate-x-full group-hover:translate-x-full bg-gradient-to-r from-transparent via-white/30 to-transparent transition-transform duration-700 ease-in-out pointer-events-none" />
            <span className="relative z-10 drop-shadow-[0_0_8px_rgba(236,72,153,0.8)]">FORFEIT</span>
          </motion.button>
        </div>

        {isMcq ? (
          <div className="p-4 md:p-6 max-w-4xl mx-auto flex-1 flex flex-col justify-center w-full relative z-10 font-sans">
            <div className="flex gap-2.5 mb-5 w-full">
              {Array.from({ length: 5 }, (_, i) => {
                const roundNum = i + 1;
                const currentRound = mcqState?.currentRound ?? 1;
                const isCompleted = roundNum <= currentRound;
                return (
                  <div
                    key={i}
                    className={cn(
                      "h-1.5 flex-1 rounded-full transition-all duration-500",
                      isCompleted
                        ? "bg-gradient-to-r from-pink-500 to-fuchsia-500 shadow-[0_0_10px_rgba(217,70,239,0.7)]"
                        : "bg-white/10"
                    )}
                  />
                );
              })}
            </div>

            <div className="grid grid-cols-2 gap-4 mb-6 w-full relative z-10">
              <motion.div
                whileHover={{
                  scale: 1.02,
                  y: -1,
                  boxShadow: "0 0 20px rgba(217,70,239,0.3)"
                }}
                className="relative overflow-hidden rounded-2xl border border-pink-500/40 bg-gradient-to-r from-pink-950/60 to-[#120a26]/80 p-4 shadow-[0_0_20px_rgba(217,70,239,0.15)] backdrop-blur-xl flex items-center justify-between group transition-shadow duration-300"
              >
                <div className="absolute -top-10 -left-10 w-24 h-24 bg-pink-500/20 blur-[30px] rounded-full pointer-events-none" />
                <span className="absolute inset-0 -translate-x-full group-hover:translate-x-full bg-gradient-to-r from-transparent via-white/10 to-transparent transition-transform duration-1000 ease-in-out pointer-events-none" />
                <div className="flex items-center gap-3 relative z-10">
                  <div className="size-10 rounded-full bg-pink-500/20 border border-pink-500/50 flex items-center justify-center overflow-hidden shadow-[0_0_10px_rgba(217,70,239,0.3)]">
                    <img
                      src={getAvatarUrl(userAvatar)}
                      alt={username}
                      className="size-full object-cover"
                      onError={(e) => {
                        (e.target as HTMLImageElement).src = '/images/avatars/nebula.webp';
                      }}
                    />
                  </div>
                  <div className="flex flex-col">
                    <span className="text-[10px] font-bold tracking-widest text-pink-300/80 uppercase">YOU</span>
                    <span className="text-sm font-mono font-bold text-white truncate max-w-[100px]">{username.toUpperCase()}</span>
                  </div>
                </div>
                <div className="flex flex-col items-end relative z-10">
                  <div className="text-3xl md:text-4xl font-mono font-black text-pink-400 drop-shadow-[0_0_12px_rgba(217,70,239,0.6)] leading-none">
                    {myPlayerMcq?.score ?? 0}
                  </div>
                  <div className="text-[10px] font-mono font-bold text-pink-300/80 mt-1">
                    {myPlayerMcq?.points ?? ((myPlayerMcq?.score ?? 0) * 100)} pts
                  </div>
                </div>
              </motion.div>

              <motion.div
                whileHover={{
                  scale: 1.02,
                  y: -1,
                  boxShadow: "0 0 20px rgba(6,182,212,0.3)"
                }}
                className="relative overflow-hidden rounded-2xl border border-cyan-500/40 bg-gradient-to-l from-cyan-950/60 to-[#120a26]/80 p-4 shadow-[0_0_20px_rgba(6,182,212,0.15)] backdrop-blur-xl flex items-center justify-between flex-row-reverse group transition-shadow duration-300"
              >
                <div className="absolute -bottom-10 -right-10 w-24 h-24 bg-cyan-500/20 blur-[30px] rounded-full pointer-events-none" />
                <span className="absolute inset-0 -translate-x-full group-hover:translate-x-full bg-gradient-to-r from-transparent via-white/10 to-transparent transition-transform duration-1000 ease-in-out pointer-events-none" />
                <div className="flex items-center gap-3 flex-row-reverse relative z-10">
                  <div className="size-10 rounded-full bg-cyan-500/20 border border-cyan-500/50 flex items-center justify-center overflow-hidden shadow-[0_0_10px_rgba(6,182,212,0.3)]">
                    <img
                      src={getAvatarUrl(matchInfo.opponentAvatar)}
                      alt={matchInfo.opponentUsername}
                      className="size-full object-cover"
                      onError={(e) => {
                        (e.target as HTMLImageElement).src = '/images/avatars/nova.webp';
                      }}
                    />
                  </div>
                  <div className="flex flex-col items-end">
                    <span className="text-[10px] font-bold tracking-widest text-cyan-300/80 uppercase">OPPONENT</span>
                    <span className="text-sm font-mono font-bold text-white truncate max-w-[100px] text-right">{matchInfo.opponentUsername.toUpperCase()}</span>
                  </div>
                </div>
                <div className="flex flex-col items-start relative z-10">
                  <div className="text-3xl md:text-4xl font-mono font-black text-cyan-400 drop-shadow-[0_0_12px_rgba(6,182,212,0.6)] leading-none">
                    {oppPlayerMcq?.score ?? 0}
                  </div>
                  <div className="text-[10px] font-mono font-bold text-cyan-300/80 mt-1">
                    {oppPlayerMcq?.points ?? ((oppPlayerMcq?.score ?? 0) * 100)} pts
                  </div>
                </div>
              </motion.div>
            </div>

            <div className="relative overflow-hidden rounded-3xl border border-purple-500/30 bg-[#0e0720]/95 p-6 md:p-8 shadow-[0_15px_40px_-10px_rgba(0,0,0,0.8)] backdrop-blur-2xl">
              {mcqState?.currentQuestion ? (
                <>
                  <div className="flex items-center justify-between gap-4 mb-4 flex-wrap">
                    <div className="flex items-center gap-2">
                      <span className="px-3.5 py-1 rounded-full text-xs font-mono font-bold uppercase tracking-wider bg-purple-900/60 text-purple-300 border border-purple-500/40">
                        {mcqState.currentQuestion.category}
                      </span>
                      <span className={cn(
                        "px-3.5 py-1 rounded-full text-xs font-mono font-bold uppercase tracking-wider border",
                        mcqState.currentQuestion.difficulty === 'HARD' ? "bg-red-950/60 text-red-400 border-red-500/40" :
                          mcqState.currentQuestion.difficulty === 'MEDIUM' ? "bg-amber-950/60 text-amber-400 border-amber-500/40" :
                            "bg-emerald-950/60 text-emerald-400 border-emerald-500/40"
                      )}>
                        {mcqState.currentQuestion.difficulty}
                      </span>
                      <div className="flex items-center gap-1 bg-purple-500/10 px-3 py-1 rounded-full border border-purple-500/30 shadow-[0_0_12px_rgba(168,85,247,0.2)] text-xs font-mono font-bold text-purple-300">
                        <span>🔥</span>
                        <span>STREAK</span>
                        <span className="text-purple-400 font-black">· {myPlayerMcq?.streak ?? 0}</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-3">
                      <div className="flex items-center gap-1 bg-amber-500/10 px-3 py-1 rounded-full border border-amber-500/30 shadow-[0_0_12px_rgba(245,158,11,0.25)]">
                        <span className="text-amber-400 text-xs animate-pulse">⚡</span>
                        <span className="text-amber-300 font-mono font-black text-xs tracking-wider">
                          {isMcq ? `${myPlayerMcq?.points ?? ((myPlayerMcq?.score ?? 0) * 100)} pts` : `${myPlayerCode?.points || 0} XP`}
                        </span>
                      </div>

                      <span className="h-4 w-px bg-white/20" />

                      <div className={cn(
                        "text-xs font-mono font-bold tracking-wider flex items-center gap-1.5 border px-3.5 py-1 rounded-full shadow-[0_0_12px_rgba(239,68,68,0.25)] transition-all",
                        mcqTimer <= 5
                          ? "bg-red-900/90 border-red-400 text-red-300 animate-pulse scale-105"
                          : mcqTimer <= 10
                            ? "bg-amber-950/80 border-amber-500/40 text-amber-400"
                            : "bg-red-950/80 border-red-500/40 text-red-400"
                      )}>
                        <span className="text-[11px] font-bold">TIME</span>
                        <span className="text-sm font-black">{mcqTimer.toString().padStart(2, "0")}s</span>
                      </div>
                    </div>
                  </div>

                  <div className="w-full bg-white/10 h-1.5 rounded-full overflow-hidden mb-6">
                    <div
                      className={cn(
                        "h-full rounded-full transition-all duration-1000 ease-linear shadow-[0_0_10px_rgba(217,70,239,0.7)]",
                        mcqTimer <= 5
                          ? "bg-gradient-to-r from-red-500 to-rose-600 shadow-[0_0_12px_rgba(239,68,68,0.8)]"
                          : mcqTimer <= 10
                            ? "bg-gradient-to-r from-amber-500 to-orange-500 shadow-[0_0_10px_rgba(245,158,11,0.7)]"
                            : "bg-gradient-to-r from-pink-500 via-purple-500 to-cyan-400 shadow-[0_0_10px_rgba(217,70,239,0.7)]"
                      )}
                      style={{ width: `${Math.max(0, Math.min(100, (mcqTimer / 30) * 100))}%` }}
                    />
                  </div>

                  <h3 className="text-xl md:text-2xl font-bold text-white mb-8 leading-relaxed tracking-wide font-fira-sans">
                    {mcqState.currentQuestion.question}
                  </h3>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
                    {mcqState.currentQuestion.options.map((option: string, idx: number) => {
                      const letter = String.fromCharCode(65 + idx);
                      const isCorrect = roundReveal ? idx === roundReveal.correctIndex : false;
                      const isMyChoice = myChosenIdx === idx;
                      const isOppChoice = oppChosenIdx === idx;

                      let cardStyle = "bg-[#130b29]/60 border-white/10 text-white hover:border-fuchsia-500/70 hover:bg-[#1e1045]";
                      let badgeStyle = "bg-white/10 text-white/60 group-hover:bg-[#d946ef] group-hover:text-white group-hover:scale-110";

                      if (selectedAnswer === idx && !roundReveal) {
                        cardStyle = "border-2 border-pink-500 bg-[#240c3c] text-white shadow-[0_0_20px_rgba(236,72,153,0.3)]";
                        badgeStyle = "bg-[#d946ef] text-white font-black";
                      }

                      if (roundReveal) {
                        if (isCorrect) {
                          cardStyle = "border-2 border-emerald-400 bg-emerald-950/80 text-white shadow-[0_0_20px_rgba(52,211,153,0.35)]";
                          badgeStyle = "bg-emerald-500 text-white font-black";
                        } else if (isMyChoice && !isCorrect) {
                          cardStyle = "border-2 border-rose-500 bg-rose-950/80 text-white shadow-[0_0_20px_rgba(244,63,94,0.35)]";
                          badgeStyle = "bg-rose-500 text-white font-black";
                        } else if (isOppChoice && !isCorrect) {
                          cardStyle = "border-2 border-cyan-500/60 bg-cyan-950/60 text-white";
                          badgeStyle = "bg-cyan-500 text-white font-black";
                        } else {
                          cardStyle = "bg-[#130b29]/30 border-white/5 text-white/40 opacity-50";
                          badgeStyle = "bg-white/5 text-white/40";
                        }
                      }

                      return (
                        <motion.button
                          key={idx}
                          initial={{ opacity: 0, y: 15 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{ delay: idx * 0.05, duration: 0.2 }}
                          whileHover={
                            selectedAnswer === null && !roundReveal && mcqTimer > 0
                              ? {
                                y: -8,
                                scale: 1.03,
                                transition: { duration: 0.12, ease: "easeOut" }
                              }
                              : {}
                          }
                          whileTap={selectedAnswer === null && !roundReveal && mcqTimer > 0 ? { scale: 0.97, y: -2, transition: { duration: 0.05 } } : {}}
                          onClick={() => handleMcqAnswer(idx)}
                          disabled={selectedAnswer !== null || roundReveal !== null || mcqTimer <= 0}
                          className={cn(
                            "group relative p-5 rounded-2xl border text-left font-semibold transition-colors transition-border duration-100 ease-out flex items-center justify-between gap-4 cursor-pointer backdrop-blur-md overflow-hidden",
                            cardStyle
                          )}
                        >
                          <div className="flex items-center gap-4 flex-1 min-w-0">
                            <span className={cn(
                              "size-8 rounded-full shrink-0 flex items-center justify-center font-mono text-xs font-bold transition-all duration-100 ease-out",
                              badgeStyle
                            )}>
                              {letter}
                            </span>
                            <span className="text-sm md:text-base leading-relaxed flex-1 font-inter font-medium">{option}</span>
                          </div>

                          {/* Choice indicators on reveal */}
                          {roundReveal && (
                            <div className="flex items-center gap-1.5 shrink-0 flex-wrap justify-end">
                              {isMyChoice && (
                                <span className={cn(
                                  "text-[10px] font-mono font-black uppercase px-2.5 py-1 rounded-full border shadow-sm flex items-center gap-1",
                                  isCorrect
                                    ? "bg-emerald-500/20 border-emerald-400 text-emerald-300"
                                    : "bg-rose-500/20 border-rose-400 text-rose-300"
                                )}>
                                  YOU {isCorrect ? "✓" : "✗"}
                                </span>
                              )}
                              {isOppChoice && (
                                <span className={cn(
                                  "text-[10px] font-mono font-black uppercase px-2.5 py-1 rounded-full border shadow-sm flex items-center gap-1",
                                  isCorrect
                                    ? "bg-cyan-500/20 border-cyan-400 text-cyan-300"
                                    : "bg-cyan-950/80 border-cyan-500/40 text-cyan-300"
                                )}>
                                  OPPONENT {isCorrect ? "✓" : "✗"}
                                </span>
                              )}
                              {isCorrect && !isMyChoice && !isOppChoice && (
                                <span className="text-[10px] font-mono font-black uppercase px-2.5 py-1 rounded-full bg-emerald-500/20 border border-emerald-400 text-emerald-300">
                                  CORRECT ✓
                                </span>
                              )}
                            </div>
                          )}
                        </motion.button>
                      );
                    })}
                  </div>

                  {/* Time's up waiting for reveal */}
                  {mcqTimer === 0 && !roundReveal && (
                    <div className="p-3.5 bg-red-500/15 border border-red-500/30 rounded-2xl text-center text-xs font-mono font-bold text-red-300 animate-pulse">
                      ⏱️ Time&apos;s up! Revealing round results...
                    </div>
                  )}

                  {/* Reveal summary & feedback notifications */}
                  {roundReveal && (
                    <div className="space-y-3">
                      {myChosenIdx === null && (
                        <div className="p-3.5 bg-amber-500/15 border border-amber-500/40 rounded-2xl text-amber-200 text-xs font-mono font-bold flex items-center justify-center gap-2 shadow-[0_0_15px_rgba(245,158,11,0.2)]">
                          <span>⚠️</span>
                          <span>You did not select any answer before time ran out!</span>
                        </div>
                      )}

                      {oppChosenIdx === null && (
                        <div className="p-2.5 bg-cyan-500/10 border border-cyan-500/20 rounded-xl text-cyan-300 text-xs font-mono text-center">
                          <span>ℹ️ {matchInfo.opponentUsername} did not select any answer.</span>
                        </div>
                      )}

                      <div className="p-4 bg-gradient-to-r from-purple-950/80 via-[#180f33]/90 to-purple-950/80 border border-purple-500/30 rounded-2xl backdrop-blur-xl shadow-lg flex flex-col md:flex-row items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5 text-sm font-semibold">
                          <CheckCircle2 className="size-5 text-emerald-400 shrink-0" />
                          <span className="text-white">
                            Correct Answer: <strong className="text-emerald-300 font-bold bg-emerald-500/20 px-2.5 py-0.5 rounded border border-emerald-500/40">{String.fromCharCode(65 + roundReveal.correctIndex)}</strong>
                          </span>
                        </div>

                        <div className="flex items-center gap-3 text-xs font-mono">
                          <div className={cn(
                            "px-3 py-1 rounded-full border font-bold flex items-center gap-1.5",
                            myChosenIdx === roundReveal.correctIndex
                              ? "bg-emerald-500/20 border-emerald-400/60 text-emerald-300"
                              : myChosenIdx === null
                                ? "bg-amber-500/20 border-amber-400/50 text-amber-300"
                                : "bg-rose-500/20 border-rose-400/60 text-rose-300"
                          )}>
                            <span>YOU:</span>
                            <span>{myChosenIdx === null ? "NO ANSWER ⏱" : myChosenIdx === roundReveal.correctIndex ? "CORRECT +1 ✅" : "WRONG ❌"}</span>
                          </div>

                          <div className={cn(
                            "px-3 py-1 rounded-full border font-bold flex items-center gap-1.5",
                            oppChosenIdx === roundReveal.correctIndex
                              ? "bg-emerald-500/20 border-emerald-400/60 text-emerald-300"
                              : oppChosenIdx === null
                                ? "bg-white/10 border-white/20 text-white/60"
                                : "bg-rose-500/20 border-rose-400/60 text-rose-300"
                          )}>
                            <span>OPPONENT:</span>
                            <span>{oppChosenIdx === null ? "NO ANSWER ⏱" : oppChosenIdx === roundReveal.correctIndex ? "CORRECT +1 ✅" : "WRONG ❌"}</span>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </>
              ) : mcqState?.status === 'WAITING_FOR_PLAYERS' ? (
                <div className="flex flex-col items-center justify-center py-16 px-4 text-center font-mono">
                  <div className="size-16 rounded-full bg-purple-500/20 border-2 border-purple-400 flex items-center justify-center mb-4 shadow-[0_0_25px_rgba(168,85,247,0.5)] animate-pulse">
                    <span className="text-2xl animate-bounce">⚡</span>
                  </div>
                  <h3 className="text-xl font-bold text-white mb-2 font-display tracking-wider">
                    SYNCHRONIZING ARENA...
                  </h3>
                  <p className="text-white/60 text-xs max-w-sm">
                    Connecting with {matchInfo.opponentUsername}. Question 1 starts simultaneously for both players at 30s!
                  </p>
                </div>
              ) : (
                <div className="text-center text-text-muted py-12 font-mono flex items-center justify-center gap-3">
                  <div className="animate-spin rounded-full h-5 w-5 border-t-2 border-b-2 border-purple-400"></div>
                  <span>Waiting for next question...</span>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="arena-main" style={{ display: "flex", flexDirection: "row" }}>
            <div
              className="arena-left flex flex-col min-w-0"
              style={{ width: `${leftWidth}%` }}
            >
              <div className="arena-problem-panel flex-1 min-h-0 bg-[#0d0a14] border border-white/5 rounded-xl p-4 md:p-8 relative overflow-y-auto mb-2 md:mb-4 flex flex-col">
                <div className="flex items-center justify-between mb-4 md:mb-6 gap-2 flex-wrap">
                  <span className="text-[#A78BFA] font-bold tracking-widest uppercase text-sm">
                    {isDebug ? "Problem" : "Exercise"}
                  </span>
                  <div className="flex items-center gap-2">
                    {isDebug ? (
                      <>
                        <span className="px-2.5 py-0.5 rounded-md bg-white/5 border border-white/10 text-zinc-200 font-mono text-xs font-medium">
                          {debugFilename}
                        </span>
                        {activeProblem?.debugConfig && (
                          <span className="text-xs font-mono text-zinc-400 px-2 py-0.5 rounded-md bg-white/[0.03] border border-white/10">
                            {activeProblem.debugConfig.bugCount} bugs
                          </span>
                        )}
                      </>
                    ) : (
                      <span className="text-xs text-text-muted font-medium">
                        Stage {myStage} of 6
                      </span>
                    )}
                  </div>
                </div>

                <h2 className="text-2xl md:text-[32px] leading-tight font-black font-lato text-white tracking-wide uppercase mb-4 drop-shadow-md break-words">
                  {isDebug
                    ? (activeProblem?.title || "Loading debug file...")
                    : `${String(myStage).padStart(2, "0")}. ${activeProblem?.title || `Stage ${myStage}`}`}
                </h2>

                <div className="mb-5 flex items-center">
                  <h3
                    className={`text-xl font-bold ${activeProblem?.difficulty === "EASY"
                      ? "text-[#3DCB7F]"
                      : activeProblem?.difficulty === "MEDIUM"
                        ? "text-[#F5C842]"
                        : "text-[#E85D5D]"
                      }`}
                  >
                    # {activeProblem?.difficulty || "MEDIUM"}
                  </h3>
                  {!isDebug && <span className="ml-3 text-xl">👾</span>}
                </div>

                <div className="text-zinc-200 leading-relaxed text-[15px] space-y-4 mb-6 font-fira-sans">
                  <div style={{ whiteSpace: "pre-wrap" }}>
                    {activeProblem?.description || "Loading problem details..."}
                  </div>
                </div>

                {isDebug && activeProblem?.debugConfig?.symptoms && activeProblem.debugConfig.symptoms.length > 0 && (
                  <div className="mb-5 rounded-xl border border-white/10 bg-white/[0.03] p-4">
                    <div className="text-[11px] font-mono font-semibold uppercase tracking-widest text-zinc-400 mb-2">
                      Symptoms
                    </div>
                    <ul className="space-y-1.5 text-xs text-zinc-300 list-disc pl-4">
                      {activeProblem.debugConfig.symptoms.map((sym, idx) => (
                        <li key={idx}>{sym}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {isDebug && activeProblem?.debugConfig?.errorLog && (
                  <div className="mb-5 rounded-xl border border-white/10 bg-black/60 p-4">
                    <div className="text-[11px] font-mono font-semibold uppercase tracking-widest text-zinc-400 mb-2">
                      Failure Log
                    </div>
                    <pre className="text-[11px] font-mono text-rose-200/80 whitespace-pre-wrap break-words max-h-40 overflow-y-auto">
                      {activeProblem.debugConfig.errorLog}
                    </pre>
                  </div>
                )}

                <div className="space-y-4 relative z-10 mt-auto">
                  {activeProblem?.testCases
                    ?.filter((tc) => tc.isPublic)
                    .map((tc, i) => (
                      <div
                        key={tc.id || i}
                        className="arena-example bg-black/50 border border-white/5 rounded-xl p-4"
                      >
                        <div className="arena-example-label text-[11px] font-bold text-[#A78BFA] mb-2 uppercase tracking-widest flex items-center gap-2">
                          <span className="w-1.5 h-1.5 rounded-full bg-[#A78BFA]" />
                          {isDebug ? `Case ${i + 1}` : `Example ${i + 1}`}
                        </div>
                        <div className="arena-example-row font-mono text-xs mb-1 flex gap-3 items-start">
                          <span className="arena-example-key text-text-muted select-none mt-0.5">
                            Input:
                          </span>
                          <code className="arena-example-val text-white bg-white/5 px-2 py-0.5 rounded border border-white/10 break-all">
                            {tc.input}
                          </code>
                        </div>
                        <div className="arena-example-row font-mono text-xs flex gap-3 items-start">
                          <span className="arena-example-key text-text-muted select-none mt-0.5">
                            Expected:
                          </span>
                          <code className="arena-example-val text-[#3DCB7F] bg-[#3DCB7F]/10 border border-[#3DCB7F]/20 px-2 py-0.5 rounded break-all">
                            {tc.expected}
                          </code>
                        </div>
                      </div>
                    ))}
                </div>
              </div>

              <div className="arena-players-section mt-2">
                <div className="arena-players-title text-[11px] font-bold text-text-muted uppercase tracking-widest mb-3">
                  Players
                </div>

                <div className="arena-player-card you">
                  <div className="size-11 rounded-full overflow-hidden shrink-0 border border-white/20 shadow-[0_0_10px_rgba(217,70,239,0.3)]">
                    <img
                      src={getAvatarUrl(userAvatar)}
                      alt={username}
                      className="size-full object-cover"
                      onError={(e) => {
                        (e.target as HTMLImageElement).src = '/images/avatars/nebula.webp';
                      }}
                    />
                  </div>
                  <div className="arena-player-info">
                    <span className="arena-player-name">
                      {username}{" "}
                      <span className="arena-you-tag">(you)</span>
                    </span>
                    <div className="arena-player-meta flex items-center gap-3">
                      <span className="arena-player-stage bg-white/10 px-2 py-0.5 rounded text-[10px] font-bold text-white uppercase tracking-widest">
                        {isDebug ? `${myBestPassed}/${debugTotalCases}` : `Stage ${myStage}`}
                      </span>
                      <span className="arena-player-hearts">
                        {isDebug
                          ? Array.from({ length: 5 }, (_, idx) => (
                              <Heart
                                key={idx}
                                className={cn(
                                  "size-3",
                                  idx < (myPlayerCode?.lives ?? 5)
                                    ? "fill-rose-500 text-rose-500"
                                    : "text-white/15"
                                )}
                              />
                            ))
                          : hearts(myPlayerCode?.lives ?? 5)}
                      </span>
                      {!isDebug && (
                        <span className="arena-player-pts text-[#F5C842] font-black text-sm">
                          🌟 {myPlayerCode?.points ?? 0} XP
                        </span>
                      )}
                      <span
                        className={`arena-player-status ${(myPlayerCode?.status || 'CODING')
                          .toLowerCase()
                          .replace("_", "-")} text-[10px] font-bold tracking-widest uppercase ml-auto`}
                      >
                        {myPlayerCode?.status === "CODING"
                          ? (isDebug ? "ACTIVE" : "CODING")
                          : myPlayerCode?.status === "DONE"
                            ? "DONE"
                            : myPlayerCode?.status === "STAYING"
                              ? "STAYING"
                              : myPlayerCode?.status === "WAITING_DECISION"
                                ? "DECIDING"
                                : myPlayerCode?.status === "ELIMINATED"
                                  ? "ELIMINATED"
                                  : isDebug && !myPlayerCode?.status
                                    ? "ACTIVE"
                                    : myPlayerCode?.status || "CODING"}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="arena-player-card bg-[#1C1929] border border-white/5 rounded-xl p-4 flex gap-4 items-center mt-2">
                  <div className="size-11 rounded-full overflow-hidden shrink-0 border border-white/20 shadow-[0_0_10px_rgba(6,182,212,0.3)]">
                    <img
                      src={getAvatarUrl(matchInfo.opponentAvatar)}
                      alt={matchInfo.opponentUsername}
                      className="size-full object-cover"
                      onError={(e) => {
                        (e.target as HTMLImageElement).src = '/images/avatars/nova.webp';
                      }}
                    />
                  </div>
                  <div className="arena-player-info flex-1">
                    <span className="arena-player-name text-sm font-bold text-white block mb-1">
                      {matchInfo.opponentUsername}
                    </span>
                    <div className="arena-player-meta flex items-center gap-3">
                      <span className="arena-player-stage bg-white/10 px-2 py-0.5 rounded text-[10px] font-bold text-white uppercase tracking-widest">
                        {isDebug ? `${oppBestPassed}/${debugTotalCases}` : `Stage ${oppPlayerCode?.currentStage ?? 1}`}
                      </span>
                      <span className="arena-player-hearts">
                        {isDebug
                          ? Array.from({ length: 5 }, (_, idx) => (
                              <Heart
                                key={idx}
                                className={cn(
                                  "size-3",
                                  idx < (oppPlayerCode?.lives ?? 5)
                                    ? "fill-rose-500 text-rose-500"
                                    : "text-white/15"
                                )}
                              />
                            ))
                          : hearts(oppPlayerCode?.lives ?? 5)}
                      </span>
                      {!isDebug && (
                        <span className="arena-player-pts text-[#F5C842] font-black text-sm">
                          🌟 {oppPlayerCode?.points ?? 0} XP
                        </span>
                      )}
                      <span
                        className={`arena-player-status ${(oppPlayerCode?.status || 'CODING')
                          .toLowerCase()
                          .replace("_", "-")} text-[10px] font-bold tracking-widest uppercase ml-auto`}
                      >
                        {oppPlayerCode?.status === "CODING"
                          ? (isDebug ? "ACTIVE" : "CODING")
                          : oppPlayerCode?.status === "DONE"
                            ? "DONE"
                            : oppPlayerCode?.status === "STAYING"
                              ? "STAYING"
                              : oppPlayerCode?.status === "WAITING_DECISION"
                                ? "DECIDING"
                                : oppPlayerCode?.status === "ELIMINATED"
                                  ? "ELIMINATED"
                                  : isDebug && !oppPlayerCode?.status
                                    ? "ACTIVE"
                                    : oppPlayerCode?.status || "CODING"}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div
              className="w-2 cursor-col-resize hover:bg-accent/30 transition-colors z-20 flex items-center justify-center shrink-0 group"
              onMouseDown={startDrag}
            >
              <div className="w-0.5 h-12 bg-white/10 group-hover:bg-accent/50 rounded-full transition-colors" />
            </div>

            <div
              className="arena-right flex flex-col flex-1 min-w-0"
              style={{ width: `${100 - leftWidth}%` }}
            >
              <div className="arena-editor-toolbar">
                <div className="arena-editor-toolbar-left">
                  {isDebug ? (
                    <FileCode2 className="size-3.5 text-zinc-400" />
                  ) : (
                    <span className="arena-editor-icon">📝</span>
                  )}
                  <span className="arena-editor-label">{isDebug ? debugFilename : "Editor"}</span>
                  {isDebug ? (
                    <span className="px-2 py-0.5 rounded bg-white/5 border border-white/10 text-[11px] font-mono text-zinc-300 font-medium">
                      {DEBUG_LANG_LABELS[language] || language}
                    </span>
                  ) : (
                    <select
                      className="arena-lang-select"
                      value={language}
                      onChange={handleLangChange}
                    >
                      <option value="python">Python 3</option>
                      <option value="java">Java</option>
                      <option value="cpp">C++</option>
                    </select>
                  )}
                </div>
                <span className="arena-char-count">{code.length} chars</span>
              </div>

              <div className="flex-1 w-full min-h-[200px] overflow-hidden py-2 bg-black">
                <Editor
                  height="100%"
                  language={MONACO_LANG_MAP[language] || language}
                  theme="pure-black"
                  beforeMount={(monaco: Monaco) => {
                    monaco.editor.defineTheme('pure-black', {
                      base: 'vs-dark',
                      inherit: true,
                      rules: [],
                      colors: {
                        'editor.background': '#000000',
                        'editorGutter.background': '#000000',
                        'editor.lineHighlightBackground': '#0a0a0a',
                      },
                    });
                  }}
                  onMount={(editor: { getValue: () => string; setValue: (v: string) => void }, monaco: Monaco) => {
                    monacoEditorRef.current = editor;
                    monaco.editor.setTheme('pure-black');
                    if (editor.getValue() !== codeRef.current) {
                      isProgrammaticEditRef.current = true;
                      try {
                        editor.setValue(codeRef.current);
                      } finally {
                        isProgrammaticEditRef.current = false;
                      }
                    }
                  }}
                  defaultValue={code}
                  onChange={(val: string | undefined) => {
                    if (!isProgrammaticEditRef.current) {
                      hasUserEditedRef.current = true;
                    }
                    const nextVal = val || '';
                    codeRef.current = nextVal;
                    setCode(nextVal);
                  }}
                  options={{
                    minimap: { enabled: false },
                    fontSize: 14,
                    wordWrap: "on",
                    scrollBeyondLastLine: false,
                    autoClosingBrackets: 'languageDefined',
                    autoClosingQuotes: 'languageDefined',
                    autoIndent: 'full',
                    formatOnType: false,
                    tabSize: 4,
                    insertSpaces: true,
                  }}
                />
              </div>

              <div className="arena-actions-bar">
                <div className="arena-actions-left">
                  {!isDebug && inDecision && (
                    <>
                      <button
                        className="arena-btn-skip"
                        onClick={() => handleDecision("skip")}
                      >
                        ⏭ Skip (−1 life)
                      </button>
                      <button
                        className="arena-btn-stay"
                        onClick={() => handleDecision("stay")}
                      >
                        ✋ Stay & Solve
                      </button>
                    </>
                  )}
                  {!isDebug && isBoss && (myPlayerCode?.points || 0) >= 100 && (
                    <button className="arena-btn-redeem" onClick={handleRedeem}>
                      ❤️ Redeem Life (100pt)
                    </button>
                  )}
                  {isDebug && roomNotice && (
                    <span className="text-xs font-mono text-amber-300">{roomNotice}</span>
                  )}
                </div>
                <div className="arena-actions-right">
                  {(isDebug || !inDecision) && (
                    <>
                      <button
                        className="arena-btn-run"
                        onClick={handleRunCode}
                        disabled={running || isElim || (isDebug && runCooldownSec > 0)}
                      >
                        {isDebug ? (
                          running ? (
                            "Running..."
                          ) : runCooldownSec > 0 ? (
                            `Wait ${runCooldownSec}s`
                          ) : (
                            <>
                              <Play className="size-3.5" />
                              Run
                            </>
                          )
                        ) : running ? (
                          "⏳ Running..."
                        ) : (
                          "▶ Run"
                        )}
                      </button>
                      <button
                        className="arena-btn-submit"
                        onClick={handleSubmitCode}
                        disabled={submitting || isWaiting || isElim}
                      >
                        {isDebug
                          ? (submitting ? "Judging..." : "Submit")
                          : (submitting ? "⏳ Judging..." : "⚡ Submit")}
                      </button>
                    </>
                  )}
                </div>
              </div>

              {!isDebug && (
                <div className="arena-stdin-section">
                  <div
                    className="arena-stdin-toggle cursor-pointer"
                    onClick={() => setShowStdin(!showStdin)}
                  >
                    <span>{showStdin ? "▲" : "▼"} Custom Input</span>
                  </div>
                  {showStdin && (
                    <textarea
                      className="arena-stdin-input"
                      placeholder="Enter custom input to pass to stdin..."
                      value={customStdin}
                      onChange={(e) => setCustomStdin(e.target.value)}
                      spellCheck={false}
                    />
                  )}
                </div>
              )}

              <div className="arena-output-section">
                <div className="arena-output-header">
                  <span className="arena-output-label">{isDebug ? "Output" : "Terminal"}</span>
                  {runResult && !execResult && (
                    <span
                      className={`arena-output-status ${runResult.timedOut || runResult.cooldown || runResult.compileError || runResult.status === "ERROR" || runResult.status === "RUNTIME_ERROR" || runResult.status === "WRONG_ANSWER" || (!isDebug && runResult.stderr) ? "error" : "success"
                        }`}
                    >
                      {formatRunStatusBadge(runResult, isDebug, runCooldownSec)}
                    </span>
                  )}
                  {execResult && (
                    <span
                      className={`arena-output-status ${execResult.status === "ACCEPTED" ? "success" : "error"
                        }`}
                    >
                      {isDebug
                        ? (execResult.status === "ACCEPTED"
                          ? `Accepted ${execResult.passedCount}/${execResult.totalCount}${execResult.cached ? " (cached)" : ""}`
                          : (execResult.status === "ERROR" || execResult.status === "RUNNER_ERROR") && (execResult.totalCount ?? 0) === 0
                            ? "Notice"
                            : `${(execResult.status || "FAILED").replace(/_/g, " ")} ${execResult.passedCount ?? 0}/${execResult.totalCount ?? 0}`)
                        : (execResult.status === "ACCEPTED"
                          ? `✅ ACCEPTED ${execResult.passedCount}/${execResult.totalCount}${execResult.cached ? " (cached)" : ""}`
                          : `❌ ${(execResult.status || "FAILED").replace(/_/g, " ")} ${execResult.passedCount ?? 0}/${execResult.totalCount ?? 0}`)}
                    </span>
                  )}
                </div>
                <div
                  className={`arena-output-body ${execResult
                    ? execResult.status === "ACCEPTED"
                      ? "success"
                      : "error"
                    : runResult
                      ? runResult.timedOut || runResult.cooldown || runResult.compileError || (runResult.status && runResult.status !== "ACCEPTED") || runResult.stderr
                        ? "warn"
                        : "success"
                      : ""
                    }`}
                >
                  {isDebug ? (
                    execResult ? (
                      ((execResult.status === "ERROR" || execResult.status === "RUNNER_ERROR") && (execResult.totalCount ?? 0) === 0
                        ? `${execResult.error || "Submission rejected."} (${execResult.livesRemaining ?? myPlayerCode?.lives ?? 0} lives left)`
                        : `${execResult.status === "ACCEPTED" ? `All ${execResult.passedCount}/${execResult.totalCount} passed` : `${(execResult.status || "FAILED").replace(/_/g, " ")} (${execResult.passedCount ?? 0}/${execResult.totalCount ?? 0}) · ${execResult.livesRemaining ?? myPlayerCode?.lives ?? 0} lives left`}` +
                          (execResult.execTimeMs ? ` · ${execResult.execTimeMs}ms` : "") +
                          (execResult.error ? `\nError: ${execResult.error}` : "")) +
                      (execResult.compileError ? `\n\nCompile Error:\n${execResult.compileError}` : "") +
                      (execResult.testCases?.length
                        ? "\n\n" +
                          execResult.testCases
                            .filter((tc) => tc.isPublic)
                            .map((tc, i) => `  ${tc.passed ? "PASS" : "FAIL"}  ${tc.name || `Case ${i + 1}`}${tc.error ? ` — ${tc.error}` : tc.actual ? ` (got: ${tc.actual})` : ""}`)
                            .join("\n")
                        : "") +
                      (execResult.stdout ? `\n\nStdout:\n${execResult.stdout}` : "") +
                      (!execResult.compileError && execResult.stderr ? `\n\nStderr:\n${execResult.stderr}` : "")
                    ) : runResult ? (
                      runResult.cooldown && !(runResult.testCases && runResult.testCases.length > 0)
                        ? (runResult.stderr || "Cooldown active.")
                        : runResult.timedOut
                          ? `Time Limit Exceeded (${runResult.execTimeMs ?? 4000}ms)`
                          : `${(runResult.status || "RUN").replace(/_/g, " ")} · ${runResult.passedCount ?? 0}/${runResult.totalCount ?? 3} passed` +
                            (runResult.execTimeMs ? ` · ${runResult.execTimeMs}ms` : "") +
                            (runResult.compileError ? `\n\nCompile Error:\n${runResult.compileError}` : "") +
                            (runResult.testCases?.length
                              ? "\n\n" +
                                runResult.testCases
                                  .filter((tc) => tc.isPublic)
                                  .map((tc, i) => `  ${tc.passed ? "PASS" : "FAIL"}  ${tc.name || `Case ${i + 1}`}${tc.error ? ` — ${tc.error}` : tc.actual ? ` (got: ${tc.actual})` : ""}`)
                                  .join("\n")
                              : "") +
                            (runResult.stdout ? `\n\nStdout:\n${runResult.stdout}` : "") +
                            (!runResult.compileError && runResult.stderr ? `\n\nStderr:\n${runResult.stderr}` : "")
                    ) : "Run tests to check output before submitting."
                  ) : execResult
                    ? execResult.status === "ACCEPTED"
                      ? `All ${execResult.passedCount} test cases passed! +${execResult.pointsAwarded ?? 0} points\n` +
                      (execResult.testCases
                        ?.filter((tc) => tc.isPublic)
                        .map(
                          (tc, i) =>
                            `\nTest ${i + 1} ✓  Input: ${tc.input}   Expected: ${tc.expected}`
                        )
                        .join("") || "")
                      : `${(execResult.status || "FAILED").replace(/_/g, " ")}  —  ${execResult.livesRemaining ?? myPlayerCode?.lives ?? 0} lives remaining\n` +
                      (execResult.error ? `Error: ${execResult.error}\n` : "") +
                      (execResult.testCases
                        ?.filter((tc) => tc.isPublic)
                        .map(
                          (tc, i) =>
                            `\nTest ${i + 1} ${tc.passed ? "✓" : "✗"}  Input: ${tc.input}   Expected: ${tc.expected}   Got: ${tc.actual || "(none)"}`
                        )
                        .join("") || "")
                    : runResult
                      ? runResult.timedOut
                        ? "Your code took too long to execute (Time limit: 5s)."
                        : runResult.stderr ||
                        runResult.stdout ||
                        "(No output produced)"
                      : "Click Run or Submit to view your execution results"}
                </div>
              </div>
            </div>
          </div>
        )}

        {!isMcq && (
          <div className="relative z-50 w-full h-14 bg-[#080312]/95 border-t border-purple-900/40 backdrop-blur-xl px-6 flex items-center justify-between shrink-0 shadow-[0_-4px_25px_rgba(0,0,0,0.8)]">
            <div className="flex items-center gap-4">
              <div className="flex items-center gap-2 text-xs font-mono font-bold text-purple-300/80">
                {isDebug ? (
                  <span className="text-zinc-300 font-medium">{debugFilename}</span>
                ) : (
                  <>
                    <span className="tracking-widest">STREAK</span>
                    <span className="text-purple-400 font-black">
                      · {myPlayerCode?.currentStage ? Math.max(0, myPlayerCode.currentStage - 1) : 0}
                    </span>
                  </>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2 sm:gap-3 min-w-0">
              <span className="hidden sm:inline font-mono font-bold text-white text-xs tracking-wider truncate">
                {activeProblem?.title || (isDebug ? "Debug Battle" : `Stage ${myStage}`)}
              </span>
              <span className="px-2.5 sm:px-3 py-1 rounded-full bg-white/5 text-zinc-200 border border-white/10 text-[11px] sm:text-xs font-mono font-semibold tracking-wider whitespace-nowrap">
                {isDebug ? `${myBestPassed}/${debugTotalCases} passed` : `STAGE ${myStage} / 6`}
              </span>
              <span className="px-2.5 sm:px-3 py-1 rounded-full bg-white/5 text-zinc-200 border border-white/10 text-[11px] sm:text-xs font-mono font-semibold tracking-wider whitespace-nowrap">
                {myPlayerCode?.lives ?? 5} {isDebug ? "lives" : "LIVES"}
              </span>
            </div>
          </div>
        )}

        {waitTimer > 0 && (
          <div className="arena-overlay">
            <div className="arena-overlay-spin">⏳</div>
            <div className="arena-overlay-title">WAITING FOR OPPONENT</div>
            <div className="arena-overlay-sub">
              They are deciding whether to skip or stay.
            </div>
            <div className="arena-overlay-countdown">{waitTimer}</div>
          </div>
        )}

        {effectiveDecTimer > 0 && (
          <div className="arena-overlay decision">
            <div className="arena-decision-modal">
              <div className="arena-decision-icon">⚠️</div>
              <div className="arena-decision-title">
                OPPONENT COMPLETED STAGE
              </div>
              <div className="arena-decision-desc">
                Your opponent just completed this stage! You have 15 seconds to
                decide whether to stay and try to solve it, or skip to the next
                stage at the cost of 1 life.
              </div>
              <div className="arena-decision-timer">{effectiveDecTimer}</div>
              <div className="arena-decision-actions">
                <button
                  className="arena-btn-skip"
                  onClick={() => handleDecision("skip")}
                >
                  Skip (−1 life)
                </button>
                <button
                  className="arena-btn-stay-lg"
                  onClick={() => handleDecision("stay")}
                >
                  Stay & Solve
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
