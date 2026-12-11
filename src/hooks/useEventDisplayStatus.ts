"use client";

import { useEffect, useState } from "react";

interface EventSchedule {
  status: string;
  starts_at: string | null;
  ends_at: string | null;
}

// This label describes the published schedule. Participation still uses the event's stored status.
export function useEventDisplayStatus(event: EventSchedule | null) {
  const start = event?.starts_at ? Date.parse(event.starts_at) : NaN;
  const end = event?.ends_at ? Date.parse(event.ends_at) : NaN;
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    if (!Number.isFinite(start) && !Number.isFinite(end)) return;

    let timer = window.setTimeout(sync, 0);
    function sync() {
      window.clearTimeout(timer);
      const currentTime = Date.now();
      setNow(currentTime);
      const next = Math.min(start > currentTime ? start : Infinity, end > currentTime ? end : Infinity);
      if (Number.isFinite(next)) {
        timer = window.setTimeout(sync, Math.min(next - currentTime, 2_147_483_647));
      }
    }

    document.addEventListener("visibilitychange", sync);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [start, end]);

  if (!event) return null;
  if (event.status === "ended" || (now !== null && now >= end)) return "Ended";
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) return "Schedule pending";
  if (now === null) return "Scheduled";
  if (now < start) return "Upcoming";
  return event.status === "ongoing" ? "Ongoing" : "Scheduled";
}
