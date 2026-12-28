import { readBody, requireAdminAuth, sendJson, supabaseFetch } from "./_supabase.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseOptionalPrice(val) {
  if (val === null || val === undefined || val === "") return null;
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export default async function handler(req, res) {
  try {
    if (!(await requireAdminAuth(req, res))) return;

    if (req.method === "GET") {
      const [usersRaw, logsRaw, modelsRaw, keysRaw, topupsRaw] = await Promise.all([
        supabaseFetch(
          "/rest/v1/users?select=id,email,api_key_prefix,credits_remaining,created_at,updated_at&order=updated_at.desc&limit=200",
        ),
        supabaseFetch(
          "/rest/v1/usage_logs?select=id,user_id,api_key_name,api_key_prefix,model,prompt_tokens,completion_tokens,total_tokens,cost_deducted,status_code,is_stream,latency_ms,created_at&order=created_at.desc&limit=100",
        ),
        supabaseFetch(
          "/rest/v1/proxy_models?select=id,model_id,display_name,description,category,context_window,prompt_price_per_1m,completion_price_per_1m,is_enabled,sort_order,created_at,updated_at&order=sort_order.asc,display_name.asc&limit=200",
        ).catch(() => []),
        supabaseFetch(
          "/rest/v1/proxy_api_keys?select=id,user_id,key_prefix,expires_at,revoked_at&limit=1000",
        ).catch(() => []),
        supabaseFetch(
          "/rest/v1/proxy_topup_requests?select=id,user_id,email,reference_code,amount_usd,paid_currency,paid_amount,sociabuzz_name,status,admin_note,created_at,reviewed_at&order=created_at.desc&limit=50",
        ).catch(() => []),
      ]);

      const nowMs = Date.now();
      const activeKeysByUser = new Map();
      let totalActiveKeys = 0;
      if (Array.isArray(keysRaw)) {
        for (const k of keysRaw) {
          const isRevoked = Boolean(k.revoked_at);
          const isExpired = Boolean(k.expires_at && Date.parse(k.expires_at) <= nowMs);
          if (!isRevoked && !isExpired) {
            totalActiveKeys += 1;
            activeKeysByUser.set(k.user_id, (activeKeysByUser.get(k.user_id) || 0) + 1);
          }
        }
      }

      const users = Array.isArray(usersRaw)
        ? usersRaw.map((u) => ({
            id: u.id,
            email: u.email,
            api_key_prefix: u.api_key_prefix || null,
            active_key_count: activeKeysByUser.get(u.id) ?? (u.api_key_prefix ? 1 : 0),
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
            api_key_name: row.api_key_name || null,
            api_key_prefix: row.api_key_prefix || null,
            model: row.model,
            prompt_tokens: Number(row.prompt_tokens ?? 0),
            completion_tokens: Number(row.completion_tokens ?? 0),
            total_tokens: Number(row.total_tokens ?? (Number(row.prompt_tokens ?? 0) + Number(row.completion_tokens ?? 0))),
            cost_deducted: Number(row.cost_deducted ?? 0),
            status_code: Number(row.status_code ?? 200),
            is_stream: Boolean(row.is_stream),
            latency_ms: Number(row.latency_ms ?? 0),
            created_at: row.created_at,
          }))
        : [];

      const models = Array.isArray(modelsRaw)
        ? modelsRaw.map((m) => ({
            id: m.id,
            model_id: m.model_id,
            display_name: m.display_name,
            description: m.description || "",
            category: m.category || "general",
            context_window: Number(m.context_window ?? 128000),
            prompt_price_per_1m: m.prompt_price_per_1m !== null && m.prompt_price_per_1m !== undefined ? Number(m.prompt_price_per_1m) : null,
            completion_price_per_1m: m.completion_price_per_1m !== null && m.completion_price_per_1m !== undefined ? Number(m.completion_price_per_1m) : null,
            is_enabled: Boolean(m.is_enabled),
            sort_order: Number(m.sort_order ?? 100),
            created_at: m.created_at,
            updated_at: m.updated_at,
          }))
        : [];

      const topupRequests = Array.isArray(topupsRaw)
        ? topupsRaw.map((r) => ({
            id: r.id,
            user_id: r.user_id,
            email: r.email,
            reference_code: r.reference_code,
            amount_usd: r.amount_usd !== null && r.amount_usd !== undefined ? Number(r.amount_usd) : null,
            paid_currency: r.paid_currency || "ANY",
            paid_amount: r.paid_amount !== null && r.paid_amount !== undefined ? Number(r.paid_amount) : null,
            sociabuzz_name: r.sociabuzz_name || "",
            status: r.status || "pending",
            admin_note: r.admin_note || "",
            created_at: r.created_at,
            reviewed_at: r.reviewed_at || null,
          }))
        : [];

      const totalBalance = users.reduce((sum, u) => sum + (Number.isFinite(u.credits_remaining) ? u.credits_remaining : 0), 0);
      const activeKeys = totalActiveKeys || users.filter((u) => Boolean(u.api_key_prefix)).length;
      const recentCost = logs.reduce((sum, l) => sum + (Number.isFinite(l.cost_deducted) ? l.cost_deducted : 0), 0);
      const visibleModels = models.filter((m) => m.is_enabled).length;
      const pendingTopups = topupRequests.filter((r) => r.status === "pending").length;

      return sendJson(res, 200, {
        users,
        logs,
        models,
        topup_requests: topupRequests,
        summary: {
          total_users: users.length,
          active_keys: activeKeys,
          total_balance: Math.round(totalBalance * 1_000_000) / 1_000_000,
          recent_requests: logs.length,
          recent_cost: Math.round(recentCost * 1_000_000) / 1_000_000,
          visible_models: visibleModels,
          pending_topups: pendingTopups,
        },
      });
    }

    if (req.method === "POST") {
      const body = await readBody(req);
      const action = String(body?.action || "topup").trim();

      if (action === "approve_topup_request") {
        const id = String(body?.id || "").trim();
        const amountUsd = Number(body?.amount_usd);
        const adminNote = String(body?.admin_note || "").trim().slice(0, 200);
        if (!UUID_RE.test(id)) {
          return sendJson(res, 400, { error: "Valid request id is required." });
        }
        if (!Number.isFinite(amountUsd) || amountUsd <= 0) {
          return sendJson(res, 400, { error: "Approved USD amount must be greater than 0." });
        }
        const rows = await supabaseFetch(
          `/rest/v1/proxy_topup_requests?id=eq.${encodeURIComponent(id)}&select=id,user_id,email,status,reference_code`,
        );
        const reqRow = Array.isArray(rows) ? rows[0] : null;
        if (!reqRow) {
          return sendJson(res, 404, { error: "Top-up request not found." });
        }
        if (reqRow.status !== "pending") {
          return sendJson(res, 400, { error: `Request is already ${reqRow.status}.` });
        }

        const rpcRes = await supabaseFetch("/rest/v1/rpc/topup_proxy_credits", {
          method: "POST",
          body: JSON.stringify({
            p_user_id: reqRow.user_id,
            p_email: reqRow.email,
            p_amount: amountUsd,
          }),
        });
        await supabaseFetch(`/rest/v1/proxy_topup_requests?id=eq.${encodeURIComponent(id)}`, {
          method: "PATCH",
          body: JSON.stringify({
            status: "approved",
            amount_usd: amountUsd,
            admin_note: adminNote,
            reviewed_at: new Date().toISOString(),
          }),
        });
        const credited = Array.isArray(rpcRes) ? rpcRes[0] : rpcRes;
        return sendJson(res, 200, {
          ok: true,
          id,
          email: reqRow.email,
          amount_usd: amountUsd,
          credits_remaining: Number(credited?.credits_remaining ?? amountUsd),
        });
      }

      if (action === "reject_topup_request") {
        const id = String(body?.id || "").trim();
        const adminNote = String(body?.admin_note || "").trim().slice(0, 200);
        if (!UUID_RE.test(id)) {
          return sendJson(res, 400, { error: "Valid request id is required." });
        }
        await supabaseFetch(`/rest/v1/proxy_topup_requests?id=eq.${encodeURIComponent(id)}&status=eq.pending`, {
          method: "PATCH",
          body: JSON.stringify({
            status: "rejected",
            admin_note: adminNote,
            reviewed_at: new Date().toISOString(),
          }),
        });
        return sendJson(res, 200, { ok: true, id, status: "rejected" });
      }

      if (action === "upsert_model") {
        const modelId = String(body?.model_id || "").trim();
        const displayName = String(body?.display_name || modelId).trim();
        const description = String(body?.description || "").trim();
        const category = String(body?.category || "general").trim() || "general";
        const contextWindow = Math.max(1024, Math.floor(Number(body?.context_window) || 128000));
        const sortOrder = Math.floor(Number(body?.sort_order ?? 100));
        const isEnabled = body?.is_enabled !== false;
        const promptPrice = parseOptionalPrice(body?.prompt_price_per_1m);
        const completionPrice = parseOptionalPrice(body?.completion_price_per_1m);

        if (!modelId) {
          return sendJson(res, 400, { error: "model_id is required." });
        }

        const payload = {
          model_id: modelId,
          display_name: displayName || modelId,
          description,
          category,
          context_window: contextWindow,
          prompt_price_per_1m: promptPrice,
          completion_price_per_1m: completionPrice,
          is_enabled: isEnabled,
          sort_order: Number.isFinite(sortOrder) ? sortOrder : 100,
          updated_at: new Date().toISOString(),
        };

        const saved = await supabaseFetch("/rest/v1/proxy_models?on_conflict=model_id", {
          method: "POST",
          headers: { Prefer: "resolution=merge-duplicates,return=representation" },
          body: JSON.stringify(payload),
        });
        const row = Array.isArray(saved) ? saved[0] : saved;
        return sendJson(res, 200, { ok: true, model: row || payload });
      }

      if (action === "toggle_model") {
        const id = String(body?.id || "").trim();
        const isEnabled = Boolean(body?.is_enabled);
        if (!UUID_RE.test(id)) {
          return sendJson(res, 400, { error: "Valid model id is required." });
        }
        await supabaseFetch(`/rest/v1/proxy_models?id=eq.${encodeURIComponent(id)}`, {
          method: "PATCH",
          body: JSON.stringify({ is_enabled: isEnabled, updated_at: new Date().toISOString() }),
        });
        return sendJson(res, 200, { ok: true, id, is_enabled: isEnabled });
      }

      if (action === "delete_model") {
        const id = String(body?.id || "").trim();
        if (!UUID_RE.test(id)) {
          return sendJson(res, 400, { error: "Valid model id is required." });
        }
        await supabaseFetch(`/rest/v1/proxy_models?id=eq.${encodeURIComponent(id)}`, {
          method: "DELETE",
        });
        return sendJson(res, 200, { ok: true, id });
      }

      // Default action: manual credit top-up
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
