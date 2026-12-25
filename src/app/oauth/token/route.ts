import { exchangeCode, origin, refreshTokens, resourceUrl } from "@/lib/partner/oauth";

const headers = { "Cache-Control": "no-store" };
const fail = (error: string) => Response.json({ error }, { status: 400, headers });

export async function POST(req: Request) {
  const form = new URLSearchParams(await req.text());
  const get = (k: string) => form.get(k) ?? "";
  const resource = get("resource");
  if (resource && resource !== resourceUrl(origin(req))) return fail("invalid_target");
  const clientId = get("client_id");
  if (get("grant_type") === "authorization_code") {
    const tokens = await exchangeCode({ code: get("code"), verifier: get("code_verifier"), clientId, redirectUri: get("redirect_uri") });
    return tokens ? Response.json(tokens, { headers }) : fail("invalid_grant");
  }
  if (get("grant_type") === "refresh_token") {
    const tokens = await refreshTokens({ refreshToken: get("refresh_token"), clientId });
    return tokens ? Response.json(tokens, { headers }) : fail("invalid_grant");
  }
  return fail("unsupported_grant_type");
}
