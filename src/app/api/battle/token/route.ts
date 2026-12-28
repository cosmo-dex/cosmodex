import { NextRequest, NextResponse } from 'next/server';
import jwt from 'jsonwebtoken';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import prisma from '@/lib/prisma';
import { verifySession, SESSION_COOKIE } from '@/lib/session';

const INSECURE_PLACEHOLDER_SECRETS = new Set([
  'secret',
  'replace-with-at-least-32-char-shared-jwt-secret',
  'dev-only-insecure-jwt-secret-change-me',
]);

function getJwtSecret(): string {
  const secret = (process.env.JWT_SECRET || '').trim();
  if (process.env.NODE_ENV === 'production') {
    if (process.env.NEXT_PHASE === 'phase-production-build') {
      return 'cosmodex-build-time-fallback-jwt-secret-min-32-chars!!';
    }
    if (secret.length < 32 || INSECURE_PLACEHOLDER_SECRETS.has(secret.toLowerCase())) {
      throw new Error('JWT_SECRET must be set to a non-placeholder value of at least 32 characters in production');
    }
    return secret;
  }
  return secret || 'secret';
}

export async function GET(req: NextRequest) {
  let userId: string | null = null;
  let username: string | null = null;
  let role: string = 'student';

  const sessionCookie = req.cookies.get(SESSION_COOKIE);
  const parsed = await verifySession(sessionCookie?.value);
  if (parsed?.userId && parsed?.username) {
    userId = parsed.userId;
    username = parsed.username;
    role = parsed.role ?? 'student';
  }

  if (!userId || !username) {
    const session = await getServerSession(authOptions);
    if (session?.user?.email) {
      const dbUser = await prisma.users.findUnique({
        where: { email: session.user.email.trim().toLowerCase() },
        select: { id: true, username: true, role: true },
      });
      if (dbUser) {
        userId = dbUser.id;
        username = dbUser.username;
        role = dbUser.role ?? 'student';
      }
    }
  }

  if (!userId || !username) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }

  const token = jwt.sign(
    { userId, username, role },
    getJwtSecret(),
    { expiresIn: '2h' }
  );

  return NextResponse.json({ token, userId, username });
}
