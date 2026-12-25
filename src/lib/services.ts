import { randomBytes, randomUUID } from "node:crypto";
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, lt, or } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/db/client";
import { calendarIds, getProvider } from "./calendar";
import { fetchFeed, normalizeFeedUrl, parseFeed } from "./calendar/ics";
import { syncAll } from "./calendar/sync";
import { hashToken } from "./mcp/token";
import { isValidRule } from "./recurrence";
import { pushBlocks, reschedule } from "./reschedule";
import { getSettings } from "./settings";

/**
 * Core operations, shared by the UI (through server actions) and the AI
 * assistant (through tools). No auth checks here: callers do that.
 */

const isoDate = z
  .string()
  .refine((s) => !Number.isNaN(Date.parse(s)), "Invalid date")
  .transform((s) => new Date(s));

export const taskInput = z.object({
  title: z.string().trim().min(1).max(200),
  notes: z.string().max(5000).nullish(),
  durationMinutes: z.number().int().min(5).max(60 * 40).default(30),
  priority: z.number().int().min(1).max(4).default(3),
  deadline: isoDate.nullish(),
  deadlineHard: z.boolean().default(false),
  earliestStart: isoDate.nullish(),
  projectId: z.string().uuid().nullish(),
  blockedByTaskId: z.string().uuid().nullish(),
  splittable: z.boolean().default(true),
  recurrenceRule: z.string().max(300).refine(isValidRule, "Invalid recurrence rule").nullish(),
});
export type TaskInput = z.input<typeof taskInput>;

export async function createTask(raw: TaskInput) {
  const input = taskInput.parse(raw);
  const db = await getDb();
  const { recurrenceRule, ...rest } = input;
  const [task] = await db
    .insert(schema.tasks)
    .values(recurrenceRule ? { ...rest, recurrenceRule, isTemplate: true, deadline: null, earliestStart: null } : rest)
    .returning();
  await reschedule();
  return task;
}

export async function updateTask(id: string, raw: Partial<TaskInput>) {
  const input = taskInput.partial().parse(raw);
  if (input.blockedByTaskId === id) throw new Error("A task cannot be blocked by itself");
  const db = await getDb();
  const [task] = await db.update(schema.tasks).set(input).where(eq(schema.tasks.id, id)).returning();
  if (!task) throw new Error("Task not found");
  if (task.isTemplate) {
    // Refresh upcoming instances so they pick up the new details.
    await removeTasks(
      await db
        .select({ id: schema.tasks.id })
        .from(schema.tasks)
        .where(and(eq(schema.tasks.templateId, id), eq(schema.tasks.status, "todo")))
        .then((rows) => rows.map((r) => r.id)),
    );
  }
  await reschedule();
  return task;
}

export async function setTaskDone(id: string, done: boolean) {
  const db = await getDb();
  const now = new Date();
  const [task] = await db
    .update(schema.tasks)
    .set({ status: done ? "done" : "todo", completedAt: done ? now : null })
    .where(and(eq(schema.tasks.id, id), eq(schema.tasks.isTemplate, false)))
    .returning();
  if (!task) throw new Error("Task not found");
  if (done) {
    // Free up time that was reserved for the rest of this task.
    const future = await db
      .delete(schema.taskBlocks)
      .where(and(eq(schema.taskBlocks.taskId, id), gt(schema.taskBlocks.start, now)))
      .returning();
    await pushBlocks(future.map((b) => b.externalEventId).filter((x): x is string => !!x));
  }
  await reschedule();
  return task;
}

async function removeTasks(ids: string[]) {
  if (!ids.length) return;
  const db = await getDb();
  const blocks = await db.delete(schema.taskBlocks).where(inArray(schema.taskBlocks.taskId, ids)).returning();
  await db.update(schema.tasks).set({ blockedByTaskId: null }).where(inArray(schema.tasks.blockedByTaskId, ids));
  await db.delete(schema.tasks).where(inArray(schema.tasks.id, ids));
  await pushBlocks(blocks.map((b) => b.externalEventId).filter((x): x is string => !!x));
}

export async function deleteTask(id: string) {
  const db = await getDb();
  const instances = await db
    .select({ id: schema.tasks.id })
    .from(schema.tasks)
    .where(and(eq(schema.tasks.templateId, id), eq(schema.tasks.status, "todo")));
  await removeTasks([id, ...instances.map((i) => i.id)]);
  await reschedule();
}

