import { readBody, requireAdminAuth, sendJson, supabaseFetch } from "./_supabase.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function handler(req, res) {
  try {
    if (!(await requireAdminAuth(req, res))) return;

    if (req.method === "GET") {
      const [usersRaw, logsRaw] = await Promise.all([
        supabaseFetch(
          "/rest/v1/users?select=id,email,api_key_prefix,credits_remaining,created_at,updated_at&order=updated_at.desc&limit=200",
        ),
        supabaseFetch(
          "/rest/v1/usage_logs?select=id,user_id,model,prompt_tokens,completion_tokens,cost_deducted,created_at&order=created_at.desc&limit=50",
        ),
      ]);

      const users = Array.isArray(usersRaw)
        ? usersRaw.map((u) => ({
            id: u.id,
            email: u.email,
            api_key_prefix: u.api_key_prefix || null,
            credits_remaining: Number(u.credits_remaining ?? 0),
            created_at: u.created_at,
            updated_at: u.updated_at,
          }))
        : [];

      const emailById = new Map(users.map((u) => [u.id, u.email]));

      const logs = Array.isArray(logsRaw)
        ? logsRaw.map((row) => ({
            id: row.id,
            user_id: row.user_id,
            email: emailById.get(row.user_id) || row.user_id,
            model: row.model,
            prompt_tokens: Number(row.prompt_tokens ?? 0),
            completion_tokens: Number(row.completion_tokens ?? 0),
            cost_deducted: Number(row.cost_deducted ?? 0),
            created_at: row.created_at,
          }))
        : [];

      const totalBalance = users.reduce((sum, u) => sum + (Number.isFinite(u.credits_remaining) ? u.credits_remaining : 0), 0);
      const activeKeys = users.filter((u) => Boolean(u.api_key_prefix)).length;
      const recentCost = logs.reduce((sum, l) => sum + (Number.isFinite(l.cost_deducted) ? l.cost_deducted : 0), 0);

      return sendJson(res, 200, {
        users,
        logs,
        summary: {
          total_users: users.length,
          active_keys: activeKeys,
          total_balance: Math.round(totalBalance * 1_000_000) / 1_000_000,
          recent_requests: logs.length,
          recent_cost: Math.round(recentCost * 1_000_000) / 1_000_000,
        },
      });
    }

    if (req.method === "POST") {
      const body = await readBody(req);
      const target = String(body?.target || body?.email || body?.user_id || "").trim();
      const amount = Number(body?.amount);

      if (!target) {
        return sendJson(res, 400, { error: "Provide a user email or UUID." });
      }
      if (!Number.isFinite(amount) || amount <= 0) {
        return sendJson(res, 400, { error: "Amount must be a positive number." });
      }

      const isUuid = UUID_RE.test(target);
      const rpcRes = await supabaseFetch("/rest/v1/rpc/topup_proxy_credits", {
        method: "POST",
        body: JSON.stringify({
          p_user_id: isUuid ? target : null,
          p_email: isUuid ? null : target.toLowerCase(),
          p_amount: amount,
        }),
      });

      const row = Array.isArray(rpcRes) ? rpcRes[0] : rpcRes;
      return sendJson(res, 200, {
        ok: true,
        user_id: row?.user_id || (isUuid ? target : null),
        email: row?.email || (isUuid ? null : target.toLowerCase()),
        amount_added: amount,
        credits_remaining: Number(row?.credits_remaining ?? amount),
      });
    }

    return sendJson(res, 405, { error: "Method not allowed" });
  } catch (err) {
    return sendJson(res, err.status || 500, { error: err.message || "Internal server error" });
  }
}
