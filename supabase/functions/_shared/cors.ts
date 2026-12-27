const PRIMARY_ORIGIN = "https://www.openmi.space";
const DEFAULT_ALLOWED_ORIGINS = [PRIMARY_ORIGIN, "https://openmi.space"];

function getAllowedOrigins(): Set<string> {
  const origins = new Set<string>(DEFAULT_ALLOWED_ORIGINS);
  const extra = (Deno.env.get("CORS_ALLOWED_ORIGINS") ?? "").trim();
  if (extra) {
    for (const raw of extra.split(",")) {
      const cleaned = raw.trim().replace(/\/+$/, "");
      if (cleaned) origins.add(cleaned);
    }
  }
  return origins;
}

export function isOriginAllowed(origin: string | null | undefined): boolean {
  if (!origin) return true;
  return getAllowedOrigins().has(origin.trim().replace(/\/+$/, ""));
}

export function getCorsHeaders(req?: Request): Record<string, string> {
  const origin = req?.headers.get("origin")?.trim().replace(/\/+$/, "") ?? "";
  const allowedOrigin = origin && getAllowedOrigins().has(origin) ? origin : PRIMARY_ORIGIN;
  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    // navigator.sendBeacon() and credentialed fetches use credentials mode "include",
    // which requires this header alongside an explicit (non-wildcard) origin.
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info, x-openmi-client, x-openmi-version",
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Vary": "Origin",
  };
}

export const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": PRIMARY_ORIGIN,
  "Access-Control-Allow-Credentials": "true",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info, x-openmi-client, x-openmi-version",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Vary": "Origin",
};

export function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
  req?: Request,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      ...getCorsHeaders(req),
      ...(extraHeaders ?? {}),
    },
  });
}

export function optionsResponse(req?: Request): Response {
  return new Response(null, { status: 204, headers: getCorsHeaders(req) });
}
