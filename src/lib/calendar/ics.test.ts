import { describe, expect, it } from "vitest";
import { normalizeFeedUrl, parseFeed } from "./ics";

const feed = (...events: string[]) =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "BEGIN:VTIMEZONE",
    "TZID:Eastern Standard Time",
    "BEGIN:STANDARD",
    "DTSTART:16010101T020000",
    "TZOFFSETFROM:-0400",
    "TZOFFSETTO:-0500",
    "RRULE:FREQ=YEARLY;BYDAY=1SU;BYMONTH=11",
    "END:STANDARD",
    "BEGIN:DAYLIGHT",
    "DTSTART:16010101T020000",
    "TZOFFSETFROM:-0500",
    "TZOFFSETTO:-0400",
    "RRULE:FREQ=YEARLY;BYDAY=2SU;BYMONTH=3",
    "END:DAYLIGHT",
    "END:VTIMEZONE",
    ...events,
    "END:VCALENDAR",
  ].join("\r\n");

const vevent = (...lines: string[]) => ["BEGIN:VEVENT", ...lines, "END:VEVENT"].join("\r\n");
const at = (time: string) => `;TZID=Eastern Standard Time:${time}`;
const from = new Date("2026-11-01T00:00:00Z");
const to = new Date("2026-12-01T00:00:00Z");
const starts = (text: string) => parseFeed(text, from, to).map((e) => e.start.toISOString()).sort();

describe("parseFeed", () => {
  it("converts Outlook time zones and drops titles", () => {
    const [e] = parseFeed(feed(vevent("UID:a", "SUMMARY:Secret merger", `DTSTART${at("20261116T090000")}`, `DTEND${at("20261116T100000")}`)), from, to);
    expect(e.start.toISOString()).toBe("2026-11-16T14:00:00.000Z");
    expect(e.title).toBe("Busy");
    expect(e.transparent).toBe(false);
  });

  it("expands repeating meetings, honouring skipped and moved dates", () => {
    const text = feed(
      vevent("UID:s", "RRULE:FREQ=WEEKLY;COUNT=4", `DTSTART${at("20261102T090000")}`, `DTEND${at("20261102T093000")}`, `EXDATE${at("20261109T090000")}`),
      vevent("UID:s", `RECURRENCE-ID${at("20261116T090000")}`, `DTSTART${at("20261117T150000")}`, `DTEND${at("20261117T153000")}`),
    );
    expect(starts(text)).toEqual(["2026-11-02T14:00:00.000Z", "2026-11-17T20:00:00.000Z", "2026-11-23T14:00:00.000Z"]);
  });

  it("marks free time and leaves out cancelled meetings", () => {
    const events = parseFeed(
      feed(
        vevent("UID:f", "X-MICROSOFT-CDO-BUSYSTATUS:FREE", "DTSTART:20261103T140000Z", "DTEND:20261103T150000Z"),
        vevent("UID:c", "STATUS:CANCELLED", "DTSTART:20261104T140000Z", "DTEND:20261104T150000Z"),
      ),
      from,
      to,
    );
    expect(events).toHaveLength(1);
    expect(events[0].transparent).toBe(true);
  });

  it("accepts webcal links and refuses plain http", () => {
    expect(normalizeFeedUrl("webcal://example.com/a.ics")).toBe("https://example.com/a.ics");
    expect(() => normalizeFeedUrl("http://example.com/a.ics")).toThrow();
  });
});
