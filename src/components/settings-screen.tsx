"use client";

import { useState, useSyncExternalStore, useTransition, type ReactNode } from "react";
import type { CalendarRow, Settings } from "@/db/schema";
import { addFeed, createMcpToken, createPartnerCode, disconnectPartner, removeFeed, revokeMcpToken, setCalendarBusy, signOut, syncNow, updateSettings } from "@/lib/actions";
import { clockToMinutes, minutesToClock } from "@/lib/format";
import { Button, ErrorNote, Field, Input, Select } from "./ui";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const ORDER = [1, 2, 3, 4, 5, 6, 0];
const noSubscribe = () => () => {};

export function Card({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-border bg-surface p-5">
      <h2 className="font-semibold">{title}</h2>
      {description && <p className="mt-0.5 text-sm text-muted">{description}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

type Row = { day: number; on: boolean; start: string; end: string };

const toRows = (hours: Settings["workingHours"]): Row[] =>
  ORDER.map((day) => {
    const w = hours.find((x) => x.day === day);
    return { day, on: !!w, start: minutesToClock(w?.start ?? 540), end: minutesToClock(w?.end ?? 1020) };
  });

const fromRows = (rows: Row[]) =>
  rows.filter((h) => h.on).map((h) => ({ day: h.day, start: clockToMinutes(h.start), end: clockToMinutes(h.end) }));

function HoursRows({ label, rows, onChange }: { label: string; rows: Row[]; onChange: (day: number, p: Partial<Row>) => void }) {
  return (
    <div className="space-y-2">
      {rows.map((h) => (
        <div key={h.day} className="flex flex-wrap items-center gap-3 text-sm">
          <label className="flex w-32 items-center gap-2">
            <input type="checkbox" aria-label={`${label} ${DAYS[h.day]}`} checked={h.on} onChange={(e) => onChange(h.day, { on: e.target.checked })} />
            {DAYS[h.day]}
          </label>
          {h.on ? (
            <>
              <Input type="time" className="w-32" aria-label={`${label} ${DAYS[h.day]} start`} value={h.start} onChange={(e) => onChange(h.day, { start: e.target.value })} />
              <span className="text-muted">to</span>
              <Input type="time" className="w-32" aria-label={`${label} ${DAYS[h.day]} end`} value={h.end} onChange={(e) => onChange(h.day, { end: e.target.value })} />
            </>
          ) : (
            <span className="text-muted">Off</span>
          )}
        </div>
      ))}
    </div>
  );
}

export function SchedulingSettings({ settings, timezones }: { settings: Settings; timezones: string[] }) {
  const [hours, setHours] = useState(() => ({
    workingHours: toRows(settings.workingHours),
    personalHours: toRows(settings.personalHours),
    familyHours: toRows(settings.familyHours),
  }));
  const [timezone, setTimezone] = useState(settings.timezone);
  const [minBlock, setMinBlock] = useState(String(settings.minBlockMinutes));
  const [maxBlock, setMaxBlock] = useState(String(settings.maxBlockMinutes));
  const [buffer, setBuffer] = useState(String(settings.bufferMinutes));
  const [horizon, setHorizon] = useState(String(settings.horizonDays));
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, start] = useTransition();
  // Known only in the browser; during server render and hydration we fall back to the saved timezone.
  const browserTz = useSyncExternalStore(
    noSubscribe,
    () => Intl.DateTimeFormat().resolvedOptions().timeZone,
    () => settings.timezone,
  );

  const patch = (key: keyof typeof hours, day: number, p: Partial<Row>) => {
    setSaved(false);
    setHours((h) => ({ ...h, [key]: h[key].map((x) => (x.day === day ? { ...x, ...p } : x)) }));
  };

  function save(e: React.FormEvent) {
    e.preventDefault();
    start(async () => {
      const res = await updateSettings({
        timezone,
        workingHours: fromRows(hours.workingHours),
        personalHours: fromRows(hours.personalHours),
        familyHours: fromRows(hours.familyHours),
        minBlockMinutes: Number(minBlock),
        maxBlockMinutes: Number(maxBlock),
        bufferMinutes: Number(buffer),
        horizonDays: Number(horizon),
      });
      setError(res.ok ? null : res.error);
      setSaved(res.ok);
    });
  }

  return (
    <form onSubmit={save} className="space-y-6" onChange={() => setSaved(false)}>
      <Card title="Working hours" description="Tasks in work projects are placed inside these hours.">
        <HoursRows label="Work" rows={hours.workingHours} onChange={(day, p) => patch("workingHours", day, p)} />
        <div className="mt-4 max-w-sm">
          <Field label="Timezone" hint={browserTz !== timezone ? `Your browser is set to ${browserTz}. The calendar grid uses the browser's timezone.` : undefined}>
            <Select value={timezone} onChange={(e) => setTimezone(e.target.value)}>
              {[...new Set([timezone, browserTz, ...timezones])].map((tz) => (
                <option key={tz} value={tz}>{tz}</option>
              ))}
            </Select>
          </Field>
        </div>
      </Card>

      <Card title="Personal hours" description="All other tasks are placed inside these hours.">
        <HoursRows label="Personal" rows={hours.personalHours} onChange={(day, p) => patch("personalHours", day, p)} />
      </Card>

      <Card title="Family time" description="Kept free: no task blocks and no bookings.">
        <HoursRows label="Family" rows={hours.familyHours} onChange={(day, p) => patch("familyHours", day, p)} />
      </Card>

      <Card title="Planning" description="How work is broken up and how far ahead to plan.">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Shortest block (min)">
            <Input type="number" min={15} max={240} step={15} value={minBlock} onChange={(e) => setMinBlock(e.target.value)} />
          </Field>
          <Field label="Longest block (min)">
            <Input type="number" min={15} max={600} step={15} value={maxBlock} onChange={(e) => setMaxBlock(e.target.value)} />
          </Field>
          <Field label="Break between blocks (min)">
            <Input type="number" min={0} max={120} step={5} value={buffer} onChange={(e) => setBuffer(e.target.value)} />
          </Field>
          <Field label="Plan ahead (days)">
            <Input type="number" min={1} max={60} value={horizon} onChange={(e) => setHorizon(e.target.value)} />
          </Field>
        </div>
      </Card>

      <ErrorNote message={error} />
      <div className="flex items-center gap-3">
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? "Saving…" : "Save and re-plan"}
        </Button>
        {saved && <span className="text-sm text-ok" role="status">Saved</span>}
      </div>
    </form>
  );
}

export function CalendarList({ calendars }: { calendars: CalendarRow[] }) {
  const [pending, start] = useTransition();
  return (
    <ul className="space-y-2 text-sm">
      {calendars.map((c) => (
        <li key={c.id} className="flex items-center gap-3">
          <span className="size-2.5 rounded-full" style={{ background: c.color ?? "var(--muted)" }} />
          <span className="min-w-0 flex-1 truncate">{c.name}</span>
          {c.isAscension ? (
            <span className="text-xs text-muted">Task blocks are written here</span>
          ) : (
            <label className="flex items-center gap-2 text-xs text-muted">
              <input
                type="checkbox"
                checked={c.countsAsBusy}
                disabled={pending}
                onChange={(e) => start(async () => void (await setCalendarBusy(c.id, e.target.checked)))}
              />
              Events block my time
            </label>
          )}
        </li>
      ))}
    </ul>
  );
}

export function GoogleConnection({ email, configured, pushEnabled }: { email: string | null; configured: boolean; pushEnabled: boolean }) {
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!configured) {
    return (
      <p className="text-sm text-muted">
        Not set up. Add AUTH_GOOGLE_ID, AUTH_GOOGLE_SECRET, AUTH_SECRET and ALLOWED_EMAIL (see the README), then sign in.
        Until then the app keeps its own calendar.
      </p>
    );
  }
  if (!email) {
    return (
      <p className="text-sm text-muted">
        Not connected. <a className="font-medium text-accent underline" href="/signin">Sign in with Google</a> to sync your calendar.
      </p>
    );
  }
  return (
    <div className="space-y-3 text-sm">
      <p>
        Connected as <span className="font-medium">{email}</span>.{" "}
        <span className="text-muted">
          {pushEnabled ? "Changes in Google arrive within moments." : "Changes in Google are picked up once a day, or when you press Sync now."}
        </span>
      </p>
      <ErrorNote message={error} />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          disabled={pending}
          onClick={() =>
            start(async () => {
              const res = await syncNow();
              setError(res.ok ? null : res.error);
              setMessage(res.ok ? (res.data.skipped ?? `Synced ${res.data.events} events from ${res.data.calendars} calendars`) : null);
            })
          }
        >
          {pending ? "Syncing…" : "Sync now"}
        </Button>
        <form action={signOut}>
          <Button type="submit" variant="ghost">Sign out</Button>
        </form>
        {message && <span className="text-muted" role="status">{message}</span>}
      </div>
    </div>
  );
}

