import { requireAdminAuth, sendJson, supabaseFetch } from "./_supabase.js";

const ALLOWED_DAYS = new Set([1, 7, 30, 90]);
const ALLOWED_PLATFORMS = new Set(["all", "web", "android", "desktop", "cli", "termux"]);
const ALLOWED_TIERS = new Set(["all", "paid", "ultra", "free", "anon"]);

export default async function handler(req, res) {
  try {
    if (!(await requireAdminAuth(req, res))) return;
    if (req.method !== "GET") return sendJson(res, 405, { error: "Method not allowed" });

    const url = new URL(req.url, "http://localhost");
    const resource = String(req.query?.resource || url.searchParams.get("resource") || "").trim().toLowerCase();

    if (resource === "abuse") {
      const rawDays = Number(url.searchParams.get("days") || "7");
      if (!Number.isInteger(rawDays) || !ALLOWED_DAYS.has(rawDays)) {
        return sendJson(res, 400, { error: "days must be one of 1, 7, 30, or 90" });
      }
      try {
        const summary = await supabaseFetch("/rest/v1/rpc/admin_abuse_summary", {
          method: "POST",
          body: JSON.stringify({ p_days: rawDays }),
        });
        return sendJson(res, 200, {
          filters: { days: rawDays },
          ...(summary && typeof summary === "object" ? summary : {}),
        });
      } catch (err) {
        const message = String(err?.message || "Could not load anti-abuse summary.");
        const needsMigration =
          /admin_abuse_summary/i.test(message) && /not found|does not exist|PGRST202/i.test(message);
        return sendJson(res, err.status || 500, {
          error: needsMigration
            ? "Anti-abuse RPC not found — apply migration 20261227000002_anti_abuse_monitoring.sql in Supabase first."
            : message,
        });
      }
    }

    if (resource === "live") {
      const rawWindow = Number(url.searchParams.get("window") || "180");
      if (!Number.isFinite(rawWindow) || rawWindow < 30 || rawWindow > 3600) {
        return sendJson(res, 400, { error: "window must be between 30 and 3600 seconds" });
      }
      const platform = String(url.searchParams.get("platform") || "all").trim().toLowerCase();
      if (!ALLOWED_PLATFORMS.has(platform)) {
        return sendJson(res, 400, { error: "Invalid platform filter" });
      }
      const tier = String(url.searchParams.get("tier") || "all").trim().toLowerCase();
      if (!ALLOWED_TIERS.has(tier)) {
        return sendJson(res, 400, { error: "Invalid tier filter" });
      }
      try {
        const live = await supabaseFetch("/rest/v1/rpc/admin_live_presence", {
          method: "POST",
          body: JSON.stringify({
            p_window_secs: Math.round(rawWindow),
            p_platform: platform === "all" ? null : platform,
            p_tier: tier === "all" ? null : tier,
          }),
        });
        return sendJson(res, 200, {
          filters: { window: Math.round(rawWindow), platform, tier },
          ...(live && typeof live === "object" ? live : {}),
        });
      } catch (err) {
        const message = String(err?.message || "Could not load live presence.");
        const needsMigration =
          /admin_live_presence/i.test(message) && /not found|does not exist|PGRST202/i.test(message);
        return sendJson(res, err.status || 500, {
          error: needsMigration
            ? "Live presence RPC not found — apply migration 20270102000001_expanded_tracking_and_presence.sql in Supabase first."
            : message,
        });
      }
    }

    const rawDays = Number(url.searchParams.get("days") || "30");
    if (!Number.isInteger(rawDays) || !ALLOWED_DAYS.has(rawDays)) {
      return sendJson(res, 400, { error: "days must be one of 1, 7, 30, or 90" });
    }

    const platform = String(url.searchParams.get("platform") || "all").trim().toLowerCase();
    if (!ALLOWED_PLATFORMS.has(platform)) {
      return sendJson(res, 400, { error: "Invalid platform filter" });
    }

    const tier = String(url.searchParams.get("tier") || "all").trim().toLowerCase();
    if (!ALLOWED_TIERS.has(tier)) {
      return sendJson(res, 400, { error: "Invalid tier filter" });
    }

    const summary = await supabaseFetch("/rest/v1/rpc/admin_analytics_summary", {
      method: "POST",
      body: JSON.stringify({
        p_days: rawDays,
        p_platform: platform === "all" ? null : platform,
        p_tier: tier === "all" ? null : tier,
      }),
    });

    return sendJson(res, 200, {
      filters: { days: rawDays, platform, tier },
      ...(summary && typeof summary === "object" ? summary : {}),
    });
  } catch (err) {
    const message = String(err?.message || "Could not load analytics.");
    const needsMigration = /admin_analytics_summary/i.test(message) && /not found|does not exist|PGRST202/i.test(message);
    return sendJson(res, err.status || 500, {
      error: needsMigration
        ? "Analytics RPC not found — apply migration 20261226000003_analytics_trackers.sql in Supabase first."
        : message,
    });
  }
}
