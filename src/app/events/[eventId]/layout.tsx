import type { Metadata } from "next";
import { EventBattleProvider } from "@/providers/EventBattleContext";
import { getEventData } from "./eventData";
import { PUBLIC_EVENT_STATUSES } from "@/lib/publicEvents";

interface Props {
  children: React.ReactNode;
  params: Promise<{ eventId: string }>;
}

export const metadata: Metadata = {
  alternates: { canonical: null },
  openGraph: null,
  twitter: null,
  robots: { index: false },
};

export default async function EventDetailLayout({ children, params }: Props) {
  const { eventId } = await params;
  const record = await getEventData(eventId);
  const event = PUBLIC_EVENT_STATUSES.some((status) => status === record?.status) ? record : null;

  const subConfig = (event?.submission_config || {}) as Record<string, unknown>;
  const battleConfig = subConfig.battle_arena as { enabled?: boolean; allowed_modes?: ('code' | 'mcq')[] } | undefined;
  const isBattleArenaEnabled = Boolean(
    battleConfig?.enabled &&
    Array.isArray(battleConfig?.allowed_modes) &&
    battleConfig.allowed_modes.length > 0
  );
  const allowedModes = isBattleArenaEnabled
    ? battleConfig!.allowed_modes!
    : (['code', 'mcq'] as ('code' | 'mcq')[]);

  return (
    <EventBattleProvider
      eventId={eventId}
      canonicalEventId={event?.id}
      isBattleArenaEnabled={isBattleArenaEnabled}
      allowedModes={allowedModes}
    >
      {children}
    </EventBattleProvider>
  );
}