export function WorkCalendar({ workEmail, feeds }: { workEmail: string | null; feeds: { id: string; name: string }[] }) {
  const [email, setEmail] = useState(workEmail ?? "");
  const [name, setName] = useState("Work");
  const [url, setUrl] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const run = (fn: () => Promise<{ ok: boolean; error?: string }>, done: string, after?: () => void) =>
    start(async () => {
      setMessage(null);
      const res = await fn();
      setError(res.ok ? null : (res.error ?? "Something went wrong"));
      if (res.ok) {
        setMessage(done);
        after?.();
      }
    });

  return (
    <div className="space-y-4 text-sm">
      {feeds.length > 0 && (
        <ul className="space-y-2">
          {feeds.map((f) => (
            <li key={f.id} className="flex items-center justify-between gap-3">
              <span className="truncate">{f.name} (subscribed)</span>
              <Button size="sm" variant="danger" disabled={pending} onClick={() => run(() => removeFeed(f.id), "Removed")}>
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          run(() => addFeed({ name, url }), "Calendar added", () => setUrl(""));
        }}
      >
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} required />
        </Field>
        <div className="min-w-48 flex-1">
          <Field label="Published calendar (ICS) link">
            <Input type="password" autoComplete="off" value={url} onChange={(e) => setUrl(e.target.value)} required />
          </Field>
        </div>
        <Button type="submit" disabled={pending}>Subscribe</Button>
      </form>
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          run(() => updateSettings({ workEmail: email.trim() || null }), "Saved");
        }}
      >
        <div className="min-w-48 flex-1">
          <Field label="Work email for invitations">
            <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
        </div>
        <Button type="submit" disabled={pending}>Save</Button>
      </form>
      <ErrorNote message={error} />
      {message && <p className="text-muted" role="status">{message}</p>}
    </div>
  );
}

