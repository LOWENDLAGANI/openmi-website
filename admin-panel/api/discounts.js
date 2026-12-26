import { readBody, requireAdminAuth, sendJson, supabaseFetch } from "./_supabase.js";

const ALLOWED_PLANS = ["pass-15", "pass-30", "ultra-30"];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_USERS_PER_DISCOUNT = 5000;

function cleanUuidList(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const id = String(item || "").trim().toLowerCase();
    if (!UUID_RE.test(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= MAX_USERS_PER_DISCOUNT) break;
  }
  return out;
}

function cleanPlanIds(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const plan = String(item || "").trim();
    if (!ALLOWED_PLANS.includes(plan) || seen.has(plan)) continue;
    seen.add(plan);
    out.push(plan);
  }
  return out;
}

function parseExpiresAt(raw) {
  if (raw === null || raw === undefined || String(raw).trim() === "") {
    return { ok: true, value: null };
  }
  const parsed = Date.parse(String(raw));
  if (!Number.isFinite(parsed)) {
    return { ok: false, error: "Invalid expires_at date/time." };
  }
  return { ok: true, value: new Date(parsed).toISOString() };
}

/**
 * Validates and normalizes discount fields from a request body.
 * `partial` keeps undefined fields out so PATCH-style updates stay explicit.
 */
function normalizeDiscountInput(body, { partial = false } = {}) {
  const out = {};

  if (!partial || body.name !== undefined) {
    const name = String(body.name ?? "").trim().slice(0, 120);
    if (!name) return { ok: false, error: "Discount name is required." };
    out.name = name;
  }

  if (!partial || body.percent !== undefined) {
    const percent = Number(body.percent);
    const rounded = Math.round(percent * 100) / 100;
    if (!Number.isFinite(percent) || rounded <= 0 || rounded >= 100) {
      return { ok: false, error: "Percent must be between 1 and 99.99." };
    }
    out.percent = rounded;
  }

  if (!partial || body.is_global !== undefined) {
    out.is_global = Boolean(body.is_global);
  }

  if (!partial || body.first_purchase_only !== undefined) {
    out.first_purchase_only = Boolean(body.first_purchase_only);
  }

  if (!partial || body.plan_ids !== undefined) {
    const planIds = cleanPlanIds(body.plan_ids);
    if (planIds.length === 0) {
      return { ok: false, error: "Select at least one eligible plan." };
    }
    out.plan_ids = planIds;
  }

  if (!partial || body.expires_at !== undefined) {
    const expires = parseExpiresAt(body.expires_at);
    if (!expires.ok) return expires;
    out.expires_at = expires.value;
  }

  if (!partial || body.active !== undefined) {
    out.active = body.active === undefined ? true : Boolean(body.active);
  }

  if (!partial || body.user_ids !== undefined) {
    const userIds = cleanUuidList(body.user_ids);
    const isGlobal = out.is_global ?? Boolean(body.is_global);
    if (!isGlobal && userIds.length === 0) {
      return { ok: false, error: "Select at least one user, or make the discount global." };
    }
    out.user_ids = isGlobal ? [] : userIds;
  }

  return { ok: true, value: out };
}

async function fetchDiscountsWithUsers() {
  const [rows, links] = await Promise.all([
    supabaseFetch("/rest/v1/discounts?select=*&order=created_at.desc&limit=200"),
    supabaseFetch("/rest/v1/discount_users?select=discount_id,user_id&limit=10000").catch(() => []),
  ]);
  const usersByDiscount = new Map();
  for (const link of Array.isArray(links) ? links : []) {
    if (!link?.discount_id || !link?.user_id) continue;
    const list = usersByDiscount.get(link.discount_id) || [];
    list.push(link.user_id);
    usersByDiscount.set(link.discount_id, list);
  }
  return (Array.isArray(rows) ? rows : []).map((row) => ({
    ...row,
    user_ids: usersByDiscount.get(row.id) || [],
  }));
}

async function replaceDiscountUsers(discountId, userIds) {
  await supabaseFetch(`/rest/v1/discount_users?discount_id=eq.${encodeURIComponent(discountId)}`, {
    method: "DELETE",
  });
  if (!Array.isArray(userIds) || userIds.length === 0) return;
  const rows = userIds.map((userId) => ({ discount_id: discountId, user_id: userId }));
  await supabaseFetch("/rest/v1/discount_users", {
    method: "POST",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify(rows),
  });
}

