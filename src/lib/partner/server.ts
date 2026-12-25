import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { SCOPE } from "./oauth";
import { addFamilyEvent, FamilyError, familyEvents, freeTimes, today } from "./family";

/**
 * The MCP server ChatGPT connects to for the owner's partner. It is built from
 * its own three tools and never from the assistant's, so a tool added there
 * cannot reach this connection.
 */

async function answer(fn: () => Promise<unknown>) {
  try {
    return { content: [{ type: "text" as const, text: JSON.stringify(await fn()) }] };
  } catch (e) {
    if (!(e instanceof FamilyError)) console.error("family mcp", e);
    return { content: [{ type: "text" as const, text: e instanceof FamilyError ? e.message : "Ascension could not do that just now." }], isError: true };
  }
}

const date = z.string().describe("YYYY-MM-DD, in the home timezone");
const dateTime = z.string().describe("YYYY-MM-DDTHH:MM in the home timezone, or ISO 8601 with an offset");
// ChatGPT reads this to know the tool needs the OAuth connection.
const _meta = { securitySchemes: [{ type: "oauth2", scopes: [SCOPE] }] };
const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

async function buildServer() {
  const server = new McpServer(
    { name: "ascension-family", version: "1.0.0" },
    {
      instructions: `This is a household's shared Family calendar, used by the partner of the person who runs Ascension. You can list Family events, add one, and find times free for both of them. You cannot change or delete anything, and you cannot see anyone's private calendar.

Today is ${await today()}. find_free_times knows the other person's busy times and the Family calendar, not the user's own private commitments: ask about those, or check their calendar if you have it, before settling on a time.`,
    },
  );
  server.registerTool(
    "list_family_events",
    { title: "List family events", description: "Events on the shared Family calendar between two dates, inclusive.", inputSchema: z.object({ from: date, to: date }), annotations: readOnly, _meta },
    (input) => answer(() => familyEvents(input)),
  );
  server.registerTool(
    "find_free_times",
    {
      title: "Find free times for both",
      description:
        "Times when the other person is not busy and nothing is on the Family calendar. Their working hours are left out unless includeWorkHours is true. It does not know the user's own private commitments.",
      inputSchema: z.object({
        from: date,
        to: date,
        durationMinutes: z.number().int().min(15).max(720).default(60),
        earliest: z.string().default("08:00").describe("Earliest time of day, HH:MM"),
        latest: z.string().default("22:00").describe("Latest time of day, HH:MM"),
        includeWorkHours: z.boolean().default(false).describe("True only if the user wants a time during the other person's working day, such as lunch"),
      }),
      annotations: readOnly,
      _meta,
    },
    (input) => answer(() => freeTimes(input)),
  );
  server.registerTool(
    "add_family_event",
    {
      title: "Add a family event",
      description: "Add one timed event to the shared Family calendar. It cannot be changed or deleted from here, so confirm the title and time with the user first.",
      inputSchema: z.object({ title: z.string().trim().min(1).max(200), start: dateTime, end: dateTime }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      _meta,
    },
    (input) => answer(() => addFamilyEvent(input)),
  );
  return server;
}

export const familyHandler = createMcpHandler(buildServer, { onerror: (e) => console.error("family mcp", e) });
