import { and, eq, gt, lt, ne } from "drizzle-orm";
import { TZDate } from "@date-fns/tz";
import { getDb, schema } from "@/db/client";
import { getProvider } from "../calendar";
import { merge, subtractAll, type Interval } from "../scheduler/intervals";
import * as svc from "../services";
import { getSettings } from "../settings";
import { DAY, MIN, addDays, dayKey, localDay, localToInstant, type LocalDay } from "../time";

/**
 * Everything the partner's connection can do. It returns Family calendar events
 * and free time, and nothing else about the owner's calendars.
 */

/** An error whose message is safe to show the partner. Anything else is reported without detail. */
export class FamilyError extends Error {}

export const FAMILY_CALENDAR = "Family";
/** Busy times are read from our copy of the calendars, which reaches this far ahead (see calendar/sync). */
const MIRRORED_DAYS = 75;

async function familyCalendar() {
  const matches = (await svc.eventCalendars()).filter((c) => c.name.trim().toLowerCase() === FAMILY_CALENDAR.toLowerCase());
  if (matches.length !== 1) {
    throw new FamilyError(`Ascension needs exactly one Google calendar named "${FAMILY_CALENDAR}" that it can edit, and found ${matches.length}.`);
  }
  return matches[0];
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/;

function parseDate(s: string): LocalDay {
  const m = s.match(DATE);
  const u = m && new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (!u || u.toISOString().slice(0, 10) !== s) throw new FamilyError(`"${s}" is not a date. Use YYYY-MM-DD.`);
  return { y: u.getUTCFullYear(), m: u.getUTCMonth(), d: u.getUTCDate(), weekday: u.getUTCDay() };
}

/** A time without an offset is read as home time. */
function parseTime(s: string, tz: string): number {
  const m = s.match(DATE_TIME);
  if (m) {
    const day = parseDate(`${m[1]}-${m[2]}-${m[3]}`);
    const t = m[7] ? Date.parse(s) : localToInstant(day, +m[4] * 60 + +m[5], tz);
    if (+m[4] < 24 && +m[5] < 60 && !Number.isNaN(t)) return t;
  }
  throw new FamilyError(`"${s}" is not a date and time. Use YYYY-MM-DDTHH:MM.`);
}

const iso = (t: number, tz: string) => new TZDate(t, tz).toISOString().replace(".000", "");
const say = (t: number, tz: string) =>
  new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }).format(t);

/** The whole local days from `from` through `to`. */
function dayRange(from: string, to: string, maxDays: number) {
  const first = parseDate(from);
  const last = parseDate(to);
  const count = Math.round((Date.UTC(last.y, last.m, last.d) - Date.UTC(first.y, first.m, first.d)) / DAY) + 1;
  if (count < 1) throw new FamilyError("The end date is before the start date.");
  if (count > maxDays) throw new FamilyError(`Ask for at most ${maxDays} days at a time.`);
  return Array.from({ length: count }, (_, i) => addDays(first, i));
}

/** All-day events are stored as UTC midnights; this is the span of those days at home. */
function allDaySpan(start: Date, end: Date, tz: string): Interval {
  const midnight = (d: Date) => localToInstant({ y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate() }, 0, tz);
  return { start: midnight(start), end: midnight(end) };
}

export async function familyEvents(input: { from: string; to: string }) {
  const { timezone: tz } = await getSettings();
  const days = dayRange(input.from, input.to, 366);
  const start = localToInstant(days[0], 0, tz);
  const end = localToInstant(addDays(days[days.length - 1], 1), 0, tz);
  const calendar = await familyCalendar();
  const provider = await getProvider();
  let found: { title: string; start: Date; end: Date; allDay: boolean }[];
  if (provider.kind === "local") {
    const db = await getDb();
    found = await db.select().from(schema.events).where(and(eq(schema.events.calendarId, calendar.id), lt(schema.events.start, new Date(end)), gt(schema.events.end, new Date(start))));
  } else {
    // Read live, so any date range works and nothing is stale.
    found = await provider.listEvents(calendar.id, new Date(start), new Date(end));
  }
  return {
    timezone: tz,
    events: found
      .sort((a, b) => a.start.getTime() - b.start.getTime())
      .map((e) =>
        e.allDay
          ? // Google's all-day end date is the day after the last day.
            { title: e.title, allDay: true, firstDay: e.start.toISOString().slice(0, 10), lastDay: new Date(e.end.getTime() - DAY).toISOString().slice(0, 10) }
          : { title: e.title, start: iso(e.start.getTime(), tz), end: iso(e.end.getTime(), tz), when: say(e.start.getTime(), tz) },
      ),
  };
}

