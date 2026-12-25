import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { contextBlock } from "../ai/prompt";
import { executeTool, tools, type ToolName } from "../ai/tools";
import * as svc from "../services";
import { getSettings } from "../settings";

/**
 * Ascension as an MCP server, so Claude can plan the owner's time from outside
 * the app. It offers the assistant's tools, minus deleting: the assistant asks
 * the owner to press Confirm before it deletes, and there is no button here.
 */

const LEFT_OUT: ToolName[] = ["delete_task", "delete_event"];

const INSTRUCTIONS = `Ascension is the owner's personal planner. They keep tasks with a duration, priority and deadline, and it places them on their calendar around meetings: tasks in a work project go in working hours, every other task goes in personal hours, and family time is left free. It re-plans after every change, so never place tasks by hand.

Call get_context before anything that involves a date or a project: it gives the current time, timezone, hours and projects. Send dates as ISO 8601 with the UTC offset in force on that date.

A task for the owner's job needs a work project, or it lands in personal time. Work to do is a task; something at a fixed time with people or a place is an event. Estimate durations when none is given and say what you assumed. Only set a deadline the owner stated or clearly implied. After a change, say when it is now scheduled, and report any problem the result mentions. Read with get_schedule or list_tasks before answering questions about the plan.

You cannot delete tasks or events, or move events. Ask the owner to do that in the Ascension app or their calendar.`;

async function ownerContext() {
  const [settings, projects] = await Promise.all([getSettings(), svc.listProjects()]);
  const active = projects.filter((p) => p.status === "active");
  const names = (work: boolean) => active.filter((p) => p.isWork === work).map((p) => p.name).join(", ") || "none";
  const block = contextBlock(settings, new Date()).replace("</context>", `Work projects: ${names(true)}\nOther projects: ${names(false)}\n</context>`);
  return { content: [{ type: "text" as const, text: block }] };
}

function buildServer() {
  const server = new McpServer({ name: "ascension", version: "1.0.0" }, { instructions: INSTRUCTIONS });
  server.registerTool(
    "get_context",
    { description: "The current time, the owner's timezone, working, personal and family hours, and project names.", inputSchema: z.object({}) },
    ownerContext,
  );
  for (const t of tools) {
    if (LEFT_OUT.includes(t.name)) continue;
    server.registerTool(t.name, { description: t.description, inputSchema: t.input as z.ZodObject }, async (input) => {
      const out = await executeTool(t.name, input);
      return { content: [{ type: "text" as const, text: out.content }], isError: out.isError };
    });
  }
  return server;
}

/** Stateless: every request gets its own server, which suits serverless hosting. */
export const mcpHandler = createMcpHandler(buildServer, { onerror: (e) => console.error("mcp", e) });
