import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { Prisma } from '@prisma/client';
import { getEventAuthHeaders, getEventUserSession } from '@/lib/eventAuth';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const EVENT_BACKEND_URL = process.env.EVENT_BACKEND_URL || 'http://localhost:3002';
const isUuid = (val: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val);

interface MCQOptionConfig {
  id: string;
  isCorrect?: boolean;
}

interface QuestionConfig {
  id: string;
  type?: string;
  marks?: number;
  points?: number;
  options?: MCQOptionConfig[];
}

function calculateSubmissionScore(
  submissionConfig: unknown,
  mcqAnswers?: Record<string, string | string[]>,
  codeAnswers?: Record<string, string>,
): number {
  const subConfig =
    submissionConfig && typeof submissionConfig === 'object'
      ? (submissionConfig as Record<string, unknown>)
      : {};
  const assessmentDetails =
    subConfig.assessment_details && typeof subConfig.assessment_details === 'object'
      ? (subConfig.assessment_details as Record<string, unknown>)
      : {};
  const questions = Array.isArray(assessmentDetails.questions)
    ? (assessmentDetails.questions as QuestionConfig[])
    : [];

  if (questions.length > 0) {
    let totalScore = 0;
    for (const q of questions) {
      if (q.type === 'mcq' && mcqAnswers && typeof mcqAnswers === 'object') {
        const rawChosen = mcqAnswers[q.id];
        const chosenList = Array.isArray(rawChosen)
          ? rawChosen.map(String)
          : typeof rawChosen === 'string' && rawChosen.trim().length > 0
            ? rawChosen.split(',').map((s) => s.trim()).filter(Boolean)
            : [];
        if (chosenList.length === 0) continue;

        const options = Array.isArray(q.options) ? q.options : [];
        const correctOptIds = options.filter((o) => o.isCorrect).map((o) => String(o.id));
        const hasWrongSelection = chosenList.some((optId) => !correctOptIds.includes(optId));
        if (!hasWrongSelection && correctOptIds.length > 0) {
          const qMarks = Number(q.marks || q.points) || 10;
          const correctChosen = chosenList.filter((optId) => correctOptIds.includes(optId)).length;
          totalScore += Math.round((correctChosen / correctOptIds.length) * qMarks);
        }
      } else if (q.type === 'coding' && codeAnswers && typeof codeAnswers === 'object') {
        const code = codeAnswers[q.id];
        const qPoints = Number(q.points || q.marks) || 50;
        if (typeof code === 'string' && code.trim().length > 30) {
          totalScore += qPoints;
        }
      }
    }
    return totalScore;
  }

  let calculatedScore = 100;
  if (mcqAnswers && typeof mcqAnswers === 'object') {
    calculatedScore += Object.keys(mcqAnswers).length * 50;
  }
  if (codeAnswers && typeof codeAnswers === 'object') {
    const nonDefaultCodeCount = Object.values(codeAnswers).filter(
      (c) => typeof c === 'string' && c.trim().length > 30,
    ).length;
    calculatedScore += nonDefaultCodeCount * 100;
  }
  return calculatedScore;
}

