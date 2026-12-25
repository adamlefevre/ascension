import { mcpHandler } from "@/lib/mcp/server";
import { hasValidToken } from "@/lib/mcp/token";

export const maxDuration = 60;

/** The MCP endpoint. Signed-in cookies do not count here: only the connection token does. */
async function handle(req: Request) {
  if (!(await hasValidToken(req))) {
    return new Response("Unauthorized", { status: 401, headers: { "WWW-Authenticate": 'Bearer realm="ascension"' } });
  }
  return mcpHandler.fetch(req);
}

export { handle as GET, handle as POST, handle as DELETE };
