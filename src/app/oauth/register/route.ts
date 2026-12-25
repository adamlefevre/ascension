import { z } from "zod";
import { allowedRedirect, newClientId } from "@/lib/partner/oauth";

const body = z.object({ redirect_uris: z.array(z.string()).min(1).max(10), client_name: z.string().max(200).optional() });

/**
 * Dynamic client registration. Nothing is stored: a client id grants nothing by
 * itself, since approval needs the owner's one-time code and only ChatGPT's
 * callbacks are ever redirected to.
 */
export async function POST(req: Request) {
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success || !parsed.data.redirect_uris.every(allowedRedirect)) {
    return Response.json({ error: "invalid_redirect_uri", error_description: "Only ChatGPT can register." }, { status: 400 });
  }
  return Response.json(
    {
      client_id: newClientId(),
      redirect_uris: parsed.data.redirect_uris,
      client_name: parsed.data.client_name,
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    },
    { status: 201 },
  );
}
