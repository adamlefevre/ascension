import { hasPartnerToken, origin, resourceMetadataUrl, SCOPE } from "@/lib/partner/oauth";
import { familyHandler } from "@/lib/partner/server";

export const maxDuration = 60;

/** The partner's MCP endpoint. Only tokens from its own OAuth flow get in. */
async function handle(req: Request) {
  if (!(await hasPartnerToken(req))) {
    return new Response("Unauthorized", {
      status: 401,
      headers: { "WWW-Authenticate": `Bearer resource_metadata="${resourceMetadataUrl(origin(req))}", scope="${SCOPE}"` },
    });
  }
  return familyHandler.fetch(req);
}

export { handle as GET, handle as POST, handle as DELETE };
