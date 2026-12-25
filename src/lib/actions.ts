"use server";

import { refresh } from "next/cache";
import { signOut as authSignOut } from "@/auth";
import { getDb, schema } from "@/db/client";
import { noteForAssistant } from "./ai/chat";
import { resolvePendingAction } from "./ai/tools";
import { requireOwner } from "./auth-guard";
import { syncAll } from "./calendar/sync";
import * as partner from "./partner/oauth";
import { reschedule } from "./reschedule";
import * as svc from "./services";

export type ActionResult<T = unknown> = { ok: true; data: T } | { ok: false; error: string };

/** Auth check, run, refresh the page data, and turn thrown errors into a message the UI can show. */
async function act<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  await requireOwner();
  try {
    const data = await fn();
    refresh();
    return { ok: true, data };
  } catch (e) {
    const issues = (e as { issues?: { message: string; path: (string | number)[] }[] }).issues;
    if (issues?.length) return { ok: false, error: issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") };
    console.error(e);
    return { ok: false, error: e instanceof Error ? e.message : "Something went wrong" };
  }
}

export const createTask = async (input: svc.TaskInput) => act(() => svc.createTask(input));
export const updateTask = async (id: string, input: Partial<svc.TaskInput>) => act(() => svc.updateTask(id, input));
export const setTaskDone = async (id: string, done: boolean) => act(() => svc.setTaskDone(id, done));
export const deleteTask = async (id: string) => act(() => svc.deleteTask(id));
export const createProject = async (input: svc.ProjectInput) => act(() => svc.createProject(input));
export const updateProject = async (id: string, input: Partial<svc.ProjectInput>) => act(() => svc.updateProject(id, input));
export const deleteProject = async (id: string) => act(() => svc.deleteProject(id));
export const moveBlock = async (id: string, start: string, end: string) =>
  act(() => svc.moveBlock(id, new Date(start), new Date(end)));
export const unpinBlock = async (id: string) => act(() => svc.unpinBlock(id));
export const updateSettings = async (input: Parameters<typeof svc.updateSettings>[0]) => act(() => svc.updateSettings(input));
export const setCalendarBusy = async (id: string, busy: boolean) => act(() => svc.setCalendarBusy(id, busy));
export const createEvent = async (input: Parameters<typeof svc.createEvent>[0]) => act(() => svc.createEvent(input));
export const addFeed = async (input: Parameters<typeof svc.addFeed>[0]) => act(() => svc.addFeed(input));
export const removeFeed = async (id: string) => act(() => svc.removeFeed(id));
export const deleteEvent = async (id: string) => act(() => svc.deleteEvent(id));
export const saveBookingLink = async (id: string | null, input: Parameters<typeof svc.saveBookingLink>[1]) =>
  act(() => svc.saveBookingLink(id, input));
export const deleteBookingLink = async (id: string) => act(() => svc.deleteBookingLink(id));
export const replan = async () => act(async () => void (await reschedule()));
export const createMcpToken = async () => act(() => svc.createMcpToken());
export const revokeMcpToken = async () => act(() => svc.revokeMcpToken());
// Only the signed-in owner may let someone else in, so these are not assistant or MCP tools.
export const createPartnerCode = async () => act(() => partner.createInvite());
export const disconnectPartner = async () => act(() => partner.disconnectPartner());
export const syncNow = async () => act(() => syncAll());

/** The owner answered a Confirm / Cancel prompt raised by the assistant. */
export const resolvePending = async (id: string, confirm: boolean) =>
  act(async () => {
    const message = await resolvePendingAction(id, confirm);
    await noteForAssistant(`The owner pressed ${confirm ? "Confirm" : "Cancel"}. ${message}`);
    return message;
  });

export const clearChat = async () =>
  act(async () => {
    const db = await getDb();
    await db.delete(schema.chatMessages);
    await db.delete(schema.pendingActions);
  });

export async function signOut() {
  await authSignOut({ redirectTo: "/signin" });
}
