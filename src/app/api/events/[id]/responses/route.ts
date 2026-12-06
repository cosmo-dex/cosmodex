import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { getEventUserSession } from '@/lib/eventAuth';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const isUuid = (val: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val);

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const decodedId = decodeURIComponent(id).trim();

  try {
    const [session, event] = await Promise.all([
      getEventUserSession(req),
      prisma.events.findFirst({
        where: {
          OR: [
            { slug: { equals: decodedId, mode: 'insensitive' } },
            ...(isUuid(decodedId) ? [{ id: decodedId }] : []),
          ],
        },
        select: { id: true },
      }),
    ]);

    if (!session?.userId) {
      return NextResponse.json({ error: 'Please log in to view responses' }, { status: 401 });
    }

    if (!event) {
      return NextResponse.json({ error: 'Event not found' }, { status: 404 });
    }

    const responses = await prisma.event_user_responses.findMany({
      where: {
        event_id: event.id,
        user_id: session.userId,
      },
      orderBy: { submitted_at: 'desc' },
    });

    return NextResponse.json(
      { responses },
      {
        status: 200,
        headers: {
          'Cache-Control': 'private, no-cache, no-transform',
        },
      },
    );
  } catch (err) {
    console.error(`[GET /api/events/${id}/responses] Error:`, err);
    return NextResponse.json({ error: 'Failed to retrieve responses' }, { status: 500 });
  }
}
