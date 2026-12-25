import { createHash } from "node:crypto";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as asMetadata } from "@/app/.well-known/oauth-authorization-server/route";
import { GET as resourceMetadata } from "@/app/.well-known/oauth-protected-resource/api/family/mcp/route";
import { DELETE, GET, POST } from "@/app/api/family/mcp/route";
import { POST as ownerMcp } from "@/app/api/mcp/route";
import { GET as authorizePage, POST as authorize } from "@/app/oauth/authorize/route";
import { POST as register } from "@/app/oauth/register/route";
import { POST as token } from "@/app/oauth/token/route";
import { getDb, resetDbForTests, schema } from "@/db/client";
import { setProviderForTests } from "../calendar";
import { FakeGoogle } from "../calendar/fake-google";
import { syncAll } from "../calendar/sync";
import * as svc from "../services";
import * as oauth from "./oauth";

const BASE = "https://ascension.test";
const RESOURCE = `${BASE}/api/family/mcp`;
const CALLBACK = "https://chatgpt.com/connector_platform_oauth_redirect";
const CLIENT = "https://chatgpt.com/oauth/client.json";
const VERIFIER = "v".repeat(50);
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");
const routes = { GET, POST, DELETE };

// Monday 2027-01-04, 7:00 in Denver.
const NOW = new Date("2027-01-04T14:00:00Z");
let google: FakeGoogle;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  resetDbForTests();
  process.env.DEFAULT_TIMEZONE = "America/Denver";
  google = new FakeGoogle();
  google.calendars.push({ id: "family@group.calendar.google.com", name: "Family", isPrimary: false });
  setProviderForTests(google);
});
afterEach(() => vi.useRealTimers());

const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

const authParams = (over: Record<string, string> = {}) => ({
  response_type: "code",
  client_id: CLIENT,
  redirect_uri: CALLBACK,
  state: "xyz",
  resource: RESOURCE,
  code_challenge: CHALLENGE,
  code_challenge_method: "S256",
  ...over,
});

let caller = 0;
const approve = (code: string, over: Record<string, string> = {}, ip = `10.0.0.${++caller}`) =>
  authorize(new Request(`${BASE}/oauth/authorize`, { method: "POST", headers: { "x-forwarded-for": ip }, body: new URLSearchParams({ ...authParams(over), code }) }));

const tokenRequest = (body: Record<string, string>) => token(new Request(`${BASE}/oauth/token`, { method: "POST", body: new URLSearchParams(body) }));

const exchange = (code: string, over: Record<string, string> = {}) =>
  tokenRequest({ grant_type: "authorization_code", code, code_verifier: VERIFIER, client_id: CLIENT, redirect_uri: CALLBACK, resource: RESOURCE, ...over });

const refresh = (refresh_token: string, client_id = CLIENT) => tokenRequest({ grant_type: "refresh_token", refresh_token, client_id });

/** The whole flow, as ChatGPT and the partner go through it. */
async function link() {
  const { code } = await oauth.createInvite();
  const res = await approve(code);
  const back = new URL(res.headers.get("location")!);
  return (await (await exchange(back.searchParams.get("code")!)).json()) as { access_token: string; refresh_token: string };
}

const call = (accessToken?: string) =>
  POST(new Request(RESOURCE, { method: "POST", headers: accessToken ? { authorization: `Bearer ${accessToken}` } : {}, body: "{}" }));

async function connect(accessToken: string) {
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(RESOURCE), {
      requestInit: { headers: { Authorization: `Bearer ${accessToken}` } },
      fetch: (url, init) => routes[(init?.method ?? "GET") as keyof typeof routes](new Request(url, init)),
    }),
  );
  return client;
}

const run = async (client: Client, name: string, args: Record<string, unknown>) => {
  const r = await client.callTool({ name, arguments: args });
  return { text: (r.content as { text: string }[])[0].text, isError: !!r.isError };
};

describe("discovery and registration", () => {
  it("points ChatGPT from the 401 to the metadata", async () => {
    const res = await call();
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain(`resource_metadata="${BASE}/.well-known/oauth-protected-resource/api/family/mcp"`);
    expect(await resourceMetadata(new Request(BASE)).json()).toMatchObject({ resource: RESOURCE, authorization_servers: [BASE] });
    expect(await asMetadata(new Request(BASE)).json()).toMatchObject({ issuer: BASE, code_challenge_methods_supported: ["S256"] });
  });

  it("registers ChatGPT's callbacks and no others", async () => {
    const send = (uris: string[]) => register(new Request(`${BASE}/oauth/register`, { method: "POST", body: JSON.stringify({ redirect_uris: uris }) }));
    const ok = await send(["https://chatgpt.com/connector/oauth/abc_123"]);
    expect(ok.status).toBe(201);
    expect(oauth.knownClient((await ok.json()).client_id)).toBe(true);
    for (const bad of ["https://evil.example/cb", "https://chatgpt.com.evil.example/connector/oauth/a", "http://chatgpt.com/connector_platform_oauth_redirect"]) {
      expect((await send([CALLBACK, bad])).status).toBe(400);
    }
  });
});

