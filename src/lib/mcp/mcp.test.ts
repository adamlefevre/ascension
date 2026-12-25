import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { beforeEach, describe, expect, it } from "vitest";
import { DELETE, GET, POST } from "@/app/api/mcp/route";
import { resetDbForTests } from "@/db/client";
import { setProviderForTests } from "../calendar";
import { FakeGoogle } from "../calendar/fake-google";
import * as svc from "../services";

const URL_ = "http://localhost/api/mcp";
const routes = { GET, POST, DELETE };

async function connect(token: string) {
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(URL_), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
      fetch: (url, init) => routes[(init?.method ?? "GET") as keyof typeof routes](new Request(url, init)),
    }),
  );
  return client;
}

const post = (authorization?: string) =>
  POST(new Request(URL_, { method: "POST", headers: authorization ? { authorization } : {}, body: "{}" }));

beforeEach(() => {
  resetDbForTests();
  process.env.DEFAULT_TIMEZONE = "America/Denver";
  setProviderForTests(new FakeGoogle());
});

describe("mcp access", () => {
  it("lets nobody in until a token is created", async () => {
    expect((await post()).status).toBe(401);
    expect((await post("Bearer anything")).status).toBe(401);
  });

  it("refuses wrong, replaced and revoked tokens", async () => {
    const { token: old } = await svc.createMcpToken();
    const { token } = await svc.createMcpToken();
    expect((await post("Bearer wrong")).status).toBe(401);
    expect((await post(`Bearer ${old}`)).status).toBe(401);
    expect((await post(`Bearer ${token}`)).status).not.toBe(401);
    await svc.revokeMcpToken();
    expect((await post(`Bearer ${token}`)).status).toBe(401);
  });
});

describe("mcp tools", () => {
  it("offers planning tools but no way to delete", async () => {
    const client = await connect((await svc.createMcpToken()).token);
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["get_context", "get_schedule", "create_task", "create_event", "complete_task"]));
    expect(names.filter((n) => n.startsWith("delete"))).toEqual([]);
    expect(client.getInstructions()).toContain("get_context");
  });

  it("reports work projects and creates a scheduled task", async () => {
    await svc.createProject({ name: "Premistar", isWork: true });
    const client = await connect((await svc.createMcpToken()).token);
    const text = async (name: string, args: Record<string, unknown> = {}) => {
      const r = await client.callTool({ name, arguments: args });
      return (r.content as { text: string }[])[0].text;
    };
    expect(await text("get_context")).toContain("Work projects: Premistar");
    const made = JSON.parse(await text("create_task", { title: "Deck", durationMinutes: 60, projectName: "Premistar" }));
    expect(made.scheduled).toHaveLength(1);
    expect((await svc.listTasks()).map((t) => t.title)).toEqual(["Deck"]);
  });
});