async function resolveEventAndUser(req: NextRequest, identifier: string, bodyEmail?: unknown) {
  const [session, event] = await Promise.all([
    getEventUserSession(req),
    prisma.events.findFirst({
      where: {
        OR: [
          { slug: { equals: identifier, mode: 'insensitive' } },
          ...(isUuid(identifier) ? [{ id: identifier }] : []),
        ],
      },
      select: {
        id: true,
        status: true,
        ends_at: true,
        submission_config: true,
      },
    }),
  ]);

  let userId = session?.userId ?? null;
  let userEmail = session?.email?.trim().toLowerCase() ?? null;

  if (!userId && event) {
    const subConfig =
      event.submission_config && typeof event.submission_config === 'object'
        ? (event.submission_config as Record<string, unknown>)
        : {};
    const requiresLogin = Boolean(
      subConfig.require_login ||
      subConfig.requires_login ||
      subConfig.registration_requires_login,
    );

    const fallbackEmailRaw =
      req.headers.get('x-user-email') ||
      req.nextUrl.searchParams.get('email') ||
      (typeof bodyEmail === 'string' ? bodyEmail : '');
    const fallbackEmail = fallbackEmailRaw?.trim().toLowerCase() || null;

    if (!requiresLogin && fallbackEmail) {
      const dbUser = await prisma.users.findUnique({
        where: { email: fallbackEmail },
        select: { id: true, email: true },
      });
      if (dbUser) {
        userId = dbUser.id;
        userEmail = dbUser.email.trim().toLowerCase();
      }
    }
  }

  return { userId, userEmail, event };
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const decodedId = decodeURIComponent(id).trim();
  const body = await req.json().catch(() => ({})) as {
    submission_url?: string;
    demo_url?: string;
    video_url?: string;
    tech_stack?: string;
    description?: string;
    mcqAnswers?: Record<string, string | string[]>;
    codeAnswers?: Record<string, string>;
    questionTimes?: Record<string, number>;
    totalTimeSeconds?: number;
    submitted_at?: string;
    email?: string;
  };

  // 1. Handle directly via Prisma PostgreSQL first (fast & independent of port 3002)
  try {
    const { userId, userEmail, event } = await resolveEventAndUser(req, decodedId, body.email);

    if (!userId) {
      return NextResponse.json({ error: 'Please log in to submit' }, { status: 401 });
    }

    const {
      submission_url,
      demo_url,
      video_url,
      tech_stack,
      description,
      mcqAnswers,
      codeAnswers,
      questionTimes,
      totalTimeSeconds,
      submitted_at,
    } = body;

    if (!submission_url) {
      return NextResponse.json({ error: 'submission_url is required' }, { status: 400 });
    }

    if (!event) {
      return NextResponse.json({ error: 'Event not found' }, { status: 404 });
    }

    if (event.status !== 'ongoing' && event.status !== 'published') {
      return NextResponse.json(
        { error: 'Event is not currently accepting submissions' },
        { status: 400 },
      );
    }

    const registration = await prisma.event_registrations.findFirst({
      where: {
        event_id: event.id,
        OR: [
          { user_id: userId },
          ...(userEmail ? [{ email: { equals: userEmail, mode: 'insensitive' as const } }] : []),
        ],
      },
      orderBy: { registered_at: 'desc' },
    });

    if (
      !registration ||
      registration.status === 'disqualified' ||
      registration.status === 'withdrawn'
    ) {
      return NextResponse.json(
        { error: 'You must be a registered participant to submit' },
        { status: 403 },
      );
    }

    const submissionDetails = {
      demo_url: demo_url ?? null,
      video_url: video_url ?? null,
      tech_stack: tech_stack ?? null,
      description: description ?? null,
      mcqAnswers: mcqAnswers ?? null,
      codeAnswers: codeAnswers ?? null,
      questionTimes: questionTimes ?? {},
      totalTimeSeconds: totalTimeSeconds ?? 0,
      submitted_at:
        typeof submitted_at === 'string' && submitted_at
          ? submitted_at
          : new Date().toISOString(),
    };

    const calculatedScore = calculateSubmissionScore(
      event.submission_config,
      mcqAnswers,
      codeAnswers,
    );

    const [updated] = await Promise.all([
      prisma.event_registrations.update({
        where: { id: registration.id },
        data: {
          submission_url,
          submission_details_json: submissionDetails as unknown as Prisma.InputJsonValue,
        },
      }),
      prisma.event_leaderboard
        .upsert({
          where: {
            event_id_user_id: {
              event_id: event.id,
              user_id: registration.user_id,
            },
          },
          create: {
            event_id: event.id,
            user_id: registration.user_id,
            score: calculatedScore,
          },
          update: {
            score: calculatedScore,
            updated_at: new Date(),
          },
        })
        .catch((e) => {
          console.warn('[Leaderboard Auto Sync Warning]:', e);
        }),
    ]);

    return NextResponse.json({
      success: true,
      registration: updated,
      score: calculatedScore,
    });
  } catch (dbErr) {
    console.error(`[POST /api/events/${id}/submit DB error]:`, dbErr);
  }

  // 2. Fallback to external backend only if DB path failed unexpectedly
  try {
    const authHeaders = await getEventAuthHeaders(req);
    const targetUrl = `${EVENT_BACKEND_URL}/api/events/${encodeURIComponent(decodedId)}/submit`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 1500);
    const res = await fetch(targetUrl, {
      signal: controller.signal,
      method: 'POST',
      headers: {
        ...authHeaders,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    clearTimeout(timeoutId);

    const data = await res.json();
    return NextResponse.json(data, { status: res.status });
  } catch (err) {
    console.error(`[POST /api/events/${id}/submit proxy] Error:`, err);
    return NextResponse.json({ error: 'Failed to process submission' }, { status: 500 });
  }
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const decodedId = decodeURIComponent(id).trim();

  // 1. Handle directly via Prisma PostgreSQL first
  try {
    const { userId, userEmail, event } = await resolveEventAndUser(req, decodedId);

    if (!userId) {
      return NextResponse.json({ error: 'Please log in to view submission' }, { status: 401 });
    }

    if (!event) {
      return NextResponse.json({ error: 'Event not found' }, { status: 404 });
    }

    const registration = await prisma.event_registrations.findFirst({
      where: {
        event_id: event.id,
        status: 'registered',
        OR: [
          { user_id: userId },
          ...(userEmail ? [{ email: { equals: userEmail, mode: 'insensitive' as const } }] : []),
        ],
      },
      orderBy: { registered_at: 'desc' },
      select: {
        submission_url: true,
        submission_details_json: true,
        team_name: true,
        team_code: true,
      },
    });

    return NextResponse.json(
      { submission: registration ?? null },
      {
        headers: {
          'Cache-Control': 'private, no-cache, no-transform',
        },
      },
    );
  } catch (dbErr) {
    console.error(`[GET /api/events/${id}/submit DB error]:`, dbErr);
  }

  // 2. Fallback to external backend only if DB path failed unexpectedly
  try {
    const authHeaders = await getEventAuthHeaders(req);
    const targetUrl = `${EVENT_BACKEND_URL}/api/events/${encodeURIComponent(decodedId)}/submit`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 1500);
    const res = await fetch(targetUrl, {
      signal: controller.signal,
      method: 'GET',
      headers: authHeaders,
      cache: 'no-store',
    });
    clearTimeout(timeoutId);

    const data = await res.json();
    return NextResponse.json(data, {
      status: res.status,
      headers: {
        'Cache-Control': 'private, no-cache, no-transform',
      },
    });
  } catch (err) {
    console.error(`[GET /api/events/${id}/submit proxy] Error:`, err);
    return NextResponse.json({ error: 'Failed to fetch submission' }, { status: 500 });
  }
}
