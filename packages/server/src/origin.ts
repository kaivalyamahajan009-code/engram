import type { MiddlewareHandler } from "hono";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

function hostnameOf(host: string): string | null {
  try {
    return new URL(`http://${host}`).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function isIpLiteral(hostname: string): boolean {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname) || hostname.startsWith("[");
}

/**
 * Browser requests must come from a configured origin, or be same-origin on a Host that
 * DNS rebinding cannot forge (an IP literal or loopback). Non-browser clients send no Origin.
 */
export function isAllowedOrigin(origin: string | undefined, host: string | undefined, allowed: readonly string[]): boolean {
  if (origin === undefined) return true;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (allowed.includes(parsed.origin)) return true;
  const requestHostname = host ? hostnameOf(host) : null;
  if (!requestHostname) return false;
  const originHostname = parsed.hostname.toLowerCase();
  if (LOOPBACK.has(originHostname) && LOOPBACK.has(requestHostname)) return true;
  return parsed.host.toLowerCase() === host!.toLowerCase() && (isIpLiteral(requestHostname) || LOOPBACK.has(requestHostname));
}

export function originGuard(allowed: readonly string[]): MiddlewareHandler {
  return async (c, next) => {
    if (!isAllowedOrigin(c.req.header("origin"), c.req.header("host"), allowed))
      return c.json({ error: "Origin not allowed", code: "forbidden" }, 403);
    await next();
  };
}
