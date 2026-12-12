import type { Metadata } from "next";
import BreadcrumbSchema from "@/components/seo/BreadcrumbSchema";
import EventSchema from "@/components/seo/EventSchema";
import { isPrivateEvent, PUBLIC_EVENT_STATUSES } from "@/lib/publicEvents";
import { publicPageMetadata, siteOrigin } from "@/lib/seo";
import EventDetails from "./EventDetails";
import { getEventData } from "./eventData";

type Props = { params: Promise<{ eventId: string }> };

async function getPublicEvent(eventId: string) {
  const event = await getEventData(eventId);
  if (!event || event.is_private !== false || isPrivateEvent(event.submission_config) ||
      typeof event.slug !== "string" || !event.slug.trim() || [".", ".."].includes(event.slug.trim()) ||
      typeof event.title !== "string" || !event.title.trim() ||
      !PUBLIC_EVENT_STATUSES.some((status) => status === event.status)) {
    return null;
  }

  return {
    ...event,
    path: "/events/" + encodeURIComponent(event.slug),
    summary: [event.tagline, event.description].find((text) => typeof text === "string" && text.trim())?.trim() || "",
  };
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { eventId } = await params;
  const event = await getPublicEvent(eventId);
  if (!event) return { title: "Event details", openGraph: null, twitter: null };

  const metadata = publicPageMetadata(event.path, event.title, event.summary.slice(0, 160) || "View event details on CosmoDex.");
  return {
    ...metadata,
    robots: { index: true, follow: true },
    openGraph: { ...metadata.openGraph, images: event.banner_url || undefined },
    twitter: { ...metadata.twitter, card: "summary_large_image", images: event.banner_url || undefined },
  };
}

export default async function Page({ params }: Props) {
  const { eventId } = await params;
  const event = await getPublicEvent(eventId);
  const eventUrl = event ? siteOrigin + event.path : null;
  const startDate = event?.starts_at;
  const endDate = event?.ends_at;

  return (
    <>
      {event && eventUrl && (
        <>
          <BreadcrumbSchema items={[
            { name: "Home", url: siteOrigin + "/" },
            { name: "Events", url: siteOrigin + "/events" },
            { name: event.title, url: eventUrl },
          ]} />
          {startDate && Number.isFinite(Date.parse(startDate)) && (
            <EventSchema
              name={event.title}
              description={event.summary || undefined}
              startDate={startDate}
              endDate={endDate && Date.parse(endDate) >= Date.parse(startDate) ? endDate : undefined}
              url={eventUrl}
              imageUrl={event.banner_url}
            />
          )}
        </>
      )}
      <EventDetails preview={event ? { title: event.title, summary: event.summary } : undefined} />
    </>
  );
}
