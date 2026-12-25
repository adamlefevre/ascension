import { connection } from "next/server";
import { Suspense } from "react";
import { BookingLinks } from "@/components/booking-links";
import { Loading } from "@/components/loading";
import { CalendarList, Card, ClaudeConnection, GoogleConnection, PartnerConnection, SchedulingSettings, WorkCalendar } from "@/components/settings-screen";
import { getDb, schema } from "@/db/client";
import { googleConfigured } from "@/auth";
import { requireOwner } from "@/lib/auth-guard";
import { webhookUrl } from "@/lib/calendar/sync";
import { partnerStatus } from "@/lib/partner/oauth";
import { listBookingLinks, upcomingBookings } from "@/lib/services";
import { getSettings } from "@/lib/settings";

export default function SettingsPage() {
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-3xl space-y-6 px-4 py-6">
        <h1 className="text-xl font-semibold">Settings</h1>
        <Suspense fallback={<Loading />}>
          <SettingsBody />
        </Suspense>
      </div>
    </div>
  );
}

async function SettingsBody() {
  await connection();
  await requireOwner();
  const db = await getDb();
  const [settings, calendars, accounts, links, booked, partner] = await Promise.all([
    getSettings(),
    db.select().from(schema.calendars),
    db.select({ email: schema.googleAccount.email, refreshToken: schema.googleAccount.refreshToken }).from(schema.googleAccount),
    listBookingLinks(),
    upcomingBookings(),
    partnerStatus(),
  ]);
  const dateTime = new Intl.DateTimeFormat("en-US", { timeZone: settings.timezone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const email = accounts[0]?.refreshToken ? accounts[0].email : null;
  const timezones = Intl.supportedValuesOf("timeZone");
  return (
    <>
      <SchedulingSettings settings={{ ...settings, mcpTokenHash: null }} timezones={timezones} />
      <Card title="Google Calendar" description="Your events are read as busy time; task blocks are written to a separate calendar named Ascension.">
        <GoogleConnection email={email} configured={googleConfigured()} pushEnabled={!!webhookUrl()} />
      </Card>
      <Card title="Work calendar" description="Read your work meetings from a published link, and send work blocks to your work address as invitations.">
        <WorkCalendar workEmail={settings.workEmail} feeds={calendars.filter((c) => c.feedUrl).map((c) => ({ id: c.id, name: c.name }))} />
      </Card>
      <Card title="Claude Code" description="Ask Claude to add tasks and events, and to tell you what is planned.">
        <ClaudeConnection connected={!!settings.mcpTokenHash} />
      </Card>
      <Card title="Emily's ChatGPT" description="Emily can see and add Family calendar events, and find times you are both free. Your other events stay private.">
        <PartnerConnection
          connectedOn={partner.connectedAt && dateTime.format(partner.connectedAt)}
          codeUntil={partner.codeExpiresAt && dateTime.format(partner.codeExpiresAt)}
        />
      </Card>
      <Card title="Booking links" description="Let others book time with you without the back and forth.">
        <BookingLinks
          links={links}
          timezone={settings.timezone}
          upcoming={booked.map((b) => ({ id: b.booking.id, guestName: b.booking.guestName, guestEmail: b.booking.guestEmail, start: b.booking.start, linkTitle: b.linkTitle }))}
        />
      </Card>
      <Card title="Calendars" description="Choose which calendars count as busy time.">
        <CalendarList calendars={calendars.map((c) => ({ ...c, feedUrl: null, channelToken: null }))} />
      </Card>
    </>
  );
}