export function ClaudeConnection({ connected }: { connected: boolean }) {
  const [command, setCommand] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const create = () =>
    start(async () => {
      const res = await createMcpToken();
      setError(res.ok ? null : res.error);
      setCopied(false);
      if (res.ok) {
        setCommand(
          `claude mcp add --transport http --scope user ascension ${window.location.origin}/api/mcp --header "Authorization: Bearer ${res.data.token}"`,
        );
      }
    });

  const disconnect = () =>
    start(async () => {
      const res = await revokeMcpToken();
      setError(res.ok ? null : res.error);
      if (res.ok) setCommand(null);
    });

  return (
    <div className="space-y-3 text-sm">
      {command ? (
        <>
          <p>Run this once in a terminal on your computer. It holds a password, so don&apos;t share it. It is not shown again.</p>
          <code className="block break-all rounded-lg border border-border p-3 font-mono text-xs">{command}</code>
          <Button onClick={() => navigator.clipboard.writeText(command).then(() => setCopied(true), () => setError("Could not copy. Select the text instead."))}>
            {copied ? "Copied" : "Copy command"}
          </Button>
        </>
      ) : (
        <p className="text-muted">
          {connected ? "A connection command has been created. A new one stops the old one from working." : "Not connected."}
        </p>
      )}
      <ErrorNote message={error} />
      <div className="flex flex-wrap gap-2">
        <Button disabled={pending} onClick={create}>
          {connected ? "New command" : "Create connection command"}
        </Button>
        {connected && (
          <Button variant="danger" disabled={pending} onClick={disconnect}>
            Disconnect
          </Button>
        )}
      </div>
    </div>
  );
}

export function PartnerConnection({ connectedOn, codeUntil }: { connectedOn: string | null; codeUntil: string | null }) {
  const [code, setCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  // The server address is only known in the browser.
  const address = useSyncExternalStore(noSubscribe, () => `${window.location.origin}/api/family/mcp`, () => "");

  const create = () =>
    start(async () => {
      const res = await createPartnerCode();
      setError(res.ok ? null : res.error);
      if (res.ok) setCode(res.data.code);
    });

  const disconnect = () =>
    start(async () => {
      const res = await disconnectPartner();
      setError(res.ok ? null : res.error);
      if (res.ok) setCode(null);
    });

  // Once the code is used or expires, the server stops reporting it.
  const shown = codeUntil ? code : null;

  return (
    <div className="space-y-3 text-sm">
      <p className="text-muted">{connectedOn ? `Connected since ${connectedOn}.` : "Not connected."}</p>
      <p>
        Server address for ChatGPT: <code className="break-all font-mono text-xs">{address}</code>
      </p>
      {shown ? (
        <p>
          One-time code: <code className="font-mono text-base font-semibold">{shown}</code>. It works once, until {codeUntil}, and is not shown again.
        </p>
      ) : (
        codeUntil && <p className="text-muted">A code is waiting to be used until {codeUntil}.</p>
      )}
      <ErrorNote message={error} />
      <div className="flex flex-wrap gap-2">
        <Button disabled={pending} onClick={create}>
          {codeUntil ? "New code" : "Create one-time code"}
        </Button>
        {(connectedOn || codeUntil) && (
          <Button variant="danger" disabled={pending} onClick={disconnect}>
            Disconnect
          </Button>
        )}
      </div>
    </div>
  );
}
