import { requireAdminAuth, sendJson, supabaseFetch } from "./_supabase.js";

export default async function handler(req, res) {
  try {
    if (!(await requireAdminAuth(req, res))) return;
    if (req.method !== "GET") return sendJson(res, 405, { error: "Method not allowed" });

    const url = new URL(req.url, "http://localhost");
    const days = Math.max(1, Math.min(365, Number.parseInt(url.searchParams.get("days") || "30", 10) || 30));
    const data = await supabaseFetch("/rest/v1/rpc/admin_ad_refill_tracker", {
      method: "POST",
      body: JSON.stringify({ p_days: days }),
    });
    return sendJson(res, 200, data || {});
  } catch (err) {
    return sendJson(res, err.status || 500, { error: err.message || "Internal server error" });
  }
}
