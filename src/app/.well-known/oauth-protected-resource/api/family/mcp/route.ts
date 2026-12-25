import { origin, resourceUrl, SCOPE } from "@/lib/partner/oauth";

export function GET(req: Request) {
  const base = origin(req);
  return Response.json({ resource: resourceUrl(base), authorization_servers: [base], scopes_supported: [SCOPE, "offline_access"], bearer_methods_supported: ["header"] });
}
