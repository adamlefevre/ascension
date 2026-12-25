import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { and, eq, gt, lt } from "drizzle-orm";
import { getDb, schema } from "@/db/client";
import { MIN, DAY } from "../time";
import { hashToken } from "../mcp/token";

/**
 * A small OAuth 2.1 authorization server for one connection: ChatGPT, used by
 * the owner's partner. Approval is a one-time code the owner creates in
 * Settings. Nothing here reads or writes the owner's Google tokens or session.
 */

export const SCOPE = "family";
export const MCP_PATH = "/api/family/mcp";
export const INVITE_MINUTES = 15;
const AUTH_CODE_MS = 5 * MIN;
export const ACCESS_MS = 60 * MIN;
/** Renewed on every refresh, so it only runs out after this long without use. */
const REFRESH_MS = 90 * DAY;

/** The public address this request arrived on. Issuer, resource and metadata all derive from it. */
export function origin(req: Request): string {
  const url = new URL(req.url);
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? url.host;
  const proto = req.headers.get("x-forwarded-proto") ?? url.protocol.replace(":", "");
  return `${proto.split(",")[0]}://${host.split(",")[0]}`;
}

export const resourceUrl = (base: string) => base + MCP_PATH;
export const resourceMetadataUrl = (base: string) => `${base}/.well-known/oauth-protected-resource${MCP_PATH}`;

// ---------- who may connect ----------

/** ChatGPT's callbacks, from OpenAI's authentication docs. Nothing else is redirected to. */
export const allowedRedirect = (uri: string) =>
  uri === "https://chatgpt.com/connector_platform_oauth_redirect" || /^https:\/\/chatgpt\.com\/connector\/oauth\/[A-Za-z0-9_-]+$/.test(uri);

/** Either ChatGPT's client metadata document or an id our registration endpoint handed out. */
export const knownClient = (id: string) =>
  /^https:\/\/chatgpt\.com\/oauth\/(?:[A-Za-z0-9_-]+\/)?client\.json$/.test(id) || /^asc_client_[A-Za-z0-9_-]{22}$/.test(id);

export const newClientId = () => `asc_client_${randomBytes(16).toString("base64url")}`;

// ---------- the one-time code ----------

// No 0/O or 1/I/L, so it survives being read aloud.
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const normalize = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");

async function ensureRow() {
  const db = await getDb();
  await db.insert(schema.partnerAccess).values({ id: 1 }).onConflictDoNothing();
  return db;
}

