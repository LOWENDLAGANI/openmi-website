// Supabase Edge Function: track
// Lightweight privacy-friendly funnel analytics ingestion.
// Accepts: POST { event, path, referrer, session_id, props }
// Allowed funnel events:
//   page_view, download_click, signup_start, signup_done,
//   first_message_sent, checkout_click, payment_done

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const ALLOWED_EVENTS = new Set([
  "page_view",
  "download_click",
  "signup_start",
  "signup_done",
  "first_message_sent",
  "checkout_click",
  "payment_done",
]);

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return json({ ok: true }, 200);
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "invalid_json" }, 400);
  }

  const event = typeof body.event === "string" ? body.event.trim().toLowerCase() : "";
  if (!ALLOWED_EVENTS.has(event)) {
    return json({ error: "unsupported_event" }, 400);
  }

  const path = typeof body.path === "string" ? body.path.slice(0, 256) : "/";
  const referrer = typeof body.referrer === "string" ? body.referrer.slice(0, 512) : "";
  const sessionId = typeof body.session_id === "string" ? body.session_id.slice(0, 64) : "";
  const rawProps = body.props && typeof body.props === "object" && !Array.isArray(body.props)
    ? body.props
    : {};

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { error } = await admin.from("analytics_events").insert({
    event,
    path,
    referrer,
    session_id: sessionId,
    props: rawProps,
  });

  if (error) {
    return json({ error: "insert_failed" }, 500);
  }
  return json({ ok: true }, 202);
});
