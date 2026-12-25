import ICAL from "ical.js";
import type { ProviderEvent } from "./provider";

/**
 * Read-only calendars published as an ICS link (for example a work Outlook
 * calendar). Only the times are kept: titles and details never leave the feed.
 */

const MAX_BYTES = 5_000_000;
/** Safety stop for long-running repeating series. */
const MAX_OCCURRENCES = 20_000;

export function normalizeFeedUrl(raw: string): string {
  const url = raw.trim().replace(/^webcals?:\/\//i, "https://");
  if (!url.startsWith("https://")) throw new Error("The calendar link must start with https:// or webcal://");
  return url;
}

/** Errors deliberately leave out the link: anyone holding it can read the calendar. */
export async function fetchFeed(url: string): Promise<string> {
  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(15_000), cache: "no-store" });
  } catch {
    throw new Error("Could not reach the calendar link");
  }
  if (!res.ok) throw new Error(`The calendar link answered ${res.status}`);
  const text = await res.text();
  if (text.length > MAX_BYTES) throw new Error("The calendar feed is too large");
  if (!text.includes("BEGIN:VCALENDAR")) throw new Error("That link is not a calendar feed (use the ICS link, not the HTML one)");
  return text;
}

export function parseFeed(text: string, from: Date, to: Date): ProviderEvent[] {
  const root = new ICAL.Component(ICAL.parse(text));
  // Outlook names zones like "Eastern Standard Time" and defines them in the feed itself.
  for (const tz of root.getAllSubcomponents("vtimezone")) ICAL.TimezoneService.register(tz);

  const series = new Map<string, ICAL.Component[]>();
  for (const v of root.getAllSubcomponents("vevent")) {
    const uid = String(v.getFirstPropertyValue("uid") ?? "");
    series.set(uid, [...(series.get(uid) ?? []), v]);
  }

  const out = new Map<string, ProviderEvent>();
  const add = (id: string, component: ICAL.Component, startTime: ICAL.Time, endTime: ICAL.Time) => {
    if (component.getFirstPropertyValue("status") === "CANCELLED") return;
    const start = startTime.toJSDate();
    const end = endTime.toJSDate();
    if (!(start < to && end > from)) return;
    const free =
      component.getFirstPropertyValue("transp") === "TRANSPARENT" ||
      component.getFirstPropertyValue("x-microsoft-cdo-busystatus") === "FREE";
    out.set(id, { id, title: "Busy", start, end, allDay: startTime.isDate, transparent: free });
  };

  for (const [uid, parts] of series) {
    const master = parts.find((p) => !p.hasProperty("recurrence-id"));
    const exceptions = parts.filter((p) => p.hasProperty("recurrence-id"));
    const keyOf = (t: ICAL.Time) => `${uid}|${t.toJSDate().toISOString()}`;

    if (master) {
      const event = new ICAL.Event(master, { strictExceptions: true, exceptions: [] });
      if (!event.isRecurring()) {
        add(uid || keyOf(event.startDate), master, event.startDate, event.endDate);
      } else {
        const moved = new Set(exceptions.map((x) => keyOf(new ICAL.Event(x).recurrenceId)));
        const iterator = event.iterator();
        const length = event.duration;
        for (let i = 0; i < MAX_OCCURRENCES; i++) {
          const next = iterator.next();
          if (!next || next.toJSDate() >= to) break;
          if (moved.has(keyOf(next))) continue;
          const end = next.clone();
          end.addDuration(length);
          add(keyOf(next), master, next, end);
        }
      }
    }
    // Moved or edited occurrences are placed by their own times, even when moved far from the original.
    for (const x of exceptions) {
      const e = new ICAL.Event(x);
      add(keyOf(e.recurrenceId), x, e.startDate, e.endDate);
    }
  }
  return [...out.values()];
}