describe("approval", () => {
  it("never redirects anywhere but ChatGPT, and requires S256", async () => {
    const { code } = await oauth.createInvite();
    for (const over of [{ redirect_uri: "https://evil.example/cb" }, { client_id: "https://evil.example/client.json" }] as Record<string, string>[]) {
      const res = await approve(code, over);
      expect(res.status).toBe(400);
      expect(res.headers.get("location")).toBeNull();
    }
    const plain = await approve(code, { code_challenge_method: "plain" });
    expect(new URL(plain.headers.get("location")!).searchParams.get("error")).toBe("invalid_request");
    // None of those used up the code.
    expect((await approve(code)).status).toBe(303);
  });

  it("escapes what it puts on the page", async () => {
    const res = authorizePage(new Request(`${BASE}/oauth/authorize?${new URLSearchParams(authParams({ state: '"><script>x</script>' }))}`));
    const html = await res.text();
    expect(html).toContain("One-time code");
    expect(html).not.toContain("<script>");
  });

  it("takes a code once, and only before it expires", async () => {
    expect((await approve("AAAAA-AAAAA")).status).toBe(400);
    const { code } = await oauth.createInvite();
    const ok = await approve(code.toLowerCase().replace("-", " "));
    const back = new URL(ok.headers.get("location")!);
    expect(back.origin + back.pathname).toBe(CALLBACK);
    expect(back.searchParams.get("state")).toBe("xyz");
    expect(back.searchParams.get("iss")).toBe(BASE);
    expect((await approve(code)).status).toBe(400);

    const second = await oauth.createInvite();
    later(oauth.INVITE_MINUTES * 60_000 + 1);
    expect((await approve(second.code)).status).toBe(400);
  });

  it("slows down guessing", async () => {
    for (let i = 0; i < 10; i++) await approve("AAAAA-AAAAA", {}, "203.0.113.9");
    expect((await approve("AAAAA-AAAAA", {}, "203.0.113.9")).status).toBe(429);
  });
});

describe("tokens", () => {
  it("needs the verifier, client and callback that started the flow", async () => {
    for (const over of [{ code_verifier: "w".repeat(50) }, { client_id: "asc_client_aaaaaaaaaaaaaaaaaaaaaa" }, { redirect_uri: "https://chatgpt.com/connector/oauth/other" }] as Record<string, string>[]) {
      const { code } = await oauth.createInvite();
      const authCode = new URL((await approve(code)).headers.get("location")!).searchParams.get("code")!;
      expect((await exchange(authCode, over)).status).toBe(400);
      // A failed attempt burns the code.
      expect((await exchange(authCode)).status).toBe(400);
    }
  });

  it("stores only hashes", async () => {
    const { code } = await oauth.createInvite();
    const db = await getDb();
    expect(JSON.stringify(await db.select().from(schema.partnerAccess))).not.toContain(code.replace("-", ""));
    const tokens = await link();
    const stored = JSON.stringify(await db.select().from(schema.partnerTokens));
    expect(stored).not.toContain(tokens.access_token);
    expect(stored).not.toContain(tokens.refresh_token);
  });

  it("expires access, rotates refresh tokens and can be disconnected", async () => {
    const first = await link();
    expect((await call(first.access_token)).status).not.toBe(401);
    later(oauth.ACCESS_MS + 1);
    expect((await call(first.access_token)).status).toBe(401);
    const next = await (await refresh(first.refresh_token)).json();
    expect((await call(next.access_token)).status).not.toBe(401);
    expect((await refresh(first.refresh_token)).status).toBe(400);

    await oauth.disconnectPartner();
    expect((await call(next.access_token)).status).toBe(401);
    expect((await refresh(next.refresh_token)).status).toBe(400);
  });

  it("ends the old connection when a new code is used", async () => {
    const first = await link();
    const second = await link();
    expect((await call(first.access_token)).status).toBe(401);
    expect((await call(second.access_token)).status).not.toBe(401);
  });

  it("leaves the owner's Google tokens alone", async () => {
    const db = await getDb();
    await db.insert(schema.googleAccount).values({ id: 1, email: "owner@example.com", accessToken: "a", refreshToken: "r" });
    const before = await db.select().from(schema.googleAccount);
    const tokens = await link();
    await refresh(tokens.refresh_token);
    expect(await db.select().from(schema.googleAccount)).toEqual(before);
  });
});

