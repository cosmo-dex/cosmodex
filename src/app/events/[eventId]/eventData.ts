import { cache } from "react";
import prisma from "@/lib/prisma";
import { isPrivateEvent } from "@/lib/publicEvents";

interface EventData {
  id: string;
  title: string;
  slug: string | null;
  tagline: string | null;
  description: string | null;
  banner_url: string | null;
  starts_at: string | null;
  ends_at: string | null;
  status: string;
  submission_config: Record<string, unknown> | null;
  is_private?: boolean;
}

const EVENT_BACKEND_URL =
  process.env.EVENT_BACKEND_URL ||
  process.env.NEXT_PUBLIC_EVENT_BACKEND_URL ||
  "https://event-backend-golang.onrender.com";

const isUuid = (val: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val);

export const getEventData = cache(async (eventId: string): Promise<EventData | null> => {
  // 1. Direct Prisma lookup first (fastest, ~2-5ms in Server Components)
  try {
    const decoded = decodeURIComponent(eventId).trim();
    const event = await prisma.events.findFirst({
      where: {
        OR: [
          { slug: { equals: decoded, mode: 'insensitive' } },
          ...(isUuid(decoded) ? [{ id: decoded }] : []),
        ],
      },
      select: {
        id: true,
        title: true,
        slug: true,
        tagline: true,
        description: true,
        banner_url: true,
        starts_at: true,
        ends_at: true,
        status: true,
        submission_config: true,
      },
    });
    if (event) {
      return {
        ...event,
        starts_at: event.starts_at?.toISOString() ?? null,
        ends_at: event.ends_at?.toISOString() ?? null,
        is_private: isPrivateEvent(event.submission_config),
        submission_config: event.submission_config as Record<string, unknown> | null,
      };
    }
  } catch {
    // Continue to external fetch fallback if DB lookup fails
  }

  // 2. Fallback to external event backend with fast timeout
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 1200);
    const res = await fetch(
      `${EVENT_BACKEND_URL}/api/events/${encodeURIComponent(eventId)}`,
      {
        signal: controller.signal,
        cache: "no-store",
      }
    );
    clearTimeout(timeoutId);
    if (!res.ok) return null;
    const data = await res.json();
    return data?.event || null;
  } catch {
    return null;
  }
});