export const projectInput = z.object({
  name: z.string().trim().min(1).max(120),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#6366f1"),
  deadline: isoDate.nullish(),
  status: z.enum(["active", "archived"]).default("active"),
  // No default: a partial update must not switch this off.
  isWork: z.boolean().optional(),
});
export type ProjectInput = z.input<typeof projectInput>;

export async function createProject(raw: ProjectInput) {
  const db = await getDb();
  const [p] = await db.insert(schema.projects).values(projectInput.parse(raw)).returning();
  return p;
}

export async function updateProject(id: string, raw: Partial<ProjectInput>) {
  const db = await getDb();
  const [p] = await db
    .update(schema.projects)
    .set(projectInput.partial().parse(raw))
    .where(eq(schema.projects.id, id))
    .returning();
  if (!p) throw new Error("Project not found");
  // Moving a project between work and personal moves its tasks to other hours.
  if (raw.isWork !== undefined) await reschedule();
  return p;
}

export async function deleteProject(id: string) {
  const db = await getDb();
  await db.delete(schema.projects).where(eq(schema.projects.id, id));
  await reschedule();
}

/** The user dragged or resized a block: keep it exactly there from now on. */
export async function moveBlock(id: string, start: Date, end: Date) {
  if (!(end > start)) throw new Error("Block must end after it starts");
  const db = await getDb();
  const [block] = await db
    .update(schema.taskBlocks)
    .set({ start, end, pinned: true })
    .where(eq(schema.taskBlocks.id, id))
    .returning();
  if (!block) throw new Error("Block not found");
  if (block.externalEventId) {
    const [task] = await db.select().from(schema.tasks).where(eq(schema.tasks.id, block.taskId));
    const p = await getProvider();
    if (p.kind !== "local") {
      const { ascensionId } = await calendarIds(p);
      await p
        .updateEvent(ascensionId, block.externalEventId, { title: task.title, start, end, blockId: block.id })
        .catch((e) => console.error("update block event failed", e));
    }
  }
  await reschedule();
  return block;
}

/** Hand a pinned block back to the engine. */
export async function unpinBlock(id: string) {
  const db = await getDb();
  await db.update(schema.taskBlocks).set({ pinned: false }).where(eq(schema.taskBlocks.id, id));
  await reschedule();
}

const weeklyHours = z
  .array(
    z
      .object({ day: z.number().int().min(0).max(6), start: z.number().int().min(0).max(1440), end: z.number().int().min(0).max(1440) })
      .refine((w) => w.end > w.start, "End must be after start"),
  )
  .max(21);

