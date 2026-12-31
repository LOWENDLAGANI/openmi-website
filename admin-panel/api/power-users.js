import { requireAdminAuth, sendJson, supabaseFetch } from "./_supabase.js";

function parseDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "")) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
    ? date
    : null;
}

export default async function handler(req, res) {
  try {
    if (!(await requireAdminAuth(req, res))) return;
    if (req.method !== "GET") return sendJson(res, 405, { error: "Method not allowed" });

    const url = new URL(req.url, "http://localhost");

    // Free Refill Tracker is served here to stay within the Hobby plan's 12-function limit.
    if (url.searchParams.get("view") === "refills") {
      const days = Math.max(1, Math.min(365, Number.parseInt(url.searchParams.get("days") || "30", 10) || 30));
      const data = await supabaseFetch("/rest/v1/rpc/admin_ad_refill_tracker", {
        method: "POST",
        body: JSON.stringify({ p_days: days }),
      });
      return sendJson(res, 200, data || {});
    }

    const range = url.searchParams.get("range") || "24h";
    let from = null;
    let to = null;

    if (range === "24h" || range === "48h") {
      const now = Date.now();
      from = new Date(now - (range === "24h" ? 24 : 48) * 60 * 60 * 1000).toISOString();
      to = new Date(now).toISOString();
    } else if (range === "custom") {
      const start = parseDate(url.searchParams.get("from"));
      const end = parseDate(url.searchParams.get("to"));
      if (!start || !end || start > end) {
        return sendJson(res, 400, { error: "Custom range requires valid start and end dates, with start on or before end." });
      }
      from = start.toISOString();
      end.setUTCDate(end.getUTCDate() + 1);
      to = end.toISOString();
    } else if (range !== "all") {
      return sendJson(res, 400, { error: "range must be 24h, 48h, all, or custom" });
    }

    const users = await supabaseFetch("/rest/v1/rpc/admin_top_token_users", {
      method: "POST",
      body: JSON.stringify({ p_from: from, p_to: to }),
    });
    return sendJson(res, 200, { range, from, to, users: Array.isArray(users) ? users : [] });
  } catch (err) {
    return sendJson(res, err.status || 500, { error: err.message || "Internal server error" });
  }
}
