import { getSupabaseConfig, readBody, requireAdminAuth, sendJson, supabaseFetch } from "./_supabase.js";
import { notifyCoinsReceived, notifyPaymentReview, notifySettledReferralCoins } from "./_email.js";

async function signReceiptUrl(supabaseUrl, receiptPath, expiresIn = 600) {
  if (!receiptPath) return null;
  try {
    const encodedPath = receiptPath
      .split("/")
      .map((seg) => encodeURIComponent(seg))
      .join("/");
    const res = await supabaseFetch(`/storage/v1/object/sign/receipts/${encodedPath}`, {
      method: "POST",
      body: JSON.stringify({ expiresIn }),
    });
    const signed = res?.signedURL || res?.signedUrl;
    if (!signed) return null;
    if (/^https?:\/\//i.test(signed)) return signed;
    return `${supabaseUrl}/storage/v1${signed.startsWith("/") ? "" : "/"}${signed}`;
  } catch (_) {
    return null;
  }
}

const POSTGREST_PAGE_SIZE = 1000;
const MAX_FALLBACK_PAGES = 100;

async function fetchPaginatedRows(basePath, pageSize = POSTGREST_PAGE_SIZE, maxPages = MAX_FALLBACK_PAGES) {
  const rows = [];
  const sep = basePath.includes("?") ? "&" : "?";
  for (let page = 0; page < maxPages; page += 1) {
    const offset = page * pageSize;
    const batch = await supabaseFetch(`${basePath}${sep}limit=${pageSize}&offset=${offset}`);
    if (!Array.isArray(batch) || batch.length === 0) break;
    rows.push(...batch);
    if (batch.length < pageSize) break;
  }
  return rows;
}

function isMissingRpcError(err) {
  if (!err) return false;
  if (err.status === 404) return true;
  const msg = String(err.message || "");
  return /PGRST202|Could not find the function|admin_financial_kpis/i.test(msg);
}

function buildFinancialKpis({
  windowDays,
  grossRevenueMyr,
  approvedPaymentsCount,
  totalUnits,
  tokenChargeCount,
  cogsUsdPerM,
  myrPerUsd,
  source,
}) {
  const safeRev = Math.max(0, Number(grossRevenueMyr) || 0);
  const safeUnits = Math.max(0, Number(totalUnits) || 0);
  const safeCogsRate = Number.isFinite(Number(cogsUsdPerM)) && Number(cogsUsdPerM) >= 0
    ? Number(cogsUsdPerM)
    : 0.5;
  const safeMyrPerUsd = Number.isFinite(Number(myrPerUsd)) && Number(myrPerUsd) > 0
    ? Number(myrPerUsd)
    : 4.45;

  const estCogsUsd = (safeUnits / 1_000_000) * safeCogsRate;
  const estCogsMyr = estCogsUsd * safeMyrPerUsd;
  const estGrossMarginPct =
    safeRev > 0
      ? ((safeRev - estCogsMyr) / safeRev) * 100
      : safeUnits > 0
        ? -100
        : 100;

  return {
    window_days: windowDays,
    gross_revenue_myr: Math.round(safeRev * 100) / 100,
    approved_payments_count: Math.max(0, Math.floor(Number(approvedPaymentsCount) || 0)),
    total_units_30d: Math.round(safeUnits),
    token_charge_count: Math.max(0, Math.floor(Number(tokenChargeCount) || 0)),
    est_cogs_usd: Math.round(estCogsUsd * 100) / 100,
    est_cogs_myr: Math.round(estCogsMyr * 100) / 100,
    est_gross_margin_pct: Math.round(estGrossMarginPct * 10) / 10,
    cogs_usd_per_million_units: safeCogsRate,
    myr_per_usd: safeMyrPerUsd,
    source,
  };
}

export async function fetchFinancialKpis(windowDays = 30) {
  try {
    const rpcResult = await supabaseFetch("/rest/v1/rpc/admin_financial_kpis", {
      method: "POST",
      body: JSON.stringify({ p_days: windowDays }),
    });
    const row = Array.isArray(rpcResult) ? rpcResult[0] : rpcResult;
    if (row && typeof row === "object") {
      return buildFinancialKpis({
        windowDays: Number(row.window_days ?? windowDays),
        grossRevenueMyr: row.gross_revenue_myr,
        approvedPaymentsCount: row.approved_payments_count,
        totalUnits: row.total_units ?? row.total_units_30d,
        tokenChargeCount: row.token_charge_count,
        cogsUsdPerM: row.cogs_usd_per_million_units,
        myrPerUsd: row.myr_per_usd,
        source: "rpc",
      });
    }
  } catch (err) {
    if (!isMissingRpcError(err)) {
      console.error("[admin:payments] admin_financial_kpis RPC failed, using paginated fallback:", err.message);
    }
  }

  const sinceIso = new Date(Date.now() - windowDays * 86400_000).toISOString();
  const encodedSince = encodeURIComponent(sinceIso);
  const revOrFilter = encodeURIComponent(`(decided_at.gte.${sinceIso},and(decided_at.is.null,created_at.gte.${sinceIso}))`);

  const [revRows, usageRows, settingsRows] = await Promise.all([
    fetchPaginatedRows(
      `/rest/v1/payment_requests?select=id,amount_myr,status,created_at,decided_at&status=in.(approved,converted)&or=${revOrFilter}&order=created_at.desc,id.desc`,
    ),
    fetchPaginatedRows(
      `/rest/v1/credit_ledger?select=id,unit_delta,wallet_delta,created_at&kind=eq.token_charge&created_at=gte.${encodedSince}&order=created_at.desc,id.desc`,
    ),
    supabaseFetch(
      "/rest/v1/app_settings?id=eq.1&select=cogs_usd_per_million_units,myr_per_usd",
    ).catch(() => []),
  ]);

  const cfgRow = Array.isArray(settingsRows) && settingsRows[0] ? settingsRows[0] : {};
  const grossRevenueMyr = revRows.reduce(
    (sum, r) => sum + Math.max(0, Number(r.amount_myr) || 0),
    0,
  );
  const totalUnits = usageRows.reduce((sum, r) => {
    const u = Number(r.unit_delta);
    const fallback = Number(r.wallet_delta);
    const val = Number.isFinite(u) && u !== 0 ? Math.abs(u) : Math.abs(fallback || 0);
    return sum + val;
  }, 0);

  return buildFinancialKpis({
    windowDays,
    grossRevenueMyr,
    approvedPaymentsCount: revRows.length,
    totalUnits,
    tokenChargeCount: usageRows.length,
    cogsUsdPerM: cfgRow.cogs_usd_per_million_units ?? 0.5,
    myrPerUsd: cfgRow.myr_per_usd ?? 4.45,
    source: "paginated_fallback",
  });
}

async function fetchUsersAndCreditsForIds(userIds) {
  const uniqueIds = Array.from(new Set(userIds.filter(Boolean)));
  const emailMap = new Map();
  const creditMap = new Map();
  if (uniqueIds.length === 0) return { emailMap, creditMap };

  const creditChunks = [];
  for (let i = 0; i < uniqueIds.length; i += 100) {
    const chunk = uniqueIds.slice(i, i + 100);
    const inList = chunk.map((id) => encodeURIComponent(id)).join(",");
    creditChunks.push(
      supabaseFetch(
        `/rest/v1/user_credits?select=user_id,plan,balance,wallet_credit,paid_until,pass_quota_remaining,quota_wallet,debt_units&user_id=in.(${inList})`,
      ).catch(() => []),
    );
  }

  const emailFetch = async () => {
    const concurrency = 10;
    for (let i = 0; i < uniqueIds.length; i += concurrency) {
      const batch = uniqueIds.slice(i, i + concurrency);
      const results = await Promise.all(
        batch.map((uid) =>
          supabaseFetch(`/auth/v1/admin/users/${encodeURIComponent(uid)}`)
            .then((u) => [uid, u?.email || "(no email)"])
            .catch(() => [uid, null]),
        ),
      );
      for (const [uid, email] of results) {
        if (email) emailMap.set(uid, email);
      }
    }
  };

  const [creditBatches] = await Promise.all([Promise.all(creditChunks), emailFetch()]);
  for (const batch of creditBatches) {
    for (const c of Array.isArray(batch) ? batch : []) {
      creditMap.set(c.user_id, c);
    }
  }

  return { emailMap, creditMap };
}

export default async function handler(req, res) {
  try {
    if (!(await requireAdminAuth(req, res))) return;
    const { url: supabaseUrl } = getSupabaseConfig();

    if (req.method === "GET") {
      const [pendingReqs, decidedReqs, financialKpis] = await Promise.all([
        supabaseFetch(
          "/rest/v1/payment_requests?select=*&status=eq.pending&order=created_at.asc&limit=200",
        ),
        supabaseFetch(
          "/rest/v1/payment_requests?select=*&status=neq.pending&order=created_at.desc&limit=60",
        ),
        fetchFinancialKpis(30),
      ]);

      const pending = Array.isArray(pendingReqs) ? pendingReqs : [];
      const decided = Array.isArray(decidedReqs) ? decidedReqs : [];
      const ordered = [...pending, ...decided];

      const { emailMap, creditMap } = await fetchUsersAndCreditsForIds(
        ordered.map((r) => r.user_id),
      );

      const enriched = await Promise.all(
        ordered.map(async (r, idx) => {
          const c = creditMap.get(r.user_id);
          const receiptUrl =
            r.status === "pending" || idx < 20
              ? await signReceiptUrl(supabaseUrl, r.receipt_path, 600)
              : null;
          return {
            ...r,
            user_email: emailMap.get(r.user_id) || r.user_id,
            user_balance: c ? Number(c.balance) : 0,
            user_wallet_credit: c ? Number(c.wallet_credit || 0) : 0,
            user_paid_until: c?.paid_until || null,
            receipt_url: receiptUrl,
          };
        }),
      );

      return sendJson(res, 200, {
        pending_count: pending.length,
        requests: enriched,
        financial_kpis: financialKpis,
      });
    }

    if (req.method === "POST") {
      const body = await readBody(req);
      if (body.action === "simulate_webhook") {
        const amountNum = Number(body.amount);
        if (!Number.isFinite(amountNum) || amountNum < 0) {
          return sendJson(res, 400, { error: "Valid non-negative amount is required" });
        }
        const currency = String(body.currency || "MYR").trim().toUpperCase() || "MYR";
        const supporterEmail = String(body.supporter_email || "").trim();
        const message = String(body.message || "").trim();
        const externalId =
          String(body.external_id || "").trim() ||
          `SIM-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
        const codeMatch = message.match(/\b(OM-[A-Z0-9]{6})\b/i);
        const intentCode = codeMatch ? codeMatch[1].toUpperCase() : null;

        const result = await supabaseFetch("/rest/v1/rpc/process_sociabuzz_webhook", {
          method: "POST",
          body: JSON.stringify({
            p_external_id: externalId,
            p_amount: amountNum,
            p_currency: currency,
            p_supporter_name: "Admin Simulator",
            p_supporter_email: supporterEmail,
            p_message: message,
            p_intent_code: intentCode,
            p_raw_payload: {
              simulated: true,
              id: externalId,
              amount_raw: amountNum,
              currency,
              email_supporter: supporterEmail,
              message,
            },
          }),
        });

        if (result?.status === "auto_approved" && result?.user_id) {
          const isWalletTopup = result.plan_id === "wallet-topup";
          let creditGranted = 0;
          try {
            if (result.payment_request_id) {
              const reqRows = await supabaseFetch(
                `/rest/v1/payment_requests?id=eq.${encodeURIComponent(result.payment_request_id)}&select=credit_granted`,
              );
              const reqRow = Array.isArray(reqRows) ? reqRows[0] : reqRows;
              if (reqRow && typeof reqRow.credit_granted === "number") {
                creditGranted = Math.max(0, Math.floor(reqRow.credit_granted));
              }
            }
          } catch {
            // non-fatal
          }
          if (!isWalletTopup && creditGranted > 0) {
            await notifyCoinsReceived({
              userId: String(result.user_id),
              coins: creditGranted,
              source: "SociaBuzz Payment Bonus",
              reference: externalId,
              note: `Simulated SociaBuzz payment (${currency} ${amountNum}) verified.`,
              paidUntil: result.paid_until || null,
            });
          }
          if (!isWalletTopup) {
            await notifySettledReferralCoins(String(result.user_id));
          }
        }

        return sendJson(res, 200, { ok: true, external_id: externalId, result });
      }

      if (body.action !== "review") {
        return sendJson(res, 400, { error: "Unknown action" });
      }
      const id = String(body.id || "").trim();
      const decision = String(body.decision || "").trim();
      if (!id || !["approved", "rejected", "converted"].includes(decision)) {
        return sendJson(res, 400, { error: "id and decision (approved|rejected|converted) are required" });
      }

      const creditRaw = body.credit_granted;
      const credit =
        creditRaw !== undefined && creditRaw !== null && creditRaw !== ""
          ? Math.min(100000, Math.max(0, Math.floor(Number(creditRaw) || 0)))
          : null;

      const overridePlanRaw = String(body.override_plan_id || "").trim();
      const overridePlan = ["pass-15", "pass-30", "ultra-30", "wallet-topup"].includes(overridePlanRaw)
        ? overridePlanRaw
        : null;

      const result = await supabaseFetch("/rest/v1/rpc/review_payment_request", {
        method: "POST",
        body: JSON.stringify({
          p_id: id,
          p_decision: decision,
          p_note: String(body.decision_note || "").trim().slice(0, 500),
          p_credit: credit,
          p_decided_by: "admin-panel",
          p_override_plan_id: overridePlan,
        }),
      });

      const reqRow = result?.request;
      if (reqRow?.user_id) {
        await notifyPaymentReview({
          userId: reqRow.user_id,
          decision,
          planId: reqRow.plan_id,
          reference: reqRow.reference,
          paidUntil: result?.paid_until || null,
          creditGranted: result?.credit_granted || 0,
          unitsGranted: result?.units_granted || 0,
          decisionNote: reqRow.decision_note || "",
        });
        if (decision === "approved" && reqRow.plan_id !== "wallet-topup") {
          await notifySettledReferralCoins(reqRow.user_id);
        }
      }

      return sendJson(res, 200, { ok: true, result });
    }

    return sendJson(res, 405, { error: "Method not allowed" });
  } catch (err) {
    return sendJson(res, err.status || 500, { error: err.message || "Internal server error" });
  }
}