export const settingsInput = z.object({
  timezone: z.string().refine((tz) => {
    try {
      new Intl.DateTimeFormat("en", { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  }, "Unknown timezone"),
  workingHours: weeklyHours,
  personalHours: weeklyHours,
  familyHours: weeklyHours,
  minBlockMinutes: z.number().int().min(15).max(240),
  maxBlockMinutes: z.number().int().min(15).max(600),
  bufferMinutes: z.number().int().min(0).max(120),
  horizonDays: z.number().int().min(1).max(60),
  workEmail: z.email().nullable(),
});

export async function updateSettings(raw: Partial<z.input<typeof settingsInput>>) {
  const input = settingsInput.partial().parse(raw);
  await getSettings();
  const db = await getDb();
  await db.update(schema.settings).set(input).where(eq(schema.settings.id, 1));
  await reschedule();
  return getSettings();
}

export async function setCalendarBusy(id: string, countsAsBusy: boolean) {
  const db = await getDb();
  await db.update(schema.calendars).set({ countsAsBusy }).where(eq(schema.calendars.id, id));
  await reschedule();
}

export const eventInput = z
  .object({
    title: z.string().trim().min(1).max(200),
    start: isoDate,
    end: isoDate,
    /** Defaults to the primary calendar. */
    calendarId: z.string().optional(),
    /** Also send it to the work address, so it shows on the work calendar. */
    inviteWork: z.boolean().optional(),
  })
  .refine((e) => e.end > e.start, "Event must end after it starts");

/** Calendars new events can go on (not the task-block calendar, not subscribed feeds). */
export async function eventCalendars() {
  const p = await getProvider();
  const { primaryId } = await calendarIds(p);
  const db = await getDb();
  const rows = await db.select().from(schema.calendars).orderBy(asc(schema.calendars.name));
  return rows
    .filter((c) => c.writable && !c.isAscension && !c.feedUrl && c.id.startsWith("local-") === (p.kind === "local"))
    .map((c) => ({ id: c.id, name: c.name, isPrimary: c.id === primaryId }));
}

/** Create a meeting or appointment, on the primary calendar unless another is named. */
export async function createEvent(raw: z.input<typeof eventInput>) {
  const { calendarId, inviteWork, ...input } = eventInput.parse(raw);
  const p = await getProvider();
  const targets = await eventCalendars();
  const target = calendarId ? targets.find((c) => c.id === calendarId) : targets.find((c) => c.isPrimary);
  if (!target) throw new Error("You cannot add events to that calendar");
  let attendees: { email: string }[] | undefined;
  if (inviteWork) {
    const { workEmail } = await getSettings();
    if (!workEmail) throw new Error("Add your work email in Settings first");
    if (p.kind === "local") throw new Error("Connect Google Calendar to send invitations");
    attendees = [{ email: workEmail }];
  }
  const { id } = await p.createEvent(target.id, { ...input, ...(attendees ? { attendees } : {}) });
  const db = await getDb();
  await db
    .insert(schema.events)
    .values({ calendarId: target.id, externalId: id, ...input, invited: !!attendees })
    .onConflictDoUpdate({ target: [schema.events.calendarId, schema.events.externalId], set: { invited: !!attendees } });
  await reschedule();
  return { id, ...input, calendar: target.name, invitedWork: !!attendees };
}

export async function deleteEvent(id: string) {
  const db = await getDb();
  const [row] = await db
    .select({ event: schema.events, feedUrl: schema.calendars.feedUrl })
    .from(schema.events)
    .innerJoin(schema.calendars, eq(schema.events.calendarId, schema.calendars.id))
    .where(eq(schema.events.id, id));
  if (!row) throw new Error("Event not found");
  if (row.feedUrl) throw new Error("That event is on a read-only calendar. Change it where it was created.");
  await db.delete(schema.events).where(eq(schema.events.id, id));
  const p = await getProvider();
  if (p.kind !== "local") await p.deleteEvent(row.event.calendarId, row.event.externalId);
  await reschedule();
}

// ---------- connecting Claude (MCP) ----------

/**
 * Make a new connection token, replacing any earlier one. Only its hash is
 * stored, so the token can be shown once. Not offered as an assistant or MCP
 * tool: only the signed-in owner may grant access.
 */
export async function createMcpToken() {
  const token = `asc_${randomBytes(32).toString("base64url")}`;
  await setMcpTokenHash(hashToken(token));
  return { token };
}

export async function revokeMcpToken() {
  await setMcpTokenHash(null);
}

async function setMcpTokenHash(mcpTokenHash: string | null) {
  await getSettings();
  const db = await getDb();
  await db.update(schema.settings).set({ mcpTokenHash }).where(eq(schema.settings.id, 1));
}

// ---------- subscribed calendars ----------

export const feedInput = z.object({ name: z.string().trim().min(1).max(80), url: z.string().trim().max(2000) });

/** Subscribe to a published ICS link. Its events block time; nothing is ever written to it. */
export async function addFeed(raw: z.input<typeof feedInput>) {
  const input = feedInput.parse(raw);
  const url = normalizeFeedUrl(input.url);
  parseFeed(await fetchFeed(url), new Date(), new Date(Date.now() + 1)); // fail now if the link is wrong
  const db = await getDb();
  const id = `feed-${randomUUID()}`;
  await db.insert(schema.calendars).values({ id, name: input.name, color: "#f59e0b", feedUrl: url, writable: false });
  await syncAll();
  return { id, name: input.name };
}

export async function removeFeed(id: string) {
  const db = await getDb();
  await db.delete(schema.calendars).where(and(eq(schema.calendars.id, id), isNotNull(schema.calendars.feedUrl)));
  await reschedule();
}

// ---------- reads ----------

export async function listTasks(filter: { status?: "todo" | "done"; projectId?: string } = {}) {
  const db = await getDb();
  const conds = [eq(schema.tasks.isTemplate, false)];
  if (filter.status) conds.push(eq(schema.tasks.status, filter.status));
  if (filter.projectId) conds.push(eq(schema.tasks.projectId, filter.projectId));
  return db.select().from(schema.tasks).where(and(...conds)).orderBy(asc(schema.tasks.createdAt));
}

export async function listTemplates() {
  const db = await getDb();
  return db.select().from(schema.tasks).where(eq(schema.tasks.isTemplate, true)).orderBy(asc(schema.tasks.createdAt));
}

export async function listProjects() {
  const db = await getDb();
  return db.select().from(schema.projects).orderBy(asc(schema.projects.createdAt));
}

export async function listBlocks(from: Date, to: Date) {
  const db = await getDb();
  return db
    .select()
    .from(schema.taskBlocks)
    .where(and(lt(schema.taskBlocks.start, to), gt(schema.taskBlocks.end, from)))
    .orderBy(asc(schema.taskBlocks.start));
}

export async function listEvents(from: Date, to: Date) {
  const db = await getDb();
  return db
    .select({ event: schema.events, color: schema.calendars.color, feedUrl: schema.calendars.feedUrl })
    .from(schema.events)
    .innerJoin(schema.calendars, eq(schema.events.calendarId, schema.calendars.id))
    .where(and(eq(schema.calendars.isAscension, false), lt(schema.events.start, to), gt(schema.events.end, from)))
    .orderBy(asc(schema.events.start))
    .then((rows) => rows.map((r) => ({ ...r.event, color: r.color, readOnly: !!r.feedUrl })));
}

/** Everything the task panels need: open tasks plus recently finished ones. */
export async function listTasksForUi() {
  const db = await getDb();
  const weekAgo = new Date(Date.now() - 7 * 24 * 3600 * 1000);
  return db
    .select()
    .from(schema.tasks)
    .where(
      and(
        eq(schema.tasks.isTemplate, false),
        or(eq(schema.tasks.status, "todo"), gte(schema.tasks.completedAt, weekAgo)),
      ),
    )
    .orderBy(desc(schema.tasks.status), asc(schema.tasks.createdAt));
}

/** Per-project totals across all time (the task list only carries recent history). */
export async function projectStats() {
  const db = await getDb();
  const rows = await db
    .select({ projectId: schema.tasks.projectId, status: schema.tasks.status, minutes: schema.tasks.durationMinutes })
    .from(schema.tasks)
    .where(eq(schema.tasks.isTemplate, false));
  const out = new Map<string, { total: number; done: number; minutesLeft: number }>();
  for (const r of rows) {
    if (!r.projectId) continue;
    const s = out.get(r.projectId) ?? { total: 0, done: 0, minutesLeft: 0 };
    s.total++;
    if (r.status === "done") s.done++;
    else s.minutesLeft += r.minutes;
    out.set(r.projectId, s);
  }
  return out;
}

// ---------- booking links ----------

export const bookingLinkInput = z.object({
  slug: z.string().trim().toLowerCase().regex(/^[a-z0-9-]{2,40}$/, "Use 2-40 lowercase letters, digits or dashes"),
  title: z.string().trim().min(1).max(120),
  durationMinutes: z.number().int().min(10).max(480),
  bufferMinutes: z.number().int().min(0).max(120).default(10),
  daysAhead: z.number().int().min(1).max(60).default(14),
  minNoticeHours: z.number().int().min(0).max(336).default(4),
  dailyLimit: z.number().int().min(1).max(20).nullish(),
  active: z.boolean().default(true),
});

export async function listBookingLinks() {
  const db = await getDb();
  return db.select().from(schema.bookingLinks).orderBy(asc(schema.bookingLinks.title));
}

export async function saveBookingLink(id: string | null, raw: z.input<typeof bookingLinkInput>) {
  const input = bookingLinkInput.parse(raw);
  const db = await getDb();
  const [clash] = await db.select().from(schema.bookingLinks).where(eq(schema.bookingLinks.slug, input.slug));
  if (clash && clash.id !== id) throw new Error("That link address is already used");
  const [row] = id
    ? await db.update(schema.bookingLinks).set(input).where(eq(schema.bookingLinks.id, id)).returning()
    : await db.insert(schema.bookingLinks).values(input).returning();
  return row;
}

export async function deleteBookingLink(id: string) {
  const db = await getDb();
  await db.delete(schema.bookingLinks).where(eq(schema.bookingLinks.id, id));
}

export async function upcomingBookings() {
  const db = await getDb();
  return db
    .select({ booking: schema.bookings, linkTitle: schema.bookingLinks.title })
    .from(schema.bookings)
    .innerJoin(schema.bookingLinks, eq(schema.bookings.linkId, schema.bookingLinks.id))
    .where(gt(schema.bookings.end, new Date()))
    .orderBy(asc(schema.bookings.start));
}
