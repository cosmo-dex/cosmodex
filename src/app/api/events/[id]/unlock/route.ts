import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { isPrivateEvent, sanitizePublicEventDetail } from '@/lib/publicEvents';
import { signSession } from '@/lib/session';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const isUuid = (val: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val);

interface RateLimitEntry {
  attempts: number;
  lastAttempt: number;
}

const rateLimitMap = new Map<string, RateLimitEntry>();
const MAX_ATTEMPTS = 5;
const WINDOW_MS = 15 * 60 * 1000;

function checkRateLimit(key: string): { allowed: boolean; remaining: number } {
  const now = Date.now();
  const entry = rateLimitMap.get(key);

  if (!entry) {
    return { allowed: true, remaining: MAX_ATTEMPTS };
  }

  if (now - entry.lastAttempt > WINDOW_MS) {
    rateLimitMap.delete(key);
    return { allowed: true, remaining: MAX_ATTEMPTS };
  }

  if (entry.attempts >= MAX_ATTEMPTS) {
    return { allowed: false, remaining: 0 };
  }

  return { allowed: true, remaining: MAX_ATTEMPTS - entry.attempts };
}

function recordFailedAttempt(key: string) {
  const now = Date.now();
  const entry = rateLimitMap.get(key);
  if (!entry || now - entry.lastAttempt > WINDOW_MS) {
    rateLimitMap.set(key, { attempts: 1, lastAttempt: now });
  } else {
    entry.attempts += 1;
    entry.lastAttempt = now;
  }
}

function clearRateLimit(key: string) {
  rateLimitMap.delete(key);
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  try {
    const identifier = decodeURIComponent(id).trim();
    if (!identifier) {
      return NextResponse.json({ error: 'Event not found' }, { status: 404 });
    }

    const event = await prisma.events.findFirst({
      where: {
        OR: [
          { slug: { equals: identifier, mode: 'insensitive' } },
          ...(isUuid(identifier) ? [{ id: identifier }] : []),
        ],
      },
      include: {
        _count: {
          select: {
            event_registrations: {
              where: { status: 'registered' },
            },
          },
        },
      },
    });

    if (!event) {
      return NextResponse.json({ error: 'Event not found' }, { status: 404 });
    }

    if (!isPrivateEvent(event.submission_config)) {
      return NextResponse.json(
        {
          error: 'This event is public and does not require an unlock secret.',
          unlocked: true,
          is_private: false,
          event_id: event.id,
        },
        { status: 400 },
      );
    }

    const ip =
      req.headers.get('x-forwarded-for')?.split(',')[0].trim() ||
      req.headers.get('x-real-ip') ||
      '127.0.0.1';
    const rateLimitKey = `${ip}:${event.id}`;
    const rateLimit = checkRateLimit(rateLimitKey);

    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: 'Too many invalid unlock attempts. Please wait 15 minutes before trying again.' },
        {
          status: 429,
          headers: {
            'Retry-After': '900',
          },
        },
      );
    }

    const body = await req.json().catch(() => ({})) as Record<string, unknown>;
    const userSecret =
      typeof body.secret === 'string'
        ? body.secret.trim()
        : typeof body.secret_password === 'string'
          ? body.secret_password.trim()
          : '';

    if (!userSecret) {
      return NextResponse.json(
        { error: 'Secret password is required to unlock this event.' },
        { status: 400 },
      );
    }

    const subConfig = (event.submission_config as Record<string, unknown>) || {};
    const privateAccess = (subConfig.private_access as Record<string, unknown>) || {};
    const storedSecret =
      typeof privateAccess.secret_password === 'string'
        ? privateAccess.secret_password.trim()
        : typeof privateAccess.secret === 'string'
          ? privateAccess.secret.trim()
          : '';

    if (!storedSecret) {
      return NextResponse.json(
        { error: 'Event private access configuration is invalid.' },
        { status: 500 },
      );
    }

    if (userSecret !== storedSecret) {
      recordFailedAttempt(rateLimitKey);
      const remainingAttempts = Math.max(0, rateLimit.remaining - 1);
      return NextResponse.json(
        {
          error: 'Invalid secret password or access code.',
          remaining_attempts: remainingAttempts,
        },
        { status: 401 },
      );
    }

    clearRateLimit(rateLimitKey);

    const unlockToken = await signSession(
      {
        userId: `unlocked:${event.id}`,
        username: `event_unlocked_${event.id}`,
        email: `unlock@${event.id}`,
        role: 'event_guest',
      },
      60 * 60 * 24,
    );

    const sanitizedDetail = sanitizePublicEventDetail(event);

    const response = NextResponse.json(
      {
        success: true,
        unlocked: true,
        unlock_token: unlockToken,
        event_id: event.id,
        event: {
          ...sanitizedDetail,
          is_private: true,
          secret_id:
            typeof privateAccess.secret_id === 'string'
              ? privateAccess.secret_id
              : undefined,
          is_unlocked: true,
        },
      },
      {
        status: 200,
        headers: {
          'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
        },
      },
    );

    response.cookies.set(`event_unlock_${event.id}`, unlockToken, {
      path: '/',
      httpOnly: false,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: 60 * 60 * 24,
    });

    return response;
  } catch (err) {
    console.error(`[POST /api/events/${id}/unlock] Error:`, err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
