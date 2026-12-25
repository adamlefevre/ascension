import { rateLimited } from "@/lib/booking/rate-limit";
import { allowedRedirect, knownClient, origin, redeemInvite, resourceUrl } from "@/lib/partner/oauth";

/**
 * The page where the partner types the owner's one-time code. It is a route
 * handler and not an app page: it needs no sign-in, scripts or app shell.
 */

const PARAMS = ["response_type", "client_id", "redirect_uri", "state", "scope", "resource", "code_challenge", "code_challenge_method"] as const;

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function page(body: string, status = 200) {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect to Ascension</title>
<style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui,sans-serif;max-width:26rem;margin:3rem auto;padding:0 1.25rem}input,button{font:inherit;width:100%;box-sizing:border-box;padding:.6rem;margin-top:.5rem}input{text-transform:uppercase;letter-spacing:.1em}.error{color:#c0392b}</style></head><body>${body}</body></html>`,
    {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        // form-action also governs the redirect that follows the post.
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://chatgpt.com; frame-ancestors 'none'",
      },
    },
  );
}

/** Check the request before showing anything. A bad client or redirect address is never redirected to. */
function check(p: URLSearchParams, base: string): Response | null {
  const redirectUri = p.get("redirect_uri") ?? "";
  if (!allowedRedirect(redirectUri) || !knownClient(p.get("client_id") ?? "")) {
    return page("<h1>Cannot connect</h1><p>This request did not come from ChatGPT.</p>", 400);
  }
  const resource = p.get("resource");
  const error =
    p.get("response_type") !== "code"
      ? "unsupported_response_type"
      : p.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(p.get("code_challenge") ?? "")
        ? "invalid_request"
        : resource && resource !== resourceUrl(base)
          ? "invalid_target"
          : null;
  return error ? back(p, base, { error }) : null;
}

function back(p: URLSearchParams, base: string, result: Record<string, string>) {
  const url = new URL(p.get("redirect_uri")!);
  for (const [k, v] of Object.entries(result)) url.searchParams.set(k, v);
  const state = p.get("state");
  if (state !== null) url.searchParams.set("state", state);
  url.searchParams.set("iss", base);
  return new Response(null, { status: 303, headers: { Location: url.toString(), "Cache-Control": "no-store" } });
}

function form(p: URLSearchParams, error?: string, status = 200) {
  const hidden = PARAMS.filter((k) => p.has(k))
    .map((k) => `<input type="hidden" name="${k}" value="${escape(p.get(k)!)}">`)
    .join("");
  return page(
    `<h1>Connect ChatGPT to the Family calendar</h1>
<p>ChatGPT will be able to see and add events on the shared Family calendar, and to see when you are both free. It cannot change or delete anything.</p>
${error ? `<p class="error" role="alert">${error}</p>` : ""}
<form method="post" action="/oauth/authorize">${hidden}
<label for="code">One-time code</label>
<input id="code" name="code" required autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="20">
<button>Connect</button></form>
<p>The code comes from Ascension's Settings. It works once and expires after a few minutes.</p>`,
    status,
  );
}

export function GET(req: Request) {
  const p = new URL(req.url).searchParams;
  return check(p, origin(req)) ?? form(p);
}

export async function POST(req: Request) {
  const p = new URLSearchParams(await req.text());
  const base = origin(req);
  const refused = check(p, base);
  if (refused) return refused;
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "local";
  if (rateLimited(`oauth:${ip}`, 10, 15 * 60_000)) return form(p, "Too many tries. Wait 15 minutes and try again.", 429);
  const code = await redeemInvite(p.get("code") ?? "", { clientId: p.get("client_id")!, redirectUri: p.get("redirect_uri")!, codeChallenge: p.get("code_challenge")! });
  return code ? back(p, base, { code }) : form(p, "That code is wrong, already used or expired. Ask for a new one.", 400);
}
