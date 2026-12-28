import { NextRequest, NextResponse } from 'next/server';
import { isValidEventId, sanitizeDebugConfig } from '@/lib/battleEvent';

const BATTLE_URL = process.env.BATTLE_ARENA_URL || 'http://localhost:3001';
const ALLOWED_LANGS = new Set(['python', 'javascript', 'java', 'cpp']);

interface PublicExampleRow {
  index?: number;
  name?: string;
  input?: string;
  expected?: string;
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  if (!isValidEventId(id)) {
    return NextResponse.json({ error: 'Invalid problem ID' }, { status: 400 });
  }

  const rawLang = (req.nextUrl.searchParams.get('lang') || '').trim().toLowerCase();
  if (rawLang && !ALLOWED_LANGS.has(rawLang)) {
    return NextResponse.json({ error: 'Invalid language' }, { status: 400 });
  }

  const backendUrl = rawLang
    ? `${BATTLE_URL}/api/problems/${id}?lang=${encodeURIComponent(rawLang)}`
    : `${BATTLE_URL}/api/problems/${id}`;

  try {
    const res = await fetch(backendUrl, {
      next: { revalidate: 120 },
      headers: { Accept: 'application/json' },
    });
    const data = await res.json();
    return NextResponse.json(data, {
      status: res.status,
      headers: {
        'Cache-Control': 'public, s-maxage=120, stale-while-revalidate=600',
      },
    });
  } catch {
    try {
      const prisma = (await import('@/lib/prisma')).default;
      const prob = await prisma.battle_problems.findUnique({
        where: { id },
        select: {
          id: true,
          title: true,
          description: true,
          difficulty: true,
          problem_type: true,
          language: true,
          is_active: true,
          base_points: true,
          time_limit_sec: true,
          memory_limit_mb: true,
          starter_codes_json: true,
          debug_config_json: true,
          variants: {
            where: rawLang ? { language: rawLang } : undefined,
            orderBy: [{ is_active: 'desc' }, { language: 'asc' }],
            take: 1,
            // Explicitly omit server-only worker_code.
            select: {
              id: true,
              language: true,
              filename: true,
              description: true,
              starter_code: true,
              error_log: true,
              symptoms_json: true,
              public_examples_json: true,
              baseline_passed: true,
              bug_count: true,
              time_limit_sec: true,
              memory_limit_mb: true,
              is_active: true,
            },
          },
          test_cases: {
            where: { is_public: true },
            select: { id: true, input: true, expected: true, is_public: true },
          },
          _count: {
            select: { test_cases: true, debug_cases: true },
          },
        },
      });
      if (!prob) {
        return NextResponse.json({ error: 'Problem not found' }, { status: 404 });
      }

      if (prob.problem_type === 'debug' && prob.variants.length > 0) {
        const v = prob.variants[0];
        const rawExamples = Array.isArray(v.public_examples_json)
          ? (v.public_examples_json as PublicExampleRow[])
          : [];
        const symptoms = Array.isArray(v.symptoms_json)
          ? v.symptoms_json.filter((s): s is string => typeof s === 'string')
          : [];

        return NextResponse.json({
          id: prob.id,
          variantId: v.id,
          title: prob.title,
          description: v.description || prob.description,
          difficulty: prob.difficulty,
          problemType: prob.problem_type,
          language: v.language,
          isActive: prob.is_active && v.is_active,
          basePoints: prob.base_points,
          timeLimitSec: v.time_limit_sec,
          memoryLimitMb: v.memory_limit_mb,
          starterCodes: { [v.language]: v.starter_code },
          debugConfig: {
            filename: v.filename,
            errorLog: v.error_log,
            symptoms,
            baselinePassed: v.baseline_passed,
            bugCount: v.bug_count,
          },
          totalTestCount: prob._count.debug_cases,
          testCases: rawExamples.map((ex, idx) => ({
            id: `${v.id}-${ex.index ?? idx + 1}`,
            problemId: prob.id,
            name: typeof ex.name === 'string' ? ex.name : undefined,
            input: typeof ex.input === 'string' ? ex.input : '',
            expected: typeof ex.expected === 'string' ? ex.expected : '',
            isPublic: true,
          })),
        });
      }

      return NextResponse.json({
        id: prob.id,
        title: prob.title,
        description: prob.description,
        difficulty: prob.difficulty,
        problemType: prob.problem_type,
        language: prob.language,
        isActive: prob.is_active,
        basePoints: prob.base_points,
        timeLimitSec: prob.time_limit_sec,
        memoryLimitMb: prob.memory_limit_mb,
        starterCodes: (prob.starter_codes_json as Record<string, string>) || {},
        debugConfig: sanitizeDebugConfig(prob.debug_config_json),
        totalTestCount: prob._count.test_cases,
        testCases: prob.test_cases.map((tc) => ({
          id: tc.id,
          problemId: prob.id,
          input: tc.input,
          expected: tc.expected,
          isPublic: tc.is_public,
        })),
      });
    } catch (dbErr) {
      console.error('[problems/[id]] DB fallback failed:', dbErr);
    }
    return NextResponse.json({ error: 'Battle Arena backend unreachable' }, { status: 503 });
  }
}