export async function addFamilyEvent(input: { title: string; start: string; end: string }) {
  const { timezone: tz } = await getSettings();
  const start = parseTime(input.start, tz);
  const end = parseTime(input.end, tz);
  if (!(end > start)) throw new FamilyError("The event must end after it starts.");
  if (end - start > 14 * DAY) throw new FamilyError("An event can be at most 14 days long.");
  const calendar = await familyCalendar();
  const made = await svc.createEvent({ title: input.title, start: new Date(start).toISOString(), end: new Date(end).toISOString(), calendarId: calendar.id });
  return { added: { title: made.title, start: iso(start, tz), end: iso(end, tz), when: say(start, tz) }, calendar: calendar.name };
}

/** When the owner cannot be booked: times only, never what for. */
async function busyTimes(familyId: string, from: Date, to: Date, tz: string): Promise<Interval[]> {
  const db = await getDb();
  const rows = await db
    .select({
      calendarId: schema.events.calendarId,
      busy: schema.calendars.countsAsBusy,
      start: schema.events.start,
      end: schema.events.end,
      allDay: schema.events.allDay,
    })
    .from(schema.events)
    .innerJoin(schema.calendars, eq(schema.events.calendarId, schema.calendars.id))
    .where(
      and(
        eq(schema.calendars.isAscension, false),
        ne(schema.events.transparent, true),
        // A day of padding, because all-day events are stored in UTC.
        lt(schema.events.start, new Date(to.getTime() + DAY)),
        gt(schema.events.end, new Date(from.getTime() - DAY)),
      ),
    );
  const bookings = await db.select({ start: schema.bookings.start, end: schema.bookings.end }).from(schema.bookings).where(and(lt(schema.bookings.start, to), gt(schema.bookings.end, from)));
  // Pinned blocks were put there on purpose. Other task blocks move out of the way.
  const pinned = await db
    .select({ start: schema.taskBlocks.start, end: schema.taskBlocks.end })
    .from(schema.taskBlocks)
    .where(and(eq(schema.taskBlocks.pinned, true), lt(schema.taskBlocks.start, to), gt(schema.taskBlocks.end, from)));
  return [
    // The Family calendar holds shared commitments, so it always counts.
    ...rows.filter((r) => r.busy || r.calendarId === familyId).map((r) => (r.allDay ? allDaySpan(r.start, r.end, tz) : { start: r.start.getTime(), end: r.end.getTime() })),
    ...[...bookings, ...pinned].map((b) => ({ start: b.start.getTime(), end: b.end.getTime() })),
  ];
}

export async function freeTimes(
  input: { from: string; to: string; durationMinutes: number; earliest: string; latest: string; includeWorkHours: boolean },
  now = Date.now(),
) {
  const { timezone: tz, workingHours } = await getSettings();
  const days = dayRange(input.from, input.to, 62);
  if (localToInstant(days[days.length - 1], 0, tz) > now + MIRRORED_DAYS * DAY) {
    throw new FamilyError(`Free times are only known ${MIRRORED_DAYS} days ahead.`);
  }
  const clock = (s: string) => {
    const m = s.match(/^(\d{1,2}):(\d{2})$/);
    if (!m || +m[1] > 24 || +m[2] > 59) throw new FamilyError(`"${s}" is not a time. Use HH:MM.`);
    return +m[1] * 60 + +m[2];
  };
  const [earliest, latest] = [clock(input.earliest), clock(input.latest)];
  const windows = days.map((d) => ({ start: Math.max(localToInstant(d, earliest, tz), Math.ceil(now / (15 * MIN)) * 15 * MIN), end: localToInstant(d, latest, tz) }));
  const open = windows.filter((w) => w.end > w.start);

  const busy = await busyTimes((await familyCalendar()).id, new Date(localToInstant(days[0], 0, tz)), new Date(localToInstant(addDays(days[days.length - 1], 1), 0, tz)), tz);
  if (!input.includeWorkHours) {
    for (const d of days) {
      for (const w of workingHours) if (w.day === d.weekday) busy.push({ start: localToInstant(d, w.start, tz), end: localToInstant(d, w.end, tz) });
    }
  }
  const free = subtractAll(open, merge(busy)).filter((f) => f.end - f.start >= input.durationMinutes * MIN);
  return {
    timezone: tz,
    searched: { from: dayKey(days[0]), to: dayKey(days[days.length - 1]), between: `${input.earliest}-${input.latest}`, workHoursIncluded: input.includeWorkHours },
    free: free.slice(0, 60).map((f) => ({ start: iso(f.start, tz), end: iso(f.end, tz), when: `${say(f.start, tz)} to ${say(f.end, tz)}` })),
    ...(free.length > 60 ? { more: "There are more. Search a shorter range." } : {}),
  };
}

export const today = async (now = Date.now()) => {
  const { timezone } = await getSettings();
  return `${dayKey(localDay(now, timezone))} (${say(now, timezone)}), timezone ${timezone}`;
};