describe("keeping the two connections apart", () => {
  it("does not let her into the owner's endpoint, or him into hers", async () => {
    const mine = (await svc.createMcpToken()).token;
    const hers = (await link()).access_token;
    const res = await ownerMcp(new Request(`${BASE}/api/mcp`, { method: "POST", headers: { authorization: `Bearer ${hers}` }, body: "{}" }));
    expect(res.status).toBe(401);
    expect((await call(mine)).status).toBe(401);
  });

  it("offers exactly three tools, none of which delete or change", async () => {
    const client = await connect((await link()).access_token);
    const tools = (await client.listTools()).tools;
    expect(tools.map((t) => [t.name, t.annotations?.readOnlyHint])).toEqual([
      ["list_family_events", true],
      ["find_free_times", true],
      ["add_family_event", false],
    ]);
    for (const name of ["delete_event", "delete_task", "list_tasks", "get_schedule", "create_event", "get_context"]) {
      const out = await client.callTool({ name, arguments: {} }).then((r) => !!r.isError, () => true);
      expect(out, name).toBe(true);
    }
  });
});

describe("family tools", () => {
  const at = (s: string) => new Date(s);

  async function seed() {
    google.put("primary@example.com", { title: "Secret merger call", start: at("2027-01-05T18:00:00-07:00"), end: at("2027-01-05T19:00:00-07:00") });
    google.put("family@group.calendar.google.com", { title: "Church supper", start: at("2027-01-05T20:00:00-07:00"), end: at("2027-01-05T21:00:00-07:00") });
    await syncAll();
    return connect((await link()).access_token);
  }

  it("shows Family events and nothing from other calendars", async () => {
    const client = await seed();
    const { text } = await run(client, "list_family_events", { from: "2027-01-04", to: "2027-01-10" });
    expect(text).toContain("Church supper");
    expect(text).not.toContain("Secret");
  });

  it("finds free time from busy times only", async () => {
    const client = await seed();
    const { text } = await run(client, "find_free_times", { from: "2027-01-05", to: "2027-01-05", durationMinutes: 30, earliest: "08:00", latest: "22:00" });
    expect(text).not.toMatch(/Secret|merger|Church/);
    expect(JSON.parse(text).free.map((f: { start: string; end: string }) => [f.start.slice(11, 16), f.end.slice(11, 16)])).toEqual([
      // Working hours, the private call and the Family supper are all left out.
      ["08:00", "09:00"],
      ["17:00", "18:00"],
      ["19:00", "20:00"],
      ["21:00", "22:00"],
    ]);
  });

  it("blocks whole days for busy all-day events", async () => {
    google.put("primary@example.com", { start: at("2027-01-09T00:00:00Z"), end: at("2027-01-10T00:00:00Z"), allDay: true });
    const client = await seed();
    const { text } = await run(client, "find_free_times", { from: "2027-01-09", to: "2027-01-09" });
    expect(JSON.parse(text).free).toEqual([]);
  });

  it("adds to the Family calendar only, reading bare times as home time", async () => {
    const client = await seed();
    const { isError } = await run(client, "add_family_event", { title: "Date night", start: "2027-01-08T19:00", end: "2027-01-08T21:00", calendarId: "primary@example.com" });
    expect(isError).toBe(false);
    const added = [...google.events.get("family@group.calendar.google.com")!.values()].find((e) => e.title === "Date night")!;
    expect(added.start.toISOString()).toBe("2027-01-09T02:00:00.000Z");
    expect([...google.events.get("primary@example.com")!.values()].map((e) => e.title)).toEqual(["Secret merger call"]);
    expect(google.invited).toEqual([]);
  });

  it("refuses when there is no Family calendar, and hides other errors", async () => {
    google.calendars = google.calendars.filter((c) => c.name !== "Family");
    const client = await connect((await link()).access_token);
    const missing = await run(client, "add_family_event", { title: "x", start: "2027-01-08T19:00", end: "2027-01-08T21:00" });
    expect(missing).toMatchObject({ isError: true, text: expect.stringContaining("Family") });

    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(svc, "eventCalendars").mockRejectedValueOnce(new Error("Google Calendar API 500: private detail"));
    const broken = await run(client, "list_family_events", { from: "2027-01-04", to: "2027-01-05" });
    expect(broken).toEqual({ isError: true, text: "Ascension could not do that just now." });
  });
});
