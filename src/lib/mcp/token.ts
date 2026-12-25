import { createHash, timingSafeEqual } from "node:crypto";
import { getSettings } from "../settings";

/** The token is 256 random bits, so a plain hash is enough: there is nothing to guess. */
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** True when the request carries the current connection token. With none created, nothing gets in. */
export async function hasValidToken(req: Request): Promise<boolean> {
  const token = req.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!token) return false;
  const { mcpTokenHash } = await getSettings();
  if (!mcpTokenHash) return false;
  const a = Buffer.from(hashToken(token), "hex");
  const b = Buffer.from(mcpTokenHash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}