/** A new code, replacing any unused one. An existing connection stays until the code is used. */
export async function createInvite(now = Date.now()) {
  const raw = Array.from({ length: 10 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
  const expiresAt = new Date(now + INVITE_MINUTES * MIN);
  const db = await ensureRow();
  await db.update(schema.partnerAccess).set({ codeHash: hashToken(raw), codeExpiresAt: expiresAt }).where(eq(schema.partnerAccess.id, 1));
  return { code: `${raw.slice(0, 5)}-${raw.slice(5)}`, expiresAt };
}

/** Use up the code and start a new grant, which ends any earlier one. Null when the code is no good. */
export async function redeemInvite(code: string, request: { clientId: string; redirectUri: string; codeChallenge: string }, now = Date.now()) {
  const db = await getDb();
  const grantId = randomUUID();
  // One statement, so a code cannot be used twice.
  const used = await db
    .update(schema.partnerAccess)
    .set({ codeHash: null, codeExpiresAt: null, grantId, connectedAt: null })
    .where(and(eq(schema.partnerAccess.codeHash, hashToken(normalize(code))), gt(schema.partnerAccess.codeExpiresAt, new Date(now))))
    .returning();
  if (!used.length) return null;
  await db.delete(schema.partnerTokens);
  const authCode = randomBytes(32).toString("base64url");
  await db.insert(schema.partnerTokens).values({ hash: hashToken(authCode), kind: "code", grantId, ...request, expiresAt: new Date(now + AUTH_CODE_MS) });
  return authCode;
}

// ---------- tokens ----------

/** Take a code or refresh token out of the table. Each works once. */
async function consume(kind: "code" | "refresh", secret: string, now: number) {
  const db = await getDb();
  const [row] = await db
    .delete(schema.partnerTokens)
    .where(and(eq(schema.partnerTokens.hash, hashToken(secret)), eq(schema.partnerTokens.kind, kind)))
    .returning();
  if (!row || row.expiresAt.getTime() <= now || row.grantId !== (await currentGrant())) return null;
  return row;
}

async function currentGrant() {
  const db = await getDb();
  const [row] = await db.select().from(schema.partnerAccess).where(eq(schema.partnerAccess.id, 1));
  return row?.grantId ?? null;
}

async function issue(grantId: string, clientId: string, now: number) {
  const db = await getDb();
  const access = `asp_${randomBytes(32).toString("base64url")}`;
  const refresh = `aspr_${randomBytes(32).toString("base64url")}`;
  await db.delete(schema.partnerTokens).where(lt(schema.partnerTokens.expiresAt, new Date(now)));
  await db.insert(schema.partnerTokens).values([
    { hash: hashToken(access), kind: "access", grantId, clientId, expiresAt: new Date(now + ACCESS_MS) },
    { hash: hashToken(refresh), kind: "refresh", grantId, clientId, expiresAt: new Date(now + REFRESH_MS) },
  ]);
  return { access_token: access, token_type: "Bearer", expires_in: ACCESS_MS / 1000, refresh_token: refresh, scope: SCOPE };
}

const sameChallenge = (verifier: string, challenge: string) => {
  const a = Buffer.from(createHash("sha256").update(verifier).digest("base64url"));
  const b = Buffer.from(challenge);
  return a.length === b.length && timingSafeEqual(a, b);
};

export async function exchangeCode(p: { code: string; verifier: string; clientId: string; redirectUri: string }, now = Date.now()) {
  const row = await consume("code", p.code, now);
  if (!row || row.clientId !== p.clientId || row.redirectUri !== p.redirectUri || !sameChallenge(p.verifier, row.codeChallenge!)) return null;
  const db = await getDb();
  await db.update(schema.partnerAccess).set({ connectedAt: new Date(now) }).where(eq(schema.partnerAccess.id, 1));
  return issue(row.grantId, row.clientId, now);
}

export async function refreshTokens(p: { refreshToken: string; clientId: string }, now = Date.now()) {
  const row = await consume("refresh", p.refreshToken, now);
  if (!row || row.clientId !== p.clientId) return null;
  return issue(row.grantId, row.clientId, now);
}

export async function hasPartnerToken(req: Request, now = Date.now()) {
  const token = req.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!token) return false;
  const db = await getDb();
  const [row] = await db
    .select({ grantId: schema.partnerTokens.grantId })
    .from(schema.partnerTokens)
    .where(and(eq(schema.partnerTokens.hash, hashToken(token)), eq(schema.partnerTokens.kind, "access"), gt(schema.partnerTokens.expiresAt, new Date(now))));
  return !!row && row.grantId === (await currentGrant());
}

// ---------- the owner's side ----------

export async function partnerStatus(now = Date.now()) {
  const db = await getDb();
  const [row] = await db.select().from(schema.partnerAccess).where(eq(schema.partnerAccess.id, 1));
  return {
    connectedAt: row?.grantId ? row.connectedAt : null,
    codeExpiresAt: row?.codeExpiresAt && row.codeExpiresAt.getTime() > now ? row.codeExpiresAt : null,
  };
}

/** Cut the connection and cancel any unused code, at once. */
export async function disconnectPartner() {
  const db = await ensureRow();
  await db.update(schema.partnerAccess).set({ codeHash: null, codeExpiresAt: null, grantId: null, connectedAt: null }).where(eq(schema.partnerAccess.id, 1));
  await db.delete(schema.partnerTokens);
}