export default async function handler(req, res) {
  try {
    if (!(await requireAdminAuth(req, res))) return;

    if (req.method === "GET") {
      const discounts = await fetchDiscountsWithUsers();
      return sendJson(res, 200, { discounts });
    }

    if (req.method === "POST") {
      const body = await readBody(req);
      const action = String(body.action || "create").trim();

      if (action === "create") {
        const parsed = normalizeDiscountInput(body);
        if (!parsed.ok) return sendJson(res, 400, { error: parsed.error });
        const { user_ids: userIds, ...row } = parsed.value;
        const now = new Date().toISOString();
        const inserted = await supabaseFetch("/rest/v1/discounts", {
          method: "POST",
          headers: { Prefer: "return=representation" },
          body: JSON.stringify({ ...row, updated_at: now }),
        });
        const created = Array.isArray(inserted) ? inserted[0] : inserted;
        if (!created?.id) {
          return sendJson(res, 500, { error: "Discount was created but no row was returned." });
        }
        if (!row.is_global && userIds.length > 0) {
          try {
            await replaceDiscountUsers(created.id, userIds);
          } catch (err) {
            // Roll back the discount row so we never leave a half-created "specific users" rule.
            await supabaseFetch(`/rest/v1/discounts?id=eq.${encodeURIComponent(created.id)}`, {
              method: "DELETE",
            }).catch(() => {});
            throw err;
          }
        }
        return sendJson(res, 200, { ok: true, discount: { ...created, user_ids: row.is_global ? [] : userIds } });
      }

      if (action === "update") {
        const id = String(body.id || "").trim().toLowerCase();
        if (!UUID_RE.test(id)) return sendJson(res, 400, { error: "Valid discount id is required." });
        const parsed = normalizeDiscountInput(body, { partial: true });
        if (!parsed.ok) return sendJson(res, 400, { error: parsed.error });

        const existingRows = await supabaseFetch(
          `/rest/v1/discounts?id=eq.${encodeURIComponent(id)}&select=id,is_global`,
        );
        const existing = Array.isArray(existingRows) ? existingRows[0] : null;
        if (!existing) return sendJson(res, 404, { error: "Discount not found." });

        const { user_ids: userIds, ...patch } = parsed.value;
        const nextIsGlobal = patch.is_global ?? Boolean(existing.is_global);

        // If the payload switches to global without an explicit user list, clear assignments.
        if (nextIsGlobal && userIds === undefined && patch.is_global === true) {
          parsed.value.user_ids = [];
        }

        if (!nextIsGlobal) {
          const hasUserUpdate = userIds !== undefined;
          if (!hasUserUpdate) {
            const currentLinks = await supabaseFetch(
              `/rest/v1/discount_users?discount_id=eq.${encodeURIComponent(id)}&select=user_id&limit=1`,
            );
            if (!Array.isArray(currentLinks) || currentLinks.length === 0) {
              return sendJson(res, 400, {
                error: "Select at least one user, or make the discount global.",
              });
            }
          } else if (userIds.length === 0) {
            return sendJson(res, 400, {
              error: "Select at least one user, or make the discount global.",
            });
          }
        }

        const updated = await supabaseFetch(`/rest/v1/discounts?id=eq.${encodeURIComponent(id)}`, {
          method: "PATCH",
          headers: { Prefer: "return=representation" },
          body: JSON.stringify({ ...patch, updated_at: new Date().toISOString() }),
        });
        const updatedRow = Array.isArray(updated) ? updated[0] : updated;

        const finalUserIds = parsed.value.user_ids;
        if (finalUserIds !== undefined) {
          await replaceDiscountUsers(id, nextIsGlobal ? [] : finalUserIds);
        }

        return sendJson(res, 200, {
          ok: true,
          discount: { ...(updatedRow || existing), user_ids: nextIsGlobal ? [] : finalUserIds || [] },
        });
      }

      if (action === "toggle") {
        const id = String(body.id || "").trim().toLowerCase();
        if (!UUID_RE.test(id)) return sendJson(res, 400, { error: "Valid discount id is required." });
        const active = Boolean(body.active);
        await supabaseFetch(`/rest/v1/discounts?id=eq.${encodeURIComponent(id)}`, {
          method: "PATCH",
          body: JSON.stringify({ active, updated_at: new Date().toISOString() }),
        });
        return sendJson(res, 200, { ok: true, id, active });
      }

      if (action === "delete") {
        const id = String(body.id || "").trim().toLowerCase();
        if (!UUID_RE.test(id)) return sendJson(res, 400, { error: "Valid discount id is required." });
        await supabaseFetch(`/rest/v1/discounts?id=eq.${encodeURIComponent(id)}`, {
          method: "DELETE",
        });
        return sendJson(res, 200, { ok: true, id, deleted: true });
      }

      return sendJson(res, 400, { error: "Unknown action" });
    }

    return sendJson(res, 405, { error: "Method not allowed" });
  } catch (err) {
    return sendJson(res, err.status || 500, { error: err.message || "Internal server error" });
  }
}
