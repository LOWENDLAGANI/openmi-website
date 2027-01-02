const $ = (id) => document.getElementById(id);

let state = {
  settings: null,
  models: [],
  chat_models: [],
  users: [],
  payments: [],
  paymentsPendingCount: 0,
  discounts: [],
  discountsError: "",
  errorReports: [],
  devices: [],
  waitlist: [],
  sponsors: [],
  ui: {
    activeView: "overview",
    activeDrawerUserId: null,
    usersPage: 1,
    usersPageSize: 25,
    paymentsPage: 1,
    paymentsPageSize: 20,
    waitlistPage: 1,
    waitlistPageSize: 25,
    errorReportsPage: 1,
    errorReportsPageSize: 20,
    devicesPage: 1,
    devicesPageSize: 20,
  },
};

const VIEW_META = {
  overview: {
    title: "Overview & Analytics",
    sub: "Live operational health, 30-day revenue, multi-platform telemetry, and top power users.",
  },
  users: {
    title: "Users & Passes",
    sub: "Search, filter, sort, and inspect accounts without endless scrolling.",
  },
  abuse: {
    title: "Anti-Abuse & Multi-Account Monitor",
    sub: "Detect same-device and same-network mass signups, signup spikes, and blocked starter claims.",
  },
  billing: {
    title: "Payment Receipts",
    sub: "Review SociaBuzz receipts, credit Wallet Coins, and test webhook flows.",
  },
  growth: {
    title: "Discounts & Giveaway Codes",
    sub: "Manage percentage discounts and redeemable reward codes.",
  },
  sponsors: {
    title: "Sponsors & Ads",
    sub: "Approve advertiser submissions, edit copy, and manage House Promos.",
  },
  refills: {
    title: "Free Refill Tracker",
    sub: "Ad-supported free token refills: daily totals, who claimed, platforms, and shared-network flags.",
  },
  proxy: {
    title: "API Keys & Credits",
    sub: "Approve SociaBuzz top-ups (USD), manage curated API models, and monitor key usage logs.",
  },
  models: {
    title: "Models & Free Pool",
    sub: "Configure model catalog, fallbacks, multipliers, and the live Free Pool meter.",
  },
  settings: {
    title: "Provider & Settings",
    sub: "Global LLM provider, quota bundles, rate limits, priority queue, checkout, and version gates.",
  },
  communications: {
    title: "Broadcast & Waitlist",
    sub: "Send Resend email broadcasts with click-to-claim compensation and manage the Windows waitlist.",
  },
  system: {
    title: "Errors & System Health",
    sub: "Inspect user error reports, run live dependency diagnostics, and manage device pairing codes.",
  },
};

function updateSidebarBadge(id, count, { alertWhenPositive = false, hideWhenZero = false } = {}) {
  const el = $(id);
  if (!el) return;
  const n = Number(count) || 0;
  el.textContent = n.toLocaleString("en-US");
  el.classList.toggle("hidden", hideWhenZero && n <= 0);
  el.classList.toggle("is-alert", alertWhenPositive && n > 0);
}

function closeMobileSidebar() {
  $("app-sidebar")?.classList.remove("is-open");
  $("sidebar-backdrop")?.classList.add("hidden");
  $("sidebar-toggle-btn")?.setAttribute("aria-expanded", "false");
}

function switchView(viewId, { pushHash = true } = {}) {
  const target = VIEW_META[viewId] ? viewId : "overview";
  state.ui.activeView = target;

  document.querySelectorAll("[data-view]").forEach((el) => {
    el.classList.toggle("hidden", el.getAttribute("data-view") !== target);
  });

  document.querySelectorAll("[data-nav-view]").forEach((btn) => {
    const active = btn.getAttribute("data-nav-view") === target;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-current", active ? "page" : "false");
  });

  const meta = VIEW_META[target];
  if ($("view-title")) $("view-title").textContent = meta.title;
  if ($("view-sub")) $("view-sub").textContent = meta.sub;

  try {
    localStorage.setItem("openmi_admin_view", target);
  } catch {
    // Ignore storage errors in private mode
  }
  if (pushHash && window.location.hash !== `#${target}`) {
    history.replaceState(null, "", `#${target}`);
  }
  closeMobileSidebar();
  window.scrollTo({ top: 0, behavior: "instant" });
  if (target === "refills") loadRefillTracker();
}

function buildPageRange(current, totalPages) {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  const pages = [1];
  const left = Math.max(2, current - 1);
  const right = Math.min(totalPages - 1, current + 1);
  if (left > 2) pages.push("…");
  for (let p = left; p <= right; p += 1) pages.push(p);
  if (right < totalPages - 1) pages.push("…");
  pages.push(totalPages);
  return pages;
}

function renderPaginationBar(containerId, { page, pageSize, total, itemLabel = "items", onPageChange }) {
  const container = $(containerId);
  if (!container) return;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  if (total === 0) {
    container.classList.add("hidden");
    container.innerHTML = "";
    return;
  }

  container.classList.remove("hidden");
  const start = (page - 1) * pageSize + 1;
  const end = Math.min(total, page * pageSize);

  const info = document.createElement("div");
  info.className = "pagination-info";
  info.innerHTML = `Showing <strong class="mono">${start.toLocaleString("en-US")}–${end.toLocaleString("en-US")}</strong> of <strong class="mono">${total.toLocaleString("en-US")}</strong> ${escapeHtml(itemLabel)}`;

  const controls = document.createElement("div");
  controls.className = "pagination-controls";

  if (totalPages > 1) {
    const prevBtn = document.createElement("button");
    prevBtn.type = "button";
    prevBtn.className = "page-btn";
    prevBtn.textContent = "← Prev";
    prevBtn.disabled = page <= 1;
    prevBtn.addEventListener("click", () => onPageChange(page - 1));
    controls.appendChild(prevBtn);

    for (const token of buildPageRange(page, totalPages)) {
      if (token === "…") {
        const span = document.createElement("span");
        span.className = "page-ellipsis";
        span.textContent = "…";
        controls.appendChild(span);
      } else {
        const pBtn = document.createElement("button");
        pBtn.type = "button";
        pBtn.className = `page-btn${token === page ? " is-active" : ""}`;
        pBtn.textContent = String(token);
        pBtn.setAttribute("aria-label", `Page ${token}`);
        if (token === page) pBtn.setAttribute("aria-current", "page");
        pBtn.addEventListener("click", () => onPageChange(token));
        controls.appendChild(pBtn);
      }
    }

    const nextBtn = document.createElement("button");
    nextBtn.type = "button";
    nextBtn.className = "page-btn";
    nextBtn.textContent = "Next →";
    nextBtn.disabled = page >= totalPages;
    nextBtn.addEventListener("click", () => onPageChange(page + 1));
    controls.appendChild(nextBtn);
  }

  container.replaceChildren(info, controls);
}

let discountSelectedUsers = new Map();
let discountEditingId = null;

let toastTimer = null;
function showToast(msg, isError = false) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.toggle("is-error", isError);
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 3200);
}

function setGlobalError(msg) {
  const el = $("global-error");
  if (!msg) {
    el.classList.add("hidden");
    el.textContent = "";
  } else {
    el.textContent = msg;
    el.classList.remove("hidden");
  }
}

function showAuthGate(message = "") {
  $("app-topbar").classList.add("hidden");
  $("app-main").classList.add("hidden");
  $("auth-gate").classList.remove("hidden");
  const errEl = $("auth-error");
  if (message) {
    errEl.textContent = message;
    errEl.classList.remove("hidden");
  } else {
    errEl.textContent = "";
    errEl.classList.add("hidden");
  }
  const input = $("auth-passphrase");
  if (input) input.focus();
}

function showConsole() {
  $("auth-gate").classList.add("hidden");
  $("app-topbar").classList.remove("hidden");
  $("app-main").classList.remove("hidden");
}

async function api(path, options = {}) {
  const resp = await fetch(path, {
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  const data = await resp.json().catch(() => ({}));
  if (resp.status === 401 && path !== "/api/auth") {
    showAuthGate("Session locked or expired. Enter passphrase to continue.");
    throw new Error(data.error || "Unauthorized");
  }
  if (!resp.ok) {
    throw new Error(data.error || `HTTP ${resp.status}`);
  }
  return data;
}

function fmtShortDate(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function fmtMinsLeft(iso) {
  if (!iso) return "";
  const ms = Date.parse(iso) - Date.now();
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const mins = Math.ceil(ms / 60000);
  return `${mins}m left`;
}

function renderSettings(s) {
  state.settings = s;
  const hydrateModelCatalog = (rawList, existingList) => {
    const openIds = new Set((existingList || []).filter((m) => m._fallbacksOpen && m.id).map((m) => m.id));
    return (rawList || []).map((m) => ({
      ...m,
      token_multiplier: typeof m.token_multiplier === "number" && Number.isFinite(m.token_multiplier) ? m.token_multiplier : 1,
      paid_only: Boolean(m.ultra_only) || Boolean(m.paid_only),
      ultra_only: Boolean(m.ultra_only),
      free_unlimited: Boolean(m.free_unlimited),
      secret_daily_token_limit: Number.isFinite(Number(m.secret_daily_token_limit)) && Number(m.secret_daily_token_limit) > 0 ? Math.floor(Number(m.secret_daily_token_limit)) : 0,
      secret_daily_request_limit: Number.isFinite(Number(m.secret_daily_request_limit)) && Number(m.secret_daily_request_limit) > 0 ? Math.floor(Number(m.secret_daily_request_limit)) : 0,
      fallbacks: (Array.isArray(m.fallbacks) ? m.fallbacks : []).slice(0, 10).map((fb, fbIdx) => ({
        ...fb,
        api_key: "",
        _orig_idx: fbIdx,
      })),
      free_pool_models: (Array.isArray(m.free_pool_models) ? m.free_pool_models : []).slice(0, 20).map((item) => ({
        id: typeof item === "string" ? item : String(item?.id || ""),
        label: typeof item === "object" && item ? String(item.label || "") : "",
        active: typeof item === "object" && item ? Boolean(item.active) : false,
        note: typeof item === "object" && item ? String(item.note || "") : "",
      })),
      _fallbacksOpen: openIds.has(m.id),
    }));
  };
  state.models = hydrateModelCatalog(s.models, state.models);
  state.chat_models = hydrateModelCatalog(s.chat_models, state.chat_models);

  $("project-url").textContent = s.supabase_url || "Supabase";

  const toggle = $("ai-enabled-toggle");
  const wrap = $("status-switch-wrap");
  const label = $("ai-status-label");
  toggle.checked = Boolean(s.ai_enabled);
  wrap.classList.toggle("is-online", Boolean(s.ai_enabled));
  wrap.classList.toggle("is-paused", !s.ai_enabled);
  label.textContent = s.ai_enabled ? "AI Online" : "AI Paused";

  const captchaEnabled = s.captcha_enabled !== false;
  const captchaToggle = $("captcha-enabled-toggle");
  const captchaWrap = $("captcha-switch-wrap");
  const captchaLabel = $("captcha-status-label");
  if (captchaToggle && captchaWrap && captchaLabel) {
    captchaToggle.checked = captchaEnabled;
    captchaWrap.classList.toggle("is-online", captchaEnabled);
    captchaWrap.classList.toggle("is-paused", !captchaEnabled);
    captchaLabel.textContent = captchaEnabled ? "CAPTCHA On" : "CAPTCHA Off";
  }
  const captchaBanner = $("captcha-disabled-banner");
  if (captchaBanner) {
    captchaBanner.classList.toggle("hidden", captchaEnabled);
  }

  $("metric-ai").textContent = s.ai_enabled ? "Online" : "Paused";
  $("metric-ai").style.color = s.ai_enabled ? "var(--ok)" : "var(--danger)";
  $("metric-key").textContent = s.has_api_key ? s.llm_api_key_masked : "Not set (env fallback)";

  $("llm-base-url").value = s.llm_base_url || "";
  $("llm-default-model").value = s.llm_default_model || "";
  const starterQuota = s.free_starter_quota ?? 2000000;
  $("free-starter-quota").value = starterQuota;
  const freePlanOpt = document.querySelector('#new-user-plan option[value="free"]');
  if (freePlanOpt) {
    const label = starterQuota >= 1_000_000
      ? `${+(starterQuota / 1_000_000).toFixed(1)}M`
      : starterQuota.toLocaleString();
    freePlanOpt.textContent = `free (${label} starter)`;
  }
  $("pass-15-quota").value = s.pass_15_quota ?? 25000000;
  $("pass-30-quota").value = s.pass_30_quota ?? 50000000;
  $("ultra-30-quota").value = s.ultra_30_quota ?? 200000000;
  $("coin-quota-units").value = s.coin_quota_units ?? 1000000;
  $("default-token-multiplier").value = s.default_token_multiplier ?? 1.0;
  $("free-rpm").value = s.free_rpm ?? 30;
  $("paid-rpm").value = s.paid_rpm ?? 60;
  $("free-burst-10s").value = s.free_burst_10s ?? 10;
  $("paid-burst-10s").value = s.paid_burst_10s ?? 20;
  $("free-tpm").value = s.free_tpm ?? 400000;
  $("paid-tpm").value = s.paid_tpm ?? 1000000;
  $("free-max-concurrency").value = s.free_max_concurrency ?? 3;
  $("paid-max-concurrency").value = s.paid_max_concurrency ?? 6;
  $("free-max-input-tokens").value = s.free_max_input_tokens ?? 100000;
  $("paid-max-input-tokens").value = s.paid_max_input_tokens ?? 180000;
  $("free-max-output-tokens").value = s.free_max_output_tokens ?? 8192;
  $("paid-max-output-tokens").value = s.paid_max_output_tokens ?? 16384;
  $("free-thinking-enabled").checked = s.free_thinking_enabled !== false;
  $("paid-thinking-enabled").checked = s.paid_thinking_enabled !== false;
  $("ultra-thinking-enabled").checked = s.ultra_thinking_enabled !== false;
  $("ip-chat-rpm").value = s.ip_chat_rpm ?? 90;
  $("global-chat-rpm").value = s.global_chat_rpm ?? 600;
  $("global-daily-token-limit").value = s.global_daily_token_limit ?? 20000000;
  $("queue-enabled").checked = s.queue_enabled !== false;
  $("queue-default-concurrency").value = s.queue_default_provider_concurrency ?? 25;
  $("queue-free-reserved-pct").value = s.queue_free_reserved_pct ?? 20;
  $("queue-sse-wait-secs").value = s.queue_sse_wait_secs ?? 25;
  $("queue-max-depth").value = s.queue_max_depth ?? 250;
  const overridesObj =
    s.queue_provider_overrides && typeof s.queue_provider_overrides === "object"
      ? s.queue_provider_overrides
      : {};
  $("queue-provider-overrides").value =
    Object.keys(overridesObj).length > 0 ? JSON.stringify(overridesObj) : "";
  $("payment-link").value = s.payment_link || "https://sociabuzz.com/minetallestmc/tribe";
  $("topup-paused").checked = Boolean(s.topup_paused);
  $("paygate-enabled").checked = Boolean(s.paygate_enabled);
  $("referral-enabled").checked = s.referral_enabled !== false;
  $("referral-inviter-coins").value = s.referral_inviter_coins ?? 3;
  $("referral-invitee-coins").value = s.referral_invitee_coins ?? 3;
  $("pass-15-coin-cost").value = s.pass_15_coin_cost ?? 15;
  $("pass-30-coin-cost").value = s.pass_30_coin_cost ?? 29;
  $("min-android-version").value = s.min_app_version || "";
  $("android-force-update").checked = Boolean(s.force_update);
  $("min-cli-version").value = s.min_cli_version || "";
  $("cli-force-update").checked = Boolean(s.cli_force_update);
  $("min-desktop-version").value = s.min_desktop_version || "";
  $("desktop-force-update").checked = Boolean(s.desktop_force_update);
  $("version-block-message").value = s.version_block_message || "";
  $("llm-api-key").value = "";
  $("current-key-hint").textContent = s.has_api_key
    ? `Stored: ${s.llm_api_key_masked}`
    : "No DB key stored (falls back to Supabase secret)";

  renderFreePoolMeter(s);
  renderModels();
  renderChatModels();
}

function renderPayments(requests = state.payments, pendingCount = state.paymentsPendingCount) {
  state.payments = requests || [];
  state.paymentsPendingCount = pendingCount ?? 0;
  $("metric-pending").textContent = String(state.paymentsPendingCount);
  $("metric-pending").style.color = state.paymentsPendingCount > 0 ? "var(--danger)" : "var(--ok)";
  updateSidebarBadge("nav-badge-payments", state.paymentsPendingCount, {
    alertWhenPositive: true,
    hideWhenZero: true,
  });

  const tbody = $("payments-tbody");
  if (!tbody) return;
  const q = ($("payments-search")?.value || "").trim().toLowerCase();
  const statusFilter = ($("payments-status-filter")?.value || "all").trim().toLowerCase();

  const filtered = state.payments.filter((r) => {
    if (statusFilter !== "all" && String(r.status || "").toLowerCase() !== statusFilter) return false;
    if (!q) return true;
    return (
      String(r.user_email || "").toLowerCase().includes(q) ||
      String(r.reference || "").toLowerCase().includes(q) ||
      String(r.intent_code || "").toLowerCase().includes(q) ||
      String(r.plan_id || "").toLowerCase().includes(q)
    );
  });

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" class="empty-cell">${
      state.payments.length === 0 ? "No payment receipts submitted yet." : "No matching payment receipts."
    }</td></tr>`;
    renderPaginationBar("payments-pagination", {
      page: 1,
      pageSize: state.ui.paymentsPageSize,
      total: 0,
      itemLabel: "receipts",
      onPageChange: () => {},
    });
    return;
  }

  const pageSize = state.ui.paymentsPageSize;
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  if (state.ui.paymentsPage > totalPages) state.ui.paymentsPage = totalPages;
  if (state.ui.paymentsPage < 1) state.ui.paymentsPage = 1;
  const startIdx = (state.ui.paymentsPage - 1) * pageSize;
  const pageItems = filtered.slice(startIdx, startIdx + pageSize);

  tbody.innerHTML = "";
  for (const r of pageItems) {
    const isWalletTopup = r.plan_id === "wallet-topup";
    const defaultCredit = isWalletTopup
      ? Math.max(1, Math.floor(Number(r.amount_myr) || 0))
      : r.plan_id === "pass-30"
        ? 3
        : 2;
    const badgeClass =
      r.status === "approved" || r.status === "converted"
        ? "badge-active"
        : r.status === "rejected"
          ? "badge-banned"
          : "badge-zero";
    const statusLabel =
      r.status === "converted"
        ? `converted (+${r.credit_granted || 0} coins)`
        : r.status;
    const receiptLink = r.receipt_url
      ? `<a href="${escapeAttr(r.receipt_url)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm btn-ghost">Open Receipt ↗</a>`
      : r.source === "sociabuzz_webhook"
        ? `<span class="badge badge-active">SociaBuzz Webhook</span>`
        : `<span class="hint">Expired link</span>`;

    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>
        <div class="user-email">${escapeHtml(r.user_email)}</div>
        <div class="user-id">Bal: ${r.user_balance}d + ${r.user_wallet_credit}w${r.user_paid_until ? ` · Paid until ${fmtShortDate(r.user_paid_until)}` : ""}</div>
      </td>
      <td>
        <div><strong>${escapeHtml(r.plan_id)}</strong> · <span class="mono">RM ${Number(r.amount_myr).toFixed(2)}</span></div>
        <div class="hint">${fmtShortDate(r.created_at)}${r.intent_code ? ` · <span class="mono">${escapeHtml(r.intent_code)}</span>` : ""}</div>
      </td>
      <td>
        <div class="mono">${escapeHtml(r.reference)}</div>
        ${r.note ? `<div class="hint">${escapeHtml(r.note)}</div>` : ""}
        <div style="margin-top:4px;">${receiptLink}</div>
      </td>
      <td>
        <span class="badge ${badgeClass}">${escapeHtml(statusLabel)}</span>
        ${r.decision_note ? `<div class="hint">${escapeHtml(r.decision_note)}</div>` : ""}
      </td>
      <td class="col-actions">
        ${
          r.status === "pending"
            ? `<div style="display:flex;flex-direction:column;gap:6px;min-width:220px;">
                 <div style="display:flex;gap:6px;align-items:center;">
                   <input type="number" min="0" max="100000" step="1" class="input mono" style="width:74px;" data-credit value="${defaultCredit}" title="Coins to credit" />
                   <input type="text" class="input" style="flex:1;" data-note placeholder="Note (optional)" />
                 </div>
                 <div class="row-actions" style="flex-wrap:wrap;">
                   ${isWalletTopup ? "" : `<button type="button" class="btn btn-sm btn-primary" data-approve>Approve</button>`}
                   ${r.plan_id === "pass-30" ? `<button type="button" class="btn btn-sm btn-ghost" data-approve-15 title="Downgrade underpaid pass-30 and grant 15-day pass (+2 coins)">Approve as 15d</button>` : ""}
                   <button type="button" class="btn btn-sm btn-ghost" data-convert title="Credit exact coins into user's wallet without activating a pass">${isWalletTopup ? "Credit Coins" : "Convert to Coins"}</button>
                   <button type="button" class="btn btn-sm btn-danger-ghost" data-reject>Reject</button>
                 </div>
               </div>`
            : `<span class="hint">${r.credit_granted ? `+${r.credit_granted} wallet coins` : "—"}</span>`
        }
      </td>
    `;

    if (r.status === "pending") {
      const creditInput = tr.querySelector("[data-credit]");
      const noteInput = tr.querySelector("[data-note]");
      const approveBtn = tr.querySelector("[data-approve]");
      const approve15Btn = tr.querySelector("[data-approve-15]");
      const convertBtn = tr.querySelector("[data-convert]");
      const rejectBtn = tr.querySelector("[data-reject]");

      const handleDecision = async (decision, btn, overridePlanId = null) => {
        const coins = overridePlanId === "pass-15" ? 2 : Math.floor(Number(creditInput.value) || 0);
        if (decision === "converted" && coins <= 0) {
          showToast("Enter a positive number of coins to credit.", true);
          creditInput.focus();
          return;
        }
        btn.disabled = true;
        try {
          await api("/api/payments", {
            method: "POST",
            body: JSON.stringify({
              action: "review",
              id: r.id,
              decision,
              credit_granted: coins,
              decision_note: noteInput.value.trim(),
              override_plan_id: overridePlanId,
            }),
          });
          const effectivePlan = overridePlanId || r.plan_id;
          const msg =
            decision === "approved"
              ? `Approved ${effectivePlan} for ${r.user_email}`
              : decision === "converted"
                ? `Converted receipt to +${coins} wallet coins for ${r.user_email}`
                : `Rejected receipt ${r.reference}`;
          showToast(msg);
          await loadAll();
        } catch (err) {
          showToast(err.message, true);
          btn.disabled = false;
        }
      };

      if (approveBtn) approveBtn.addEventListener("click", () => handleDecision("approved", approveBtn));
      if (approve15Btn) approve15Btn.addEventListener("click", () => handleDecision("approved", approve15Btn, "pass-15"));
      if (convertBtn) convertBtn.addEventListener("click", () => handleDecision("converted", convertBtn));
      rejectBtn.addEventListener("click", () => handleDecision("rejected", rejectBtn));
    }

    tbody.appendChild(tr);
  }

  renderPaginationBar("payments-pagination", {
    page: state.ui.paymentsPage,
    pageSize,
    total: filtered.length,
    itemLabel: "receipts",
    onPageChange: (nextPage) => {
      state.ui.paymentsPage = nextPage;
      renderPayments();
    },
  });
}

document.getElementById("sim-webhook-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = document.getElementById("sim-submit-btn");
  const resultEl = document.getElementById("sim-result");
  const email = (document.getElementById("sim-email")?.value || "").trim();
  const amount = Number(document.getElementById("sim-amount")?.value);
  const currency = (document.getElementById("sim-currency")?.value || "MYR").trim().toUpperCase();
  const message = (document.getElementById("sim-message")?.value || "").trim();
  const external_id = (document.getElementById("sim-tx-id")?.value || "").trim();

  if (btn) btn.disabled = true;
  try {
    const resp = await api("/api/payments", {
      method: "POST",
      body: JSON.stringify({
        action: "simulate_webhook",
        supporter_email: email,
        amount,
        currency,
        message,
        external_id: external_id || undefined,
      }),
    });
    const status = resp?.result?.status || "done";
    showToast(`Webhook test: ${status}`);
    if (resultEl) {
      resultEl.textContent = JSON.stringify(resp, null, 2);
      resultEl.classList.remove("hidden");
    }
    await loadAll();
  } catch (err) {
    showToast(err.message || "Simulation failed", true);
    if (resultEl) {
      resultEl.textContent = JSON.stringify({ error: err.message }, null, 2);
      resultEl.classList.remove("hidden");
    }
  } finally {
    if (btn) btn.disabled = false;
  }
});

const MAX_MODEL_FALLBACKS = 10;

function renderModelCatalogTable({ list, tbodyId, emptyMessage, onRerender }) {
  const tbody = $(tbodyId);
  if (!tbody) return;
  tbody.innerHTML = "";
  if (list.length === 0) {
    tbody.innerHTML = `<tr><td colspan="14" class="empty-cell">${emptyMessage}</td></tr>`;
    return;
  }

  list.forEach((m, idx) => {
    if (!Array.isArray(m.fallbacks)) m.fallbacks = [];
    const fbCount = m.fallbacks.length;
    const minPlan = m.ultra_only ? "ultra" : m.paid_only ? "paid" : "free";
    const visionVal = m.supports_vision === true ? "yes" : m.supports_vision === false ? "no" : "auto";
    const isFreeUnlimited = Boolean(m.free_unlimited);
    const requiresDataConsent = Boolean(m.requires_data_consent);
    const mainAgentOnly = Boolean(m.main_agent_only);
    const secretTokLimit = Number(m.secret_daily_token_limit) > 0 ? Math.floor(Number(m.secret_daily_token_limit)) : 0;
    const secretReqLimit = Number(m.secret_daily_request_limit) > 0 ? Math.floor(Number(m.secret_daily_request_limit)) : 0;
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td><input type="text" class="input mono" data-field="id" value="${escapeAttr(m.id)}" placeholder="provider/model-id" /></td>
      <td><input type="text" class="input" data-field="display_name" value="${escapeAttr(m.display_name || m.label || "")}" placeholder="e.g. DeepSeek V3 (Fast)" /></td>
      <td><input type="text" class="input" data-field="description" maxlength="140" value="${escapeAttr(m.description || "")}" placeholder="Short blurb in /model" /></td>
      <td><input type="url" class="input mono" data-field="base_url" value="${escapeAttr(m.base_url || "")}" placeholder="https://api.deepseek.com/v1" autocomplete="off" /></td>
      <td>
        <input type="password" class="input mono" data-field="api_key" value="" autocomplete="new-password"
          placeholder="${m.has_api_key && !m.clear_api_key ? escapeAttr(m.api_key_masked || "saved") + " (saved)" : "blank = global key"}" />
        ${m.has_api_key ? `<button type="button" class="btn btn-sm btn-danger-ghost" data-clear-key="${idx}">${m.clear_api_key ? "Will clear" : "Clear key"}</button>` : ""}
      </td>
      <td>
        <button type="button" class="btn btn-sm ${fbCount > 0 ? "btn-secondary" : "btn-ghost"}" data-toggle-fallbacks="${idx}">
          ${m._fallbacksOpen ? "▾" : "▸"} ${fbCount}/${MAX_MODEL_FALLBACKS}
        </button>
      </td>
      <td><input type="number" min="1000" step="1000" class="input mono" style="width:105px;" data-field="context_window" value="${Number(m.context_window) || 128000}" /></td>
      <td><input type="number" min="0" step="0.1" class="input mono" style="width:72px;${isFreeUnlimited ? "opacity:0.5;" : ""}" data-field="token_multiplier" value="${isFreeUnlimited ? 0 : Number(m.token_multiplier ?? 1)}" ${isFreeUnlimited ? 'disabled title="Free / Unmetered model — no user tokens deducted"' : ""} /></td>
      <td>
        <select class="select" data-field="min_plan" aria-label="Minimum plan" style="width:112px;">
          <option value="free" ${minPlan === "free" ? "selected" : ""}>Free</option>
          <option value="paid" ${minPlan === "paid" ? "selected" : ""}>Paid+</option>
          <option value="ultra" ${minPlan === "ultra" ? "selected" : ""}>Ultra Only</option>
        </select>
      </td>
      <td>
        <div class="free-cap-cell" style="display:flex;flex-direction:column;gap:4px;min-width:155px;">
          <label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;white-space:nowrap;" title="No token deduction from user balance; secretly enforces daily caps below (hidden from users)">
            <input type="checkbox" data-field="free_unlimited" ${isFreeUnlimited ? "checked" : ""} />
            <span>Free (0 tok)</span>
          </label>
          ${isFreeUnlimited ? `
            <div style="display:flex;align-items:center;gap:4px;" title="Secret daily token cap per user (UTC). 0 = no token cap.">
              <span class="hint" style="font-size:11px;width:40px;">Tok/d</span>
              <input type="number" min="0" step="50000" class="input mono" style="width:105px;padding:3px 6px;font-size:12px;" data-field="secret_daily_token_limit" value="${secretTokLimit}" placeholder="0 = none" />
            </div>
            <div style="display:flex;align-items:center;gap:4px;" title="Secret daily request cap per user (UTC). 0 = no request cap.">
              <span class="hint" style="font-size:11px;width:40px;">Req/d</span>
              <input type="number" min="0" step="5" class="input mono" style="width:105px;padding:3px 6px;font-size:12px;" data-field="secret_daily_request_limit" value="${secretReqLimit}" placeholder="0 = none" />
            </div>
          ` : ""}
        </div>
      </td>
      <td>
        <select class="select" data-field="supports_vision" aria-label="Supports vision" style="width:88px;">
          <option value="auto" ${visionVal === "auto" ? "selected" : ""}>Auto</option>
          <option value="yes" ${visionVal === "yes" ? "selected" : ""}>Yes</option>
          <option value="no" ${visionVal === "no" ? "selected" : ""}>No</option>
        </select>
      </td>
      <td>
        <label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;white-space:nowrap;" title="Prompt users once with a data-collection consent checkbox before using this model">
          <input type="checkbox" data-field="requires_data_consent" ${requiresDataConsent ? "checked" : ""} />
          <span>Ask once</span>
        </label>
      </td>
      <td>
        <label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;white-space:nowrap;" title="Disable Swarm, Subagents, custom helper agents, and auxiliary agents (e.g. Computer Use) for this model — leaving only the main agent">
          <input type="checkbox" data-field="main_agent_only" ${mainAgentOnly ? "checked" : ""} />
          <span>Main only</span>
        </label>
      </td>
      <td class="col-actions"><button type="button" class="btn btn-sm btn-danger-ghost" data-remove="${idx}">Remove</button></td>
    `;

    tr.querySelectorAll("input, select").forEach((inp) => {
      const eventName = inp.tagName === "SELECT" || inp.type === "checkbox" ? "change" : "input";
      inp.addEventListener(eventName, () => {
        const field = inp.dataset.field;
        if (field === "context_window") {
          list[idx][field] = Number(inp.value) || 128000;
        } else if (field === "token_multiplier") {
          const v = Number(inp.value);
          list[idx][field] = Number.isFinite(v) && v >= 0 ? v : 1;
        } else if (field === "free_unlimited") {
          list[idx].free_unlimited = Boolean(inp.checked);
          onRerender();
        } else if (field === "requires_data_consent") {
          list[idx].requires_data_consent = Boolean(inp.checked);
        } else if (field === "main_agent_only") {
          list[idx].main_agent_only = Boolean(inp.checked);
        } else if (field === "secret_daily_token_limit" || field === "secret_daily_request_limit") {
          const v = Number(inp.value);
          list[idx][field] = Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
        } else if (field === "min_plan") {
          const val = inp.value;
          list[idx].ultra_only = val === "ultra";
          list[idx].paid_only = val === "paid" || val === "ultra";
        } else if (field === "supports_vision") {
          const val = inp.value;
          list[idx].supports_vision = val === "yes" ? true : val === "no" ? false : null;
        } else if (field === "display_name") {
          list[idx].display_name = inp.value;
          list[idx].label = inp.value.trim() || list[idx].id;
        } else {
          list[idx][field] = inp.value;
        }
      });
    });

    const clearBtn = tr.querySelector("[data-clear-key]");
    if (clearBtn) {
      clearBtn.addEventListener("click", () => {
        list[idx].clear_api_key = !list[idx].clear_api_key;
        onRerender();
      });
    }

    tr.querySelector("[data-toggle-fallbacks]").addEventListener("click", () => {
      list[idx]._fallbacksOpen = !list[idx]._fallbacksOpen;
      onRerender();
    });

    tr.querySelector(`[data-remove]`).addEventListener("click", () => {
      list.splice(idx, 1);
      onRerender();
    });

    tbody.appendChild(tr);

    if (m._fallbacksOpen) {
      const fbTr = document.createElement("tr");
      fbTr.className = "fallbacks-row";
      const fbRowsHtml = m.fallbacks.length === 0
        ? `<div class="fallbacks-empty">No fallbacks configured. Any upstream error on the primary model will fail immediately until you add fallbacks below.</div>`
        : m.fallbacks.map((fb, fbIdx) => `
            <div class="fallback-item" data-fb-idx="${fbIdx}">
              <span class="fallback-order mono">#${fbIdx + 1}</span>
              <div class="fallback-move">
                <button type="button" class="btn btn-sm btn-ghost" data-fb-up="${fbIdx}" ${fbIdx === 0 ? "disabled" : ""} title="Move up">↑</button>
                <button type="button" class="btn btn-sm btn-ghost" data-fb-down="${fbIdx}" ${fbIdx === m.fallbacks.length - 1 ? "disabled" : ""} title="Move down">↓</button>
              </div>
              <input type="text" class="input mono" data-fb-field="model" value="${escapeAttr(fb.model || "")}" placeholder="Fallback model ID (e.g. openai/gpt-4o-mini)" />
              <input type="url" class="input mono" data-fb-field="base_url" value="${escapeAttr(fb.base_url || "")}" placeholder="Base URL (blank = global)" autocomplete="off" />
              <div class="fallback-key-wrap">
                <input type="password" class="input mono" data-fb-field="api_key" value="${escapeAttr(fb.api_key || "")}" autocomplete="new-password"
                  placeholder="${fb.has_api_key && !fb.clear_api_key ? escapeAttr(fb.api_key_masked || "saved") + " (saved)" : "API Key (blank = global)"}" />
                ${fb.has_api_key ? `<button type="button" class="btn btn-sm btn-danger-ghost" data-fb-clear-key="${fbIdx}">${fb.clear_api_key ? "Will clear" : "Clear"}</button>` : ""}
              </div>
              <button type="button" class="btn btn-sm btn-danger-ghost" data-fb-remove="${fbIdx}">Remove</button>
            </div>
          `).join("");

      fbTr.innerHTML = `
        <td colspan="13">
          <div class="fallbacks-box">
            <div class="fallbacks-head">
              <div>
                <strong>Fallback Chain for <code>${escapeHtml(m.id || "new model")}</code></strong>
                <span class="hint">Tried in order (30s timeout each) on any upstream error before streaming starts. Max ${MAX_MODEL_FALLBACKS}.</span>
              </div>
              <button type="button" class="btn btn-sm btn-secondary" data-fb-add="${idx}" ${m.fallbacks.length >= MAX_MODEL_FALLBACKS ? "disabled" : ""}>
                ${m.fallbacks.length >= MAX_MODEL_FALLBACKS ? "Max 10 Reached" : "+ Add Fallback"}
              </button>
            </div>
            <div class="fallbacks-list">${fbRowsHtml}</div>
          </div>
        </td>
      `;

      fbTr.querySelectorAll(".fallback-item").forEach((item) => {
        const fbIdx = Number(item.dataset.fbIdx);
        item.querySelectorAll("input[data-fb-field]").forEach((inp) => {
          inp.addEventListener("input", () => {
            list[idx].fallbacks[fbIdx][inp.dataset.fbField] = inp.value;
          });
        });
      });

      fbTr.querySelectorAll("[data-fb-up]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const fbIdx = Number(btn.dataset.fbUp);
          if (fbIdx <= 0) return;
          const arr = list[idx].fallbacks;
          [arr[fbIdx - 1], arr[fbIdx]] = [arr[fbIdx], arr[fbIdx - 1]];
          onRerender();
        });
      });

      fbTr.querySelectorAll("[data-fb-down]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const fbIdx = Number(btn.dataset.fbDown);
          const arr = list[idx].fallbacks;
          if (fbIdx >= arr.length - 1) return;
          [arr[fbIdx], arr[fbIdx + 1]] = [arr[fbIdx + 1], arr[fbIdx]];
          onRerender();
        });
      });

      fbTr.querySelectorAll("[data-fb-clear-key]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const fbIdx = Number(btn.dataset.fbClearKey);
          list[idx].fallbacks[fbIdx].clear_api_key = !list[idx].fallbacks[fbIdx].clear_api_key;
          onRerender();
        });
      });

      fbTr.querySelectorAll("[data-fb-remove]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const fbIdx = Number(btn.dataset.fbRemove);
          list[idx].fallbacks.splice(fbIdx, 1);
          onRerender();
        });
      });

      fbTr.querySelector("[data-fb-add]").addEventListener("click", () => {
        if (list[idx].fallbacks.length >= MAX_MODEL_FALLBACKS) return;
        list[idx].fallbacks.push({ model: "", base_url: "", api_key: "" });
        onRerender();
      });

      tbody.appendChild(fbTr);
    }
  });
}

function renderModels() {
  renderModelCatalogTable({
    list: state.models,
    tbodyId: "models-tbody",
    emptyMessage: 'No models configured. Click "+ Add Model".',
    onRerender: renderModels,
  });
  renderFreePoolEditor();
}

function renderChatModels() {
  renderModelCatalogTable({
    list: state.chat_models,
    tbodyId: "chat-models-tbody",
    emptyMessage: 'No Chat Mode models configured yet (falls back to main catalog). Click "+ Add Chat Model" to add dedicated models.',
    onRerender: renderChatModels,
  });
}

const MAX_FREE_POOL_MODELS = 20;

function findOpenmiFreeModelIndex() {
  const byFlag = state.models.findIndex((m) => m && m.free_unlimited === true);
  if (byFlag >= 0) return byFlag;
  return state.models.findIndex((m) => {
    const name = `${m?.display_name || ""} ${m?.label || ""}`.toLowerCase();
    return name.includes("openmi free");
  });
}

function renderFreePoolEditor() {
  const tbody = $("free-pool-tbody");
  const notice = $("free-pool-empty-notice");
  const tableWrap = $("free-pool-table-wrap");
  const linkedLabel = $("free-pool-linked-label");
  const addBtn = $("add-free-pool-btn");
  const saveBtn = $("save-free-pool-btn");
  if (!tbody || !notice || !tableWrap) return;

  const freeIdx = findOpenmiFreeModelIndex();
  if (freeIdx < 0) {
    notice.classList.remove("hidden");
    tableWrap.classList.add("hidden");
    if (linkedLabel) linkedLabel.textContent = "";
    if (addBtn) addBtn.disabled = true;
    if (saveBtn) saveBtn.disabled = true;
    return;
  }

  const freeModel = state.models[freeIdx];
  if (!Array.isArray(freeModel.free_pool_models)) {
    freeModel.free_pool_models = [];
  }

  notice.classList.add("hidden");
  tableWrap.classList.remove("hidden");
  if (addBtn) addBtn.disabled = freeModel.free_pool_models.length >= MAX_FREE_POOL_MODELS;
  if (saveBtn) saveBtn.disabled = false;

  if (linkedLabel) {
    const alias = freeModel.display_name || freeModel.label || "Openmi Free";
    linkedLabel.textContent = freeModel.id
      ? `(linked to ${alias} · ${freeModel.id})`
      : `(linked to ${alias})`;
  }

  const pool = freeModel.free_pool_models;
  tbody.innerHTML = "";
  if (pool.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" class="empty-cell">No rotating pool models listed yet — <code>/models</code> currently shows only the primary ID (<code>${escapeAttr(freeModel.id || "none")}</code>). Click "+ Add Pool Model" to list models cycled under Openmi Free.</td></tr>`;
    return;
  }

  pool.forEach((item, pIdx) => {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td><input type="text" class="input mono" data-pool-field="id" value="${escapeAttr(item.id || "")}" placeholder="e.g. deepseek-v4.1-flash-1214" /></td>
      <td><input type="text" class="input" data-pool-field="label" value="${escapeAttr(item.label || "")}" placeholder="e.g. DeepSeek V4.1 Flash" /></td>
      <td><input type="text" class="input" data-pool-field="note" maxlength="80" value="${escapeAttr(item.note || "")}" placeholder="e.g. Primary / Fast coding" /></td>
      <td>
        <label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;white-space:nowrap;">
          <input type="checkbox" data-pool-field="active" ${item.active ? "checked" : ""} />
          <span>${item.active ? "Active now" : "In rotation"}</span>
        </label>
      </td>
      <td class="col-actions" style="white-space:nowrap;">
        <button type="button" class="btn btn-sm btn-ghost" data-pool-up="${pIdx}" ${pIdx === 0 ? "disabled" : ""} title="Move up">&uarr;</button>
        <button type="button" class="btn btn-sm btn-ghost" data-pool-down="${pIdx}" ${pIdx === pool.length - 1 ? "disabled" : ""} title="Move down">&darr;</button>
        <button type="button" class="btn btn-sm btn-danger-ghost" data-pool-remove="${pIdx}">Remove</button>
      </td>
    `;

    tr.querySelectorAll("[data-pool-field]").forEach((inp) => {
      const ev = inp.type === "checkbox" ? "change" : "input";
      inp.addEventListener(ev, () => {
        const field = inp.dataset.poolField;
        if (field === "active") {
          pool[pIdx].active = Boolean(inp.checked);
          renderFreePoolEditor();
        } else {
          pool[pIdx][field] = inp.value;
        }
      });
    });

    const upBtn = tr.querySelector("[data-pool-up]");
    if (upBtn) {
      upBtn.addEventListener("click", () => {
        if (pIdx <= 0) return;
        [pool[pIdx - 1], pool[pIdx]] = [pool[pIdx], pool[pIdx - 1]];
        renderFreePoolEditor();
      });
    }

    const downBtn = tr.querySelector("[data-pool-down]");
    if (downBtn) {
      downBtn.addEventListener("click", () => {
        if (pIdx >= pool.length - 1) return;
        [pool[pIdx + 1], pool[pIdx]] = [pool[pIdx], pool[pIdx + 1]];
        renderFreePoolEditor();
      });
    }

    const rmBtn = tr.querySelector("[data-pool-remove]");
    if (rmBtn) {
      rmBtn.addEventListener("click", () => {
        pool.splice(pIdx, 1);
        renderFreePoolEditor();
      });
    }

    tbody.appendChild(tr);
  });
}

function formatPlatformBadge(platform) {
  const p = String(platform || "").trim().toLowerCase();
  if (p === "website" || p === "web") return `<span class="badge badge-platform-website">Web</span>`;
  if (p === "android") return `<span class="badge badge-platform-android">Android</span>`;
  if (p === "cli") return `<span class="badge badge-platform-cli">CLI</span>`;
  if (p === "termux") return `<span class="badge badge-platform-cli">Termux</span>`;
  if (p === "desktop") return `<span class="badge badge-platform-other">Desktop</span>`;
  if (p === "admin") return `<span class="badge badge-platform-other">Admin</span>`;
  return `<span class="badge badge-platform-unknown" title="Signed up before platform tracking was enabled">Legacy</span>`;
}

function getUserPlatformBucket(user) {
  const p = String(user?.signup_platform || "").trim().toLowerCase();
  if (p === "website" || p === "android" || p === "cli") return p;
  if (p) return "other";
  return "unknown";
}

function fmtCompactTokens(n) {
  const num = Number(n || 0);
  if (num >= 1_000_000_000) return `${(num / 1_000_000_000).toFixed(2)}B`;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}k`;
  return String(num);
}

function getUserInitials(email) {
  const clean = String(email || "").trim();
  if (!clean || clean === "(no email)") return "?";
  const local = clean.split("@")[0] || clean;
  const parts = local.split(/[._-]+/).filter(Boolean);
  if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  return local.slice(0, 2).toUpperCase();
}

function renderUsersTierSummary(selectedTier) {
  let paidAll = 0;
  let ultra = 0;
  let free = 0;
  let banned = 0;
  for (const u of state.users) {
    if (u.banned) {
      banned += 1;
    } else if (u.is_ultra) {
      ultra += 1;
      paidAll += 1;
    } else if (u.is_paid) {
      paidAll += 1;
    } else {
      free += 1;
    }
  }
  if ($("ukpi-total")) $("ukpi-total").textContent = state.users.length.toLocaleString("en-US");
  if ($("ukpi-paid")) $("ukpi-paid").textContent = paidAll.toLocaleString("en-US");
  if ($("ukpi-ultra")) $("ukpi-ultra").textContent = ultra.toLocaleString("en-US");
  if ($("ukpi-free")) $("ukpi-free").textContent = free.toLocaleString("en-US");
  if ($("ukpi-banned")) $("ukpi-banned").textContent = banned.toLocaleString("en-US");

  document.querySelectorAll("[data-user-tier-card]").forEach((card) => {
    const key = card.getAttribute("data-user-tier-card");
    card.classList.toggle("is-active", key === selectedTier);
  });
}

function renderUsersPlatformSummary(selectedPlatform) {
  const container = $("users-platform-summary");
  if (!container) return;
  const counts = { all: state.users.length, website: 0, android: 0, cli: 0, other: 0, unknown: 0 };
  for (const u of state.users) {
    counts[getUserPlatformBucket(u)] += 1;
  }
  const pills = [
    { key: "", label: "All", count: counts.all },
    { key: "website", label: "Website", count: counts.website },
    { key: "android", label: "Android", count: counts.android },
    { key: "cli", label: "CLI", count: counts.cli },
  ];
  if (counts.other > 0) pills.push({ key: "other", label: "Other", count: counts.other });
  if (counts.unknown > 0) pills.push({ key: "unknown", label: "Legacy", count: counts.unknown });

  container.innerHTML = "";
  for (const pill of pills) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `platform-pill${selectedPlatform === pill.key ? " is-active" : ""}`;
    btn.innerHTML = `<span>${escapeHtml(pill.label)}</span><span class="mono">${pill.count}</span>`;
    btn.addEventListener("click", () => {
      const sel = $("user-platform-filter");
      if (sel) sel.value = pill.key;
      state.ui.usersPage = 1;
      renderUsers();
    });
    container.appendChild(btn);
  }
}

function sortUsersList(list, sortKey) {
  const ts = (iso) => {
    const n = iso ? Date.parse(iso) : 0;
    return Number.isFinite(n) ? n : 0;
  };
  const copy = [...list];
  switch (sortKey) {
    case "oldest":
      copy.sort((a, b) => ts(a.created_at) - ts(b.created_at));
      break;
    case "tokens_desc":
      copy.sort((a, b) => Number(b.total_tokens_used || 0) - Number(a.total_tokens_used || 0));
      break;
    case "wallet_desc":
      copy.sort((a, b) => Number(b.quota_wallet || 0) - Number(a.quota_wallet || 0));
      break;
    case "coins_desc":
      copy.sort((a, b) => Number(b.wallet_credit || 0) - Number(a.wallet_credit || 0));
      break;
    case "pass_expiring": {
      const exp = (u) => {
        if (!u.is_paid) return Number.MAX_SAFE_INTEGER;
        const iso = u.is_ultra ? (u.ultra_until || u.paid_until) : u.paid_until;
        const t = ts(iso);
        return t > 0 ? t : Number.MAX_SAFE_INTEGER;
      };
      copy.sort((a, b) => exp(a) - exp(b));
      break;
    }
    case "email_asc":
      copy.sort((a, b) => String(a.email || "").localeCompare(String(b.email || "")));
      break;
    case "newest":
    default:
      copy.sort((a, b) => ts(b.created_at) - ts(a.created_at));
      break;
  }
  return copy;
}

function closeUserDrawer() {
  state.ui.activeDrawerUserId = null;
  $("user-drawer")?.classList.add("hidden");
  $("user-drawer-backdrop")?.classList.add("hidden");
  document.querySelectorAll("#users-tbody tr.is-selected").forEach((r) => r.classList.remove("is-selected"));
}

function openUserDrawer(userId) {
  const user = state.users.find((x) => x.id === userId);
  if (!user) {
    closeUserDrawer();
    return;
  }
  state.ui.activeDrawerUserId = user.id;
  $("user-drawer-backdrop")?.classList.remove("hidden");
  $("user-drawer")?.classList.remove("hidden");
  document.querySelectorAll("#users-tbody tr").forEach((r) => {
    r.classList.toggle("is-selected", r.dataset.userId === user.id);
  });
  renderUserDrawer(user);
}

function renderUserDrawer(u) {
  const avatarEl = $("drawer-user-avatar");
  const emailEl = $("drawer-user-email");
  const idEl = $("drawer-user-id");
  const body = $("drawer-body");
  if (!body) return;

  if (avatarEl) {
    avatarEl.textContent = getUserInitials(u.email);
    avatarEl.className = `user-avatar user-avatar-lg ${
      u.banned ? "is-banned" : u.is_ultra ? "is-ultra" : u.is_paid ? "is-paid" : ""
    }`;
  }
  if (emailEl) emailEl.textContent = u.email || "(no email)";
  if (idEl) idEl.textContent = u.id;

  const legacyBalVal = u.balance === null ? 6 : u.balance;
  const walletVal = u.wallet_credit ?? 0;
  const tierBadge = u.banned
    ? `<span class="badge badge-banned">Banned</span>`
    : u.is_ultra
      ? `<span class="badge badge-ultra">ULTRA</span>`
      : u.is_paid
        ? `<span class="badge badge-active">PAID</span>`
        : `<span class="badge badge-zero">FREE</span>`;
  const activeUntil = u.is_ultra ? (u.ultra_until || u.paid_until) : u.paid_until;
  const passInfo = u.is_paid && activeUntil
    ? `${u.is_ultra ? "Ultra" : "Paid"} until ${fmtShortDate(activeUntil)}`
    : "No active pass";
  const quotaWallet = Number(u.quota_wallet ?? 0);
  const passRem = Number(u.pass_quota_remaining ?? 0);
  const passTot = Number(u.pass_quota_total ?? 0);
  const passPct = passTot > 0 ? Math.max(0, Math.min(100, Math.round((passRem / passTot) * 100))) : 0;
  const totalTokens = Number(u.total_tokens_used || 0);
  const activeModelText = u.active_model
    ? `${u.active_model}${fmtMinsLeft(u.pass_expires_at) ? ` (${fmtMinsLeft(u.pass_expires_at)})` : ""}`
    : "None";

  body.innerHTML = `
    <div class="drawer-section">
      <div class="drawer-section-head">
        <h4>Account Snapshot</h4>
        <div>${tierBadge}</div>
      </div>
      <div class="drawer-stats-grid">
        <div class="drawer-stat">
          <span class="drawer-stat-label">Signup Platform</span>
          <span class="drawer-stat-val">${formatPlatformBadge(u.signup_platform)}</span>
        </div>
        <div class="drawer-stat">
          <span class="drawer-stat-label">Joined</span>
          <span class="drawer-stat-val mono">${escapeHtml(fmtShortDate(u.created_at))}</span>
        </div>
        <div class="drawer-stat">
          <span class="drawer-stat-label">Last Sign-in</span>
          <span class="drawer-stat-val mono">${escapeHtml(fmtShortDate(u.last_sign_in_at))}</span>
        </div>
        <div class="drawer-stat">
          <span class="drawer-stat-label">Lifetime Tokens</span>
          <span class="drawer-stat-val mono">${escapeHtml(fmtCompactTokens(totalTokens))}</span>
        </div>
        <div class="drawer-stat">
          <span class="drawer-stat-label">Quota Wallet</span>
          <span class="drawer-stat-val mono">${escapeHtml(fmtCompactTokens(quotaWallet))} u</span>
        </div>
        <div class="drawer-stat" style="grid-column: span 2;">
          <span class="drawer-stat-label">Active Model</span>
          <span class="drawer-stat-val mono" title="${escapeAttr(activeModelText)}">${escapeHtml(activeModelText)}</span>
        </div>
      </div>
      ${
        u.is_paid && passTot > 0
          ? `<div style="display:flex;flex-direction:column;gap:5px;">
               <div style="display:flex;justify-content:space-between;font-size:12px;">
                 <span class="hint">Pass Bundle Quota</span>
                 <span class="mono">${escapeHtml(fmtCompactTokens(passRem))} / ${escapeHtml(fmtCompactTokens(passTot))} (${passPct}%)</span>
               </div>
               <div class="quota-mini-bar" style="width:100%;height:7px;">
                 <div class="quota-mini-bar-fill" style="width:${passPct}%;"></div>
               </div>
             </div>`
          : ""
      }
    </div>

    <div class="drawer-section">
      <div class="drawer-section-head">
        <h4>Pass Window</h4>
        <span class="hint">${escapeHtml(passInfo)}</span>
      </div>
      <div class="drawer-pass-quick">
        <button type="button" class="btn btn-sm btn-secondary" data-pass-days="15" data-pass-tier="paid">+15d Paid</button>
        <button type="button" class="btn btn-sm btn-secondary" data-pass-days="30" data-pass-tier="paid">+30d Paid</button>
        <button type="button" class="btn btn-sm btn-secondary" data-pass-days="30" data-pass-tier="ultra" style="color:#7e22ce;border-color:rgba(168,85,247,0.35);">+30d Ultra</button>
      </div>
      ${
        u.is_paid
          ? `<button type="button" class="btn btn-sm btn-danger-ghost" data-pass-days="0" data-pass-tier="paid" style="align-self:flex-start;">Revoke Active Pass</button>`
          : ""
      }
      <div style="border-top:1px solid var(--border);padding-top:10px;display:flex;flex-direction:column;gap:8px;">
        <span class="hint" style="font-weight:500;">Custom Pass Duration</span>
        <div class="drawer-custom-pass">
          <input type="number" min="1" step="1" value="7" class="input mono" data-custom-pass-val title="Custom duration" />
          <select class="select" data-custom-pass-unit>
            <option value="hours">hrs</option>
            <option value="days" selected>days</option>
            <option value="weeks">wks</option>
            <option value="months">mos</option>
          </select>
          <select class="select" data-custom-pass-tier title="Pass tier">
            <option value="paid" selected>Paid</option>
            <option value="ultra">Ultra</option>
          </select>
          <select class="select" data-custom-pass-mode title="Add to existing pass or set from now">
            <option value="add" selected>Add</option>
            <option value="set">Set</option>
          </select>
        </div>
        <button type="button" class="btn btn-sm btn-primary" data-custom-pass-apply style="align-self:flex-start;">Grant Custom Pass</button>
      </div>
    </div>

    <div class="drawer-section">
      <div class="drawer-section-head">
        <h4>Credits &amp; Rewards</h4>
        <span class="hint">Non-expiring balance</span>
      </div>
      <div class="drawer-credits-grid">
        <div class="field">
          <label for="drawer-balance">Legacy Balance</label>
          <input id="drawer-balance" type="number" min="0" step="1" class="input mono" data-balance value="${legacyBalVal}" />
        </div>
        <div class="field">
          <label for="drawer-wallet">Wallet Coins (Rewards)</label>
          <input id="drawer-wallet" type="number" min="0" step="1" class="input mono" data-wallet value="${walletVal}" />
        </div>
      </div>
      <button type="button" class="btn btn-sm btn-primary" data-save-user style="align-self:flex-start;">Save Credits</button>
    </div>

    <div class="drawer-section drawer-section-danger">
      <div class="drawer-section-head">
        <h4>Account Moderation</h4>
        <span class="hint">${u.banned ? "Currently banned" : "Active account"}</span>
      </div>
      <div class="drawer-danger-actions">
        <button type="button" class="btn btn-sm ${u.banned ? "btn-secondary" : "btn-danger-ghost"}" data-ban>
          ${u.banned ? "Unban Account" : "Ban Account"}
        </button>
        <button type="button" class="btn btn-sm btn-danger-ghost" data-delete-user title="Permanently delete user">
          Delete Permanently
        </button>
      </div>
    </div>
  `;

  body.querySelectorAll("[data-pass-days]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const days = Number(btn.dataset.passDays);
      const tier = btn.dataset.passTier === "ultra" ? "ultra" : "paid";
      const tierLabel = tier === "ultra" ? "Ultra" : "Paid";
      btn.disabled = true;
      try {
        const res = await api("/api/users", {
          method: "POST",
          body: JSON.stringify({ action: "set_pass", user_id: u.id, days, tier }),
        });
        if (days > 0 && res?.email && !res.email.ok) {
          showToast(`Granted +${days}d ${tierLabel} pass to ${u.email}, but email not sent: ${res.email.error || "unknown error"}`, true);
        } else {
          showToast(days > 0 ? `Granted +${days}d ${tierLabel} pass to ${u.email}` : `Revoked pass for ${u.email}`);
        }
        await loadAll();
      } catch (err) {
        showToast(err.message, true);
        btn.disabled = false;
      }
    });
  });

  const customApplyBtn = body.querySelector("[data-custom-pass-apply]");
  customApplyBtn?.addEventListener("click", async () => {
    const val = Number(body.querySelector("[data-custom-pass-val]").value);
    const unit = body.querySelector("[data-custom-pass-unit]").value;
    const tier = body.querySelector("[data-custom-pass-tier]").value === "ultra" ? "ultra" : "paid";
    const tierLabel = tier === "ultra" ? "Ultra" : "Paid";
    const mode = body.querySelector("[data-custom-pass-mode]").value;
    if (!Number.isFinite(val) || val <= 0) {
      showToast("Enter a positive duration.", true);
      return;
    }
    customApplyBtn.disabled = true;
    try {
      const res = await api("/api/users", {
        method: "POST",
        body: JSON.stringify({
          action: "set_pass",
          user_id: u.id,
          duration_value: val,
          duration_unit: unit,
          tier,
          mode,
        }),
      });
      if (res?.email && !res.email.ok) {
        showToast(`Granted ${mode === "add" ? "+" : ""}${val} ${unit} ${tierLabel} pass, but email not sent: ${res.email.error || "unknown error"}`, true);
      } else {
        showToast(`Granted ${mode === "add" ? "+" : ""}${val} ${unit} ${tierLabel} pass to ${u.email}`);
      }
      await loadAll();
    } catch (err) {
      showToast(err.message, true);
      customApplyBtn.disabled = false;
    }
  });

  const balInput = body.querySelector("[data-balance]");
  const walletInput = body.querySelector("[data-wallet]");
  const saveBtn = body.querySelector("[data-save-user]");
  saveBtn?.addEventListener("click", async () => {
    saveBtn.disabled = true;
    try {
      await api("/api/users", {
        method: "POST",
        body: JSON.stringify({
          action: "update_credits",
          user_id: u.id,
          balance: Number(balInput.value) || 0,
          wallet_credit: Number(walletInput.value) || 0,
        }),
      });
      u.balance = Number(balInput.value) || 0;
      u.wallet_credit = Number(walletInput.value) || 0;
      renderUsers();
      showToast(`Updated credits for ${u.email}`);
    } catch (err) {
      showToast(err.message, true);
    } finally {
      saveBtn.disabled = false;
    }
  });

  const banBtn = body.querySelector("[data-ban]");
  banBtn?.addEventListener("click", async () => {
    const nextBanned = !u.banned;
    banBtn.disabled = true;
    try {
      await api("/api/users", {
        method: "POST",
        body: JSON.stringify({
          action: "set_ban",
          user_id: u.id,
          banned: nextBanned,
        }),
      });
      u.banned = nextBanned;
      renderUsers();
      renderUserDrawer(u);
      showToast(nextBanned ? `Banned ${u.email}` : `Unbanned ${u.email}`);
    } catch (err) {
      showToast(err.message, true);
    } finally {
      banBtn.disabled = false;
    }
  });

  const delBtn = body.querySelector("[data-delete-user]");
  delBtn?.addEventListener("click", async () => {
    if (!confirm(`Permanently delete ${u.email} (${u.id})? This cannot be undone.`)) return;
    delBtn.disabled = true;
    try {
      await api("/api/users", {
        method: "POST",
        body: JSON.stringify({ action: "delete_user", user_id: u.id }),
      });
      state.users = state.users.filter((x) => x.id !== u.id);
      closeUserDrawer();
      renderUsers();
      showToast(`Deleted ${u.email}`);
    } catch (err) {
      showToast(err.message, true);
      delBtn.disabled = false;
    }
  });
}

function renderUsers() {
  const tbody = $("users-tbody");
  if (!tbody) return;
  const q = ($("user-search")?.value || "").trim().toLowerCase();
  const platformFilter = ($("user-platform-filter")?.value || "").trim().toLowerCase();
  const tierFilter = ($("user-tier-filter")?.value || "all").trim().toLowerCase();
  const sortKey = ($("user-sort")?.value || "newest").trim();
  const pageSize = Math.max(10, Number($("user-page-size")?.value) || state.ui.usersPageSize || 25);
  state.ui.usersPageSize = pageSize;

  renderUsersTierSummary(tierFilter);
  renderUsersPlatformSummary(platformFilter);

  const filtered = state.users.filter((u) => {
    const bucket = getUserPlatformBucket(u);
    if (platformFilter && bucket !== platformFilter) return false;
    if (tierFilter === "paid_all" && (!u.is_paid || u.banned)) return false;
    if (tierFilter === "paid" && (!u.is_paid || u.is_ultra || u.banned)) return false;
    if (tierFilter === "ultra" && (!u.is_ultra || u.banned)) return false;
    if (tierFilter === "free" && (u.is_paid || u.banned)) return false;
    if (tierFilter === "active_model" && !u.active_model) return false;
    if (tierFilter === "banned" && !u.banned) return false;
    if (!q) return true;
    const platText = (u.signup_platform || "legacy").toLowerCase();
    const modelText = (u.active_model || "").toLowerCase();
    return (
      u.email.toLowerCase().includes(q) ||
      u.id.toLowerCase().includes(q) ||
      platText.includes(q) ||
      modelText.includes(q)
    );
  });

  const sorted = sortUsersList(filtered, sortKey);

  $("metric-users").textContent = String(state.users.length);
  updateSidebarBadge("nav-badge-users", state.users.length);

  if (sorted.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-cell">${
      state.users.length === 0 ? "No registered users yet." : "No matching users for the current filters."
    }</td></tr>`;
    renderPaginationBar("users-pagination", {
      page: 1,
      pageSize,
      total: 0,
      itemLabel: "users",
      onPageChange: () => {},
    });
    return;
  }

  const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize));
  if (state.ui.usersPage > totalPages) state.ui.usersPage = totalPages;
  if (state.ui.usersPage < 1) state.ui.usersPage = 1;

  const startIdx = (state.ui.usersPage - 1) * pageSize;
  const pageItems = sorted.slice(startIdx, startIdx + pageSize);

  const frag = document.createDocumentFragment();
  for (const u of pageItems) {
    const walletVal = u.wallet_credit ?? 0;
    const tierBadge = u.banned
      ? `<span class="badge badge-banned">Banned</span>`
      : u.is_ultra
        ? `<span class="badge badge-ultra">ULTRA</span>`
        : u.is_paid
          ? `<span class="badge badge-active">PAID</span>`
          : `<span class="badge badge-zero">FREE</span>`;
    const activeUntil = u.is_ultra ? (u.ultra_until || u.paid_until) : u.paid_until;
    const passSub = u.is_paid && activeUntil
      ? `until ${fmtShortDate(activeUntil)}`
      : "No active pass";
    const activeModelInfo = u.active_model
      ? `<div class="mono" style="font-size:12px;">${escapeHtml(u.active_model)}</div><div class="hint">${escapeHtml(fmtMinsLeft(u.pass_expires_at))}</div>`
      : `<span class="hint">—</span>`;
    const quotaWallet = Number(u.quota_wallet ?? 0);
    const passRem = Number(u.pass_quota_remaining ?? 0);
    const passTot = Number(u.pass_quota_total ?? 0);
    const passPct = passTot > 0 ? Math.max(0, Math.min(100, Math.round((passRem / passTot) * 100))) : 0;
    const totalTokens = Number(u.total_tokens_used || 0);
    const shortId = u.id.length > 14 ? `${u.id.slice(0, 8)}…${u.id.slice(-4)}` : u.id;
    const avatarClass = u.banned ? "is-banned" : u.is_ultra ? "is-ultra" : u.is_paid ? "is-paid" : "";

    const tr = document.createElement("tr");
    tr.dataset.userId = u.id;
    if (state.ui.activeDrawerUserId === u.id) tr.classList.add("is-selected");
    tr.innerHTML = `
      <td>
        <div class="user-cell">
          <span class="user-avatar ${avatarClass}" aria-hidden="true">${escapeHtml(getUserInitials(u.email))}</span>
          <div class="user-cell-meta">
            <div class="user-cell-email" title="${escapeAttr(u.email)}">${escapeHtml(u.email)}</div>
            <div class="user-cell-id" title="${escapeAttr(u.id)}">${escapeHtml(shortId)}</div>
          </div>
        </div>
      </td>
      <td>
        <div class="tier-cell">
          <div>${tierBadge}</div>
          <span class="hint">${escapeHtml(passSub)}</span>
        </div>
      </td>
      <td>
        <div>${formatPlatformBadge(u.signup_platform)}</div>
        <div class="hint" style="margin-top:2px;">${escapeHtml(fmtShortDate(u.created_at))}</div>
      </td>
      <td>
        <div class="quota-summary-cell">
          <div class="quota-summary-main mono">${escapeHtml(fmtCompactTokens(quotaWallet))} u · ${walletVal} ${walletVal === 1 ? "coin" : "coins"}</div>
          ${
            u.is_paid && passTot > 0
              ? `<div class="quota-mini-bar" title="Pass quota: ${escapeAttr(fmtCompactTokens(passRem))} / ${escapeAttr(fmtCompactTokens(passTot))}">
                   <div class="quota-mini-bar-fill" style="width:${passPct}%;"></div>
                 </div>`
              : `<div class="hint mono">${escapeHtml(fmtCompactTokens(totalTokens))} lifetime</div>`
          }
        </div>
      </td>
      <td>${activeModelInfo}</td>
      <td class="col-actions">
        <button type="button" class="btn btn-sm btn-secondary" data-open-drawer>Manage</button>
      </td>
    `;

    tr.addEventListener("click", (e) => {
      if (e.target.closest("a, input, select")) return;
      openUserDrawer(u.id);
    });

    frag.appendChild(tr);
  }
  tbody.replaceChildren(frag);

  renderPaginationBar("users-pagination", {
    page: state.ui.usersPage,
    pageSize,
    total: sorted.length,
    itemLabel: "users",
    onPageChange: (nextPage) => {
      state.ui.usersPage = nextPage;
      renderUsers();
      $("users-table")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    },
  });

  if (state.ui.activeDrawerUserId) {
    const activeUser = state.users.find((x) => x.id === state.ui.activeDrawerUserId);
    if (activeUser) renderUserDrawer(activeUser);
    else closeUserDrawer();
  }
}

function renderDevices(devices = state.devices) {
  state.devices = devices || [];
  const tbody = $("devices-tbody");
  if (!tbody) return;
  if (state.devices.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-cell">No device login sessions recorded.</td></tr>`;
    renderPaginationBar("devices-pagination", {
      page: 1,
      pageSize: state.ui.devicesPageSize,
      total: 0,
      itemLabel: "device codes",
      onPageChange: () => {},
    });
    return;
  }

  const pageSize = state.ui.devicesPageSize;
  const totalPages = Math.max(1, Math.ceil(state.devices.length / pageSize));
  if (state.ui.devicesPage > totalPages) state.ui.devicesPage = totalPages;
  if (state.ui.devicesPage < 1) state.ui.devicesPage = 1;
  const startIdx = (state.ui.devicesPage - 1) * pageSize;
  const pageItems = state.devices.slice(startIdx, startIdx + pageSize);

  tbody.innerHTML = "";
  for (const d of pageItems) {
    const expired = d.expires_at && Date.parse(d.expires_at) <= Date.now();
    const effectiveStatus = d.status === "pending" && expired ? "expired" : d.status;
    const badgeClass =
      effectiveStatus === "approved" || effectiveStatus === "consumed"
        ? "badge-active"
        : effectiveStatus === "denied"
          ? "badge-banned"
          : "badge-zero";

    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td class="mono">${escapeHtml(d.user_code)}</td>
      <td><span class="badge ${badgeClass}">${escapeHtml(effectiveStatus)}</span></td>
      <td>${escapeHtml(d.user_email || "—")}</td>
      <td class="mono">${Number(d.poll_count) || 0}</td>
      <td class="mono">${d.expires_at ? new Date(d.expires_at).toLocaleString() : "—"}</td>
      <td class="col-actions">
        ${
          effectiveStatus === "pending"
            ? `<button type="button" class="btn btn-sm btn-danger-ghost" data-deny>Deny</button>`
            : `<span class="hint">—</span>`
        }
      </td>
    `;
    const denyBtn = tr.querySelector("[data-deny]");
    if (denyBtn) {
      denyBtn.addEventListener("click", async () => {
        denyBtn.disabled = true;
        try {
          await api("/api/devices", {
            method: "POST",
            body: JSON.stringify({ action: "deny", user_code: d.user_code }),
          });
          showToast(`Denied code ${d.user_code}`);
          loadAll();
        } catch (err) {
          showToast(err.message, true);
          denyBtn.disabled = false;
        }
      });
    }
    tbody.appendChild(tr);
  }

  renderPaginationBar("devices-pagination", {
    page: state.ui.devicesPage,
    pageSize,
    total: state.devices.length,
    itemLabel: "device codes",
    onPageChange: (nextPage) => {
      state.ui.devicesPage = nextPage;
      renderDevices();
    },
  });
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeAttr(str) {
  return escapeHtml(str).replace(/'/g, "&#39;");
}

const DIAG_GROUP_LABELS = {
  config: "Configuration",
  database: "Supabase database",
  storage: "Supabase storage",
  functions: "Edge Functions",
  cache: "Upstash Redis",
  email: "Resend email",
  ai: "AI provider",
};

const DIAG_STATUS_BADGE = {
  pass: "badge badge-ok",
  warn: "badge badge-warn",
  fail: "badge badge-danger",
  skip: "badge badge-muted",
};

function renderDiagnostics(payload) {
  const tbody = $("diagnostics-tbody");
  const summaryEl = $("diag-summary");
  if (!tbody) return;

  const checks = Array.isArray(payload?.checks) ? payload.checks : [];
  const summary = payload?.summary || {};

  if (summaryEl) {
    summaryEl.classList.remove("hidden");
    summaryEl.innerHTML = `
      <span class="${summary.fail > 0 ? "badge badge-danger" : summary.warn > 0 ? "badge badge-warn" : "badge badge-ok"}">
        ${summary.fail > 0 ? "ACTION NEEDED" : summary.warn > 0 ? "DEGRADED" : "ALL GOOD"}
      </span>
      <span class="hint">
        ${Number(summary.pass) || 0} passed · ${Number(summary.warn) || 0} warnings ·
        ${Number(summary.fail) || 0} failed · ${Number(summary.skip) || 0} skipped —
        ${payload?.checked_at ? new Date(payload.checked_at).toLocaleTimeString() : ""}
      </span>
    `;
  }

  tbody.innerHTML = "";
  if (checks.length === 0) {
    tbody.innerHTML = `<tr><td colspan="4" class="empty-cell">No checks were run.</td></tr>`;
    return;
  }

  let currentGroup = null;
  for (const c of checks) {
    if (c.group !== currentGroup) {
      currentGroup = c.group;
      const groupTr = document.createElement("tr");
      groupTr.className = "diag-group-row";
      const groupTd = document.createElement("td");
      groupTd.colSpan = 4;
      groupTd.textContent = DIAG_GROUP_LABELS[c.group] || c.group || "Other";
      groupTr.appendChild(groupTd);
      tbody.appendChild(groupTr);
    }

    const tr = document.createElement("tr");

    const tdLabel = document.createElement("td");
    tdLabel.textContent = c.label || c.id || "—";

    const tdStatus = document.createElement("td");
    tdStatus.className = "col-num";
    const pill = document.createElement("span");
    pill.className = DIAG_STATUS_BADGE[c.status] || "badge badge-muted";
    pill.textContent = String(c.status || "unknown").toUpperCase();
    tdStatus.appendChild(pill);

    const tdDetail = document.createElement("td");
    tdDetail.className = "diag-detail";
    tdDetail.textContent = c.detail || "—";
    if (c.hint) {
      const hint = document.createElement("div");
      hint.className = "diag-hint";
      hint.textContent = c.hint;
      tdDetail.appendChild(hint);
    }

    const tdLatency = document.createElement("td");
    tdLatency.className = "col-num diag-latency";
    tdLatency.textContent = Number.isFinite(c.latency_ms) ? `${c.latency_ms} ms` : "—";

    tr.append(tdLabel, tdStatus, tdDetail, tdLatency);
    tbody.appendChild(tr);
  }
}

async function runDiagnostics() {
  const btn = $("run-diagnostics-btn");
  if (!btn) return;
  btn.disabled = true;
  btn.textContent = "Running…";
  $("diagnostics-tbody").innerHTML =
    `<tr><td colspan="4" class="empty-cell">Probing Supabase, Redis, Resend and the AI provider…</td></tr>`;
  $("diag-summary").classList.add("hidden");

  const payload = {};
  const overrides = {
    llm_base_url: $("diag-llm-base-url")?.value.trim(),
    llm_api_key: $("diag-llm-api-key")?.value.trim(),
    redis_url: $("diag-redis-url")?.value.trim(),
    redis_token: $("diag-redis-token")?.value.trim(),
    resend_api_key: $("diag-resend-key")?.value.trim(),
    email_test_to: $("diag-email-to")?.value.trim(),
  };
  for (const [k, v] of Object.entries(overrides)) {
    if (v) payload[k] = v;
  }

  try {
    const res = await api("/api/diagnostics", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    renderDiagnostics(res);
    if (res?.summary?.fail > 0) {
      showToast(`${res.summary.fail} check(s) failed — see Diagnostics`, true);
    } else if (res?.summary?.warn > 0) {
      showToast(`Diagnostics finished with ${res.summary.warn} warning(s)`);
    } else {
      showToast("All connectivity checks passed");
    }
  } catch (err) {
    $("diag-summary").classList.add("hidden");
    $("diagnostics-tbody").innerHTML = "";
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 4;
    td.className = "empty-cell";
    td.textContent = `Diagnostics failed: ${err.message}`;
    tr.appendChild(td);
    $("diagnostics-tbody").appendChild(tr);
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = "Run All Checks";
  }
}

const DISCOUNT_PLAN_LABELS = {
  "pass-15": "15-Day Pass",
  "pass-30": "Pro Pass",
  "ultra-30": "Ultra Pass",
};

function formatDiscountPercent(pct) {
  const n = Number(pct);
  if (!Number.isFinite(n)) return "0";
  return n.toFixed(2).replace(/\.?0+$/, "");
}

function fmtDiscountDateTime(iso) {
  if (!iso) return "Never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function isoToLocalDatetimeInput(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function discountUserEmail(userId) {
  const user = state.users.find((u) => u.id === userId);
  return user?.email || userId;
}

function renderDiscounts() {
  const tbody = $("discounts-tbody");
  if (!tbody) return;
  if (state.discountsError) {
    tbody.innerHTML = `<tr><td colspan="7" class="empty-cell">Could not load discounts: ${escapeHtml(state.discountsError)}. Make sure the latest Supabase migration is applied.</td></tr>`;
    return;
  }
  if (!Array.isArray(state.discounts) || state.discounts.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="empty-cell">No discounts yet. Create one above to discount pricing for everyone or selected users.</td></tr>`;
    return;
  }

  const now = Date.now();
  tbody.innerHTML = "";
  for (const d of state.discounts) {
    const expired = d.expires_at && Date.parse(d.expires_at) <= now;
    const planLabels = (Array.isArray(d.plan_ids) ? d.plan_ids : [])
      .map((id) => DISCOUNT_PLAN_LABELS[id] || id);
    const userIds = Array.isArray(d.user_ids) ? d.user_ids : [];
    let audienceHtml = `<span class="badge badge-ok">Global</span>`;
    if (!d.is_global) {
      const emails = userIds.slice(0, 3).map((id) => discountUserEmail(id));
      const more = userIds.length > 3 ? ` +${userIds.length - 3} more` : "";
      audienceHtml = `
        <div><span class="badge badge-active">${userIds.length} user${userIds.length === 1 ? "" : "s"}</span></div>
        <div class="discount-audience-list">${escapeHtml(emails.join(", "))}${more ? escapeHtml(more) : ""}</div>
      `;
    }
    let statusBadge = `<span class="badge badge-ok">Active</span>`;
    if (!d.active) statusBadge = `<span class="badge badge-muted">Paused</span>`;
    else if (expired) statusBadge = `<span class="badge badge-danger">Expired</span>`;

    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>
        <div class="user-email">${escapeHtml(d.name || "Discount")}</div>
        <div class="hint">${d.first_purchase_only ? "First purchase only" : "Always available"}</div>
      </td>
      <td class="mono" style="font-weight:700;">${escapeHtml(formatDiscountPercent(d.percent))}% off</td>
      <td>${audienceHtml}</td>
      <td>${planLabels.map((label) => `<div>${escapeHtml(label)}</div>`).join("") || "—"}</td>
      <td class="mono">${escapeHtml(fmtDiscountDateTime(d.expires_at))}${expired ? ` <span class="badge badge-danger">Expired</span>` : ""}</td>
      <td>${statusBadge}</td>
      <td class="col-actions">
        <div class="row-actions">
          <button type="button" class="btn btn-sm btn-secondary" data-edit-discount>Edit</button>
          <button type="button" class="btn btn-sm btn-secondary" data-toggle-discount>${d.active ? "Pause" : "Resume"}</button>
          <button type="button" class="btn btn-sm btn-danger-ghost" data-delete-discount>Delete</button>
        </div>
      </td>
    `;

    tr.querySelector("[data-edit-discount]").addEventListener("click", () => editDiscount(d));
    tr.querySelector("[data-toggle-discount]").addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        await api("/api/settings?resource=discounts", {
          method: "POST",
          body: JSON.stringify({ action: "toggle", id: d.id, active: !d.active }),
        });
        showToast(`${d.name || "Discount"} ${d.active ? "paused" : "resumed"}`);
        await loadDiscounts();
      } catch (err) {
        showToast(err.message, true);
        btn.disabled = false;
      }
    });
    tr.querySelector("[data-delete-discount]").addEventListener("click", async (e) => {
      if (!confirm(`Delete discount "${d.name || "Discount"}"? This cannot be undone.`)) return;
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        await api("/api/settings?resource=discounts", {
          method: "POST",
          body: JSON.stringify({ action: "delete", id: d.id }),
        });
        showToast(`Deleted discount "${d.name || "Discount"}"`);
        if (discountEditingId === d.id) resetDiscountForm();
        await loadDiscounts();
      } catch (err) {
        showToast(err.message, true);
        btn.disabled = false;
      }
    });

    tbody.appendChild(tr);
  }
}

function renderDiscountSelectedUsers() {
  const box = $("discount-selected-users");
  if (!box) return;
  box.innerHTML = "";
  for (const [userId, email] of discountSelectedUsers.entries()) {
    const chip = document.createElement("span");
    chip.className = "discount-chip";
    const label = document.createElement("span");
    label.textContent = email;
    label.title = userId;
    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.setAttribute("aria-label", `Remove ${email}`);
    removeBtn.textContent = "×";
    removeBtn.addEventListener("click", () => {
      discountSelectedUsers.delete(userId);
      renderDiscountSelectedUsers();
      renderDiscountUserResults();
    });
    chip.append(label, removeBtn);
    box.appendChild(chip);
  }
}

function renderDiscountUserResults() {
  const resultsEl = $("discount-user-results");
  const box = $("discount-users-box");
  if (!resultsEl || !box || box.classList.contains("hidden")) return;
  const q = ($("discount-user-search")?.value || "").trim().toLowerCase();
  const matches = state.users
    .filter((u) => {
      if (!u?.id || discountSelectedUsers.has(u.id)) return false;
      if (!q) return true;
      return String(u.email || "").toLowerCase().includes(q) || String(u.id).toLowerCase().includes(q);
    })
    .slice(0, 30);

  resultsEl.innerHTML = "";
  if (matches.length === 0) {
    const empty = document.createElement("div");
    empty.className = "discount-user-empty";
    empty.textContent =
      state.users.length === 0
        ? "No users loaded yet."
        : q
          ? "No matching users."
          : "All loaded users are already selected.";
    resultsEl.appendChild(empty);
    return;
  }

  for (const user of matches) {
    const email = user.email || "(no email)";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "discount-user-result";
    const emailSpan = document.createElement("span");
    emailSpan.textContent = email;
    const idSpan = document.createElement("span");
    idSpan.className = "discount-user-id";
    idSpan.textContent = user.id.slice(0, 8);
    btn.append(emailSpan, idSpan);
    btn.addEventListener("click", () => {
      discountSelectedUsers.set(user.id, email);
      const search = $("discount-user-search");
      if (search) search.value = "";
      renderDiscountSelectedUsers();
      renderDiscountUserResults();
      search?.focus();
    });
    resultsEl.appendChild(btn);
  }
}

function resetDiscountForm() {
  discountEditingId = null;
  discountSelectedUsers = new Map();
  if ($("discount-id")) $("discount-id").value = "";
  if ($("discount-name")) $("discount-name").value = "";
  if ($("discount-percent")) $("discount-percent").value = "";
  if ($("discount-scope")) $("discount-scope").value = "global";
  if ($("discount-rule")) $("discount-rule").value = "always";
  if ($("discount-expires")) $("discount-expires").value = "";
  if ($("discount-active")) $("discount-active").checked = true;
  document.querySelectorAll('input[name="discount-plan"]').forEach((cb) => {
    cb.checked = true;
  });
  if ($("discount-user-search")) $("discount-user-search").value = "";
  $("discount-users-box")?.classList.add("hidden");
  if ($("discount-save-btn")) $("discount-save-btn").textContent = "Create Discount";
  $("discount-cancel-edit-btn")?.classList.add("hidden");
  renderDiscountSelectedUsers();
  renderDiscountUserResults();
}

function editDiscount(d) {
  discountEditingId = d.id;
  discountSelectedUsers = new Map();
  for (const userId of Array.isArray(d.user_ids) ? d.user_ids : []) {
    discountSelectedUsers.set(userId, discountUserEmail(userId));
  }
  $("discount-id").value = d.id;
  $("discount-name").value = d.name || "";
  $("discount-percent").value = formatDiscountPercent(d.percent);
  $("discount-scope").value = d.is_global ? "global" : "users";
  $("discount-rule").value = d.first_purchase_only ? "first" : "always";
  $("discount-expires").value = isoToLocalDatetimeInput(d.expires_at);
  $("discount-active").checked = Boolean(d.active);
  const selectedPlans = new Set(Array.isArray(d.plan_ids) ? d.plan_ids : []);
  document.querySelectorAll('input[name="discount-plan"]').forEach((cb) => {
    cb.checked = selectedPlans.has(cb.value);
  });
  $("discount-user-search").value = "";
  $("discount-users-box").classList.toggle("hidden", Boolean(d.is_global));
  $("discount-save-btn").textContent = "Save Changes";
  $("discount-cancel-edit-btn").classList.remove("hidden");
  renderDiscountSelectedUsers();
  renderDiscountUserResults();
  $("discounts-panel")?.scrollIntoView({ behavior: "smooth", block: "start" });
  $("discount-name")?.focus({ preventScroll: true });
}

async function loadDiscounts() {
  const res = await api("/api/settings?resource=discounts");
  state.discounts = res.discounts || [];
  state.discountsError = "";
  renderDiscounts();
  return res;
}

$("discount-scope")?.addEventListener("change", () => {
  const specific = $("discount-scope").value === "users";
  $("discount-users-box")?.classList.toggle("hidden", !specific);
  if (specific) {
    renderDiscountSelectedUsers();
    renderDiscountUserResults();
  }
});

$("discount-user-search")?.addEventListener("input", renderDiscountUserResults);
$("discount-cancel-edit-btn")?.addEventListener("click", resetDiscountForm);

$("discounts-refresh-btn")?.addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  try {
    await loadDiscounts();
    showToast("Discounts refreshed");
  } catch (err) {
    state.discountsError = err.message;
    renderDiscounts();
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});

$("discount-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = $("discount-save-btn");
  const name = $("discount-name").value.trim();
  const percent = Number($("discount-percent").value);
  const isGlobal = $("discount-scope").value === "global";
  const firstOnly = $("discount-rule").value === "first";
  const planIds = Array.from(document.querySelectorAll('input[name="discount-plan"]:checked')).map(
    (el) => el.value,
  );
  const expiresRaw = $("discount-expires").value.trim();
  const active = $("discount-active").checked;
  const userIds = Array.from(discountSelectedUsers.keys());

  if (!name) {
    showToast("Enter a discount name.", true);
    $("discount-name").focus();
    return;
  }
  if (!Number.isFinite(percent) || percent <= 0 || percent >= 100) {
    showToast("Percent must be between 1 and 99.99.", true);
    $("discount-percent").focus();
    return;
  }
  if (planIds.length === 0) {
    showToast("Select at least one eligible plan.", true);
    return;
  }
  if (!isGlobal && userIds.length === 0) {
    showToast("Select at least one user, or choose Global.", true);
    return;
  }
  let expiresAt = null;
  if (expiresRaw) {
    const parsed = new Date(expiresRaw);
    if (Number.isNaN(parsed.getTime())) {
      showToast("Invalid expiration date.", true);
      return;
    }
    expiresAt = parsed.toISOString();
  }

  const editing = Boolean(discountEditingId);
  btn.disabled = true;
  try {
    await api("/api/settings?resource=discounts", {
      method: "POST",
      body: JSON.stringify({
        action: editing ? "update" : "create",
        ...(editing ? { id: discountEditingId } : {}),
        name,
        percent,
        is_global: isGlobal,
        first_purchase_only: firstOnly,
        plan_ids: planIds,
        expires_at: expiresAt,
        active,
        user_ids: isGlobal ? [] : userIds,
      }),
    });
    showToast(editing ? "Discount updated" : "Discount created");
    resetDiscountForm();
    await loadDiscounts();
  } catch (err) {
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});

async function loadAll() {
  setGlobalError(null);
  try {
    const [settings, usersRes, devicesRes, paymentsRes, discountsRes, codesRes, waitlistRes, sponsorsRes, broadcastRes, errorReportsRes, powerUsersRes, analyticsRes, abuseRes, proxyCreditsRes] = await Promise.all([
      api("/api/settings"),
      api("/api/users"),
      api("/api/devices").catch(() => ({ devices: [] })),
      api("/api/payments").catch((err) => ({ requests: [], pending_count: 0, _error: err.message })),
      api("/api/settings?resource=discounts").catch((err) => ({ discounts: [], _error: err.message })),
      api("/api/codes").catch(() => ({ codes: [] })),
      api("/api/waitlist").catch(() => ({ entries: [] })),
      api("/api/sponsors").catch(() => ({ sponsors: [], pending_count: 0 })),
      api("/api/broadcast").catch(() => null),
      api("/api/error-reports"),
      loadPowerUsers().catch((err) => ({ error: err.message })),
      loadAnalytics().catch((err) => ({ error: err.message })),
      loadAbuseMonitor().catch((err) => ({ error: err.message })),
      api("/api/proxy-credits").catch((err) => ({ error: err.message })),
    ]);
    renderSettings(settings);
    state.users = usersRes.users || [];
    renderUsers();
    renderPowerUsers(powerUsersRes);
    renderAnalytics(analyticsRes);
    renderAbuseMonitor(abuseRes);
    renderProxyCredits(proxyCreditsRes);
    renderDevices(devicesRes.devices || []);
    renderPayments(paymentsRes.requests || [], paymentsRes.pending_count || 0);
    state.discounts = discountsRes.discounts || [];
    state.discountsError = discountsRes._error || "";
    renderDiscounts();
    renderFinancialKpis(paymentsRes.financial_kpis, paymentsRes._error);
    renderCodes(codesRes.codes || []);
    renderWaitlist(waitlistRes.entries || []);
    renderSponsors(sponsorsRes.sponsors || []);
    renderErrorReports(errorReportsRes.reports || []);
    if (broadcastRes) renderBroadcastMeta(broadcastRes);
  } catch (err) {
    setGlobalError(
      `Failed to load Supabase data: ${err.message}. Make sure the latest Supabase migrations are applied and SUPABASE_SERVICE_ROLE_KEY is set in Vercel.`,
    );
  }
}

function renderFinancialKpis(kpi, errorMsg) {
  const revEl = $("metric-rev-30d");
  const cogsEl = $("metric-cogs-30d");
  const marginEl = $("metric-margin-30d");
  const unitsEl = $("metric-units-30d");
  const els = [revEl, cogsEl, marginEl, unitsEl].filter(Boolean);

  if (!kpi) {
    for (const el of els) {
      el.textContent = errorMsg ? "Error" : "—";
      el.style.color = errorMsg ? "var(--danger, #ef4444)" : "";
      el.title = errorMsg ? `Failed to load financial KPIs: ${errorMsg}` : "";
    }
    return;
  }

  const revMyr = Number(kpi.gross_revenue_myr || 0);
  const cogsMyr = Number(kpi.est_cogs_myr || 0);
  const cogsUsd = Number(kpi.est_cogs_usd || 0);
  const marginPct = Number(kpi.est_gross_margin_pct ?? 0);
  const units = Number(kpi.total_units_30d || 0);
  const cogsRate = Number(kpi.cogs_usd_per_million_units ?? 0.5);
  const myrPerUsd = Number(kpi.myr_per_usd ?? 4.45);
  const paymentCount = Number(kpi.approved_payments_count || 0);
  const chargeCount = Number(kpi.token_charge_count || 0);

  if (revEl) {
    revEl.textContent = `RM ${revMyr.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    revEl.style.color = "";
    revEl.title = `${paymentCount.toLocaleString("en-US")} approved/converted payment(s) in the last ${kpi.window_days || 30} days`;
  }
  if (cogsEl) {
    cogsEl.textContent = `RM ${cogsMyr.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ($${cogsUsd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })})`;
    cogsEl.style.color = "";
    cogsEl.title = `${units.toLocaleString("en-US")} units × $${cogsRate}/1M units × RM ${myrPerUsd}/USD`;
  }
  if (marginEl) {
    marginEl.textContent = `${marginPct.toFixed(1)}%`;
    marginEl.style.color =
      marginPct >= 50 ? "var(--ok, #22c55e)" : marginPct >= 0 ? "var(--warn, #f59e0b)" : "var(--danger, #ef4444)";
    marginEl.title = `Gross margin = (RM ${revMyr.toFixed(2)} - RM ${cogsMyr.toFixed(2)}) / RM ${revMyr.toFixed(2)}`;
  }
  if (unitsEl) {
    unitsEl.textContent =
      units >= 1_000_000_000
        ? `${(units / 1_000_000_000).toFixed(2)}B`
        : units >= 1_000_000
          ? `${(units / 1_000_000).toFixed(2)}M`
          : units.toLocaleString("en-US");
    unitsEl.style.color = "";
    unitsEl.title = `${units.toLocaleString("en-US")} quota units across ${chargeCount.toLocaleString("en-US")} token charge(s)`;
  }
}

function renderPowerUsers(result) {
  const tbody = $("power-users-tbody");
  if (!tbody) return;
  if (result?.error) {
    tbody.innerHTML = `<tr><td colspan="5" class="empty-cell">Could not load power users: ${escapeHtml(result.error)}</td></tr>`;
    return;
  }
  const usersById = new Map(state.users.map((user) => [user.id, user]));
  const rows = result?.users || [];
  if (rows.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" class="empty-cell">No token usage in this time range.</td></tr>`;
    return;
  }
  tbody.innerHTML = rows.map((row, index) => {
    const user = usersById.get(row.user_id);
    const email = user?.email || "Unavailable user";
    const platform = user ? formatPlatformBadge(user.signup_platform) : `<span class="hint">—</span>`;
    return `<tr>
      <td class="mono">${index + 1}</td>
      <td><div class="user-email">${escapeHtml(email)}</div><div class="user-id">${escapeHtml(row.user_id)}</div></td>
      <td>${platform}</td>
      <td class="mono">${Number(row.token_units || 0).toLocaleString("en-US")}</td>
      <td class="mono">${Number(row.turns || 0).toLocaleString("en-US")}</td>
    </tr>`;
  }).join("");
}

async function loadPowerUsers() {
  const range = $("power-users-range")?.value || "24h";
  const params = new URLSearchParams({ range });
  if (range === "custom") {
    params.set("from", $("power-users-from").value);
    params.set("to", $("power-users-to").value);
  }
  const result = await api(`/api/power-users?${params}`);
  renderPowerUsers(result);
  return result;
}

function renderErrorReports(reports = state.errorReports) {
  const tbody = $("error-reports-tbody");
  if (!tbody) return;
  state.errorReports = reports || [];
  const newCount = state.errorReports.filter((report) => report.status === "new").length;
  const badge = $("error-report-count-badge");
  if (badge) badge.textContent = `${newCount} new`;
  updateSidebarBadge("nav-badge-errors", newCount, {
    alertWhenPositive: true,
    hideWhenZero: true,
  });

  const filter = ($("error-reports-filter")?.value || "all").trim().toLowerCase();
  const filtered = state.errorReports.filter((r) => {
    if (filter === "new") return r.status === "new";
    if (filter === "reviewed") return r.status !== "new";
    return true;
  });

  tbody.replaceChildren();
  if (filtered.length === 0) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 6;
    cell.className = "empty-cell";
    cell.textContent = state.errorReports.length === 0 ? "No user error reports yet." : "No matching error reports.";
    row.appendChild(cell);
    tbody.appendChild(row);
    renderPaginationBar("error-reports-pagination", {
      page: 1,
      pageSize: state.ui.errorReportsPageSize,
      total: 0,
      itemLabel: "reports",
      onPageChange: () => {},
    });
    return;
  }

  const pageSize = state.ui.errorReportsPageSize;
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  if (state.ui.errorReportsPage > totalPages) state.ui.errorReportsPage = totalPages;
  if (state.ui.errorReportsPage < 1) state.ui.errorReportsPage = 1;
  const startIdx = (state.ui.errorReportsPage - 1) * pageSize;
  const pageItems = filtered.slice(startIdx, startIdx + pageSize);

  for (const report of pageItems) {
    const row = document.createElement("tr");
    const received = document.createElement("td");
    received.textContent = report.created_at ? new Date(report.created_at).toLocaleString() : "—";

    const platform = document.createElement("td");
    platform.textContent = String(report.platform || "—").toUpperCase();

    const context = document.createElement("td");
    context.textContent = [report.path, report.context, report.app_version]
      .filter(Boolean)
      .join(" · ") || "—";

    const message = document.createElement("td");
    message.className = "error-report-message";
    message.textContent = report.message || "—";

    const status = document.createElement("td");
    const statusBadge = document.createElement("span");
    statusBadge.className = report.status === "new" ? "badge badge-warn" : "badge";
    statusBadge.textContent = report.status === "new" ? "NEW" : "REVIEWED";
    status.appendChild(statusBadge);
    const notificationBadge = document.createElement("span");
    notificationBadge.className = report.notification_sent ? "badge badge-ok" : "badge badge-danger";
    notificationBadge.textContent = report.notification_sent ? "EMAIL SENT" : "INBOX ONLY";
    status.appendChild(notificationBadge);

    const action = document.createElement("td");
    action.className = "col-actions";
    if (report.status === "new") {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "btn btn-sm btn-secondary";
      button.textContent = "Mark reviewed";
      button.addEventListener("click", async () => {
        button.disabled = true;
        try {
          await api("/api/error-reports", {
            method: "PATCH",
            body: JSON.stringify({ id: report.id, status: "reviewed" }),
          });
          renderErrorReports(
            state.errorReports.map((item) =>
              item.id === report.id ? { ...item, status: "reviewed" } : item,
            ),
          );
          showToast("Error report marked reviewed");
        } catch (err) {
          showToast(err.message, true);
          button.disabled = false;
        }
      });
      action.appendChild(button);
    } else {
      action.textContent = "—";
    }

    row.append(received, platform, context, message, status, action);
    tbody.appendChild(row);
  }

  renderPaginationBar("error-reports-pagination", {
    page: state.ui.errorReportsPage,
    pageSize,
    total: filtered.length,
    itemLabel: "reports",
    onPageChange: (nextPage) => {
      state.ui.errorReportsPage = nextPage;
      renderErrorReports();
    },
  });
}

// Event bindings
$("ai-enabled-toggle").addEventListener("change", async (e) => {
  const ai_enabled = e.target.checked;
  try {
    const updated = await api("/api/settings", {
      method: "POST",
      body: JSON.stringify({ ai_enabled }),
    });
    renderSettings(updated);
    showToast(ai_enabled ? "AI is now ONLINE" : "AI is now PAUSED");
  } catch (err) {
    e.target.checked = !ai_enabled;
    showToast(err.message, true);
  }
});

async function setCaptchaEnabled(captcha_enabled) {
  const toggle = $("captcha-enabled-toggle");
  const btn = $("reenable-captcha-btn");
  if (toggle) toggle.disabled = true;
  if (btn) btn.disabled = true;
  try {
    const updated = await api("/api/settings", {
      method: "POST",
      body: JSON.stringify({ captcha_enabled }),
    });
    renderSettings(updated);
    showToast(
      captcha_enabled
        ? "Website CAPTCHA is now ENABLED"
        : "Website CAPTCHA is now DISABLED (testing mode)",
    );
  } catch (err) {
    if (toggle) toggle.checked = !captcha_enabled;
    showToast(err.message, true);
  } finally {
    if (toggle) toggle.disabled = false;
    if (btn) btn.disabled = false;
  }
}

$("captcha-enabled-toggle")?.addEventListener("change", (e) => {
  setCaptchaEnabled(e.target.checked);
});

$("reenable-captcha-btn")?.addEventListener("click", () => {
  setCaptchaEnabled(true);
});

$("save-provider-btn").addEventListener("click", async () => {
  const btn = $("save-provider-btn");
  btn.disabled = true;
  try {
    const payload = {
      llm_base_url: $("llm-base-url").value.trim(),
      llm_default_model: $("llm-default-model").value.trim(),
      free_starter_quota: Math.max(0, Math.floor(Number($("free-starter-quota").value) || 0)),
      pass_15_quota: Math.max(0, Math.floor(Number($("pass-15-quota").value) || 0)),
      pass_30_quota: Math.max(0, Math.floor(Number($("pass-30-quota").value) || 0)),
      ultra_30_quota: Math.max(0, Math.floor(Number($("ultra-30-quota").value) || 0)),
      coin_quota_units: Math.max(1, Math.floor(Number($("coin-quota-units").value) || 1000000)),
      default_token_multiplier: Math.max(0, Number($("default-token-multiplier").value) || 1),
      free_rpm: Number($("free-rpm").value),
      paid_rpm: Number($("paid-rpm").value),
      free_burst_10s: Number($("free-burst-10s").value),
      paid_burst_10s: Number($("paid-burst-10s").value),
      free_tpm: Number($("free-tpm").value),
      paid_tpm: Number($("paid-tpm").value),
      free_max_concurrency: Number($("free-max-concurrency").value),
      paid_max_concurrency: Number($("paid-max-concurrency").value),
      free_max_input_tokens: Number($("free-max-input-tokens").value),
      paid_max_input_tokens: Number($("paid-max-input-tokens").value),
      free_max_output_tokens: Number($("free-max-output-tokens").value),
      paid_max_output_tokens: Number($("paid-max-output-tokens").value),
      free_thinking_enabled: $("free-thinking-enabled").checked,
      paid_thinking_enabled: $("paid-thinking-enabled").checked,
      ultra_thinking_enabled: $("ultra-thinking-enabled").checked,
      ip_chat_rpm: Number($("ip-chat-rpm").value),
      global_chat_rpm: Number($("global-chat-rpm").value),
      global_daily_token_limit: Number($("global-daily-token-limit").value),
      queue_enabled: $("queue-enabled").checked,
      queue_default_provider_concurrency: Number($("queue-default-concurrency").value),
      queue_free_reserved_pct: Number($("queue-free-reserved-pct").value),
      queue_sse_wait_secs: Number($("queue-sse-wait-secs").value),
      queue_max_depth: Number($("queue-max-depth").value),
      queue_provider_overrides: $("queue-provider-overrides").value.trim() || "{}",
      payment_link: $("payment-link").value.trim(),
      topup_paused: $("topup-paused").checked,
      paygate_enabled: $("paygate-enabled").checked,
      referral_enabled: $("referral-enabled").checked,
      referral_inviter_coins: Number($("referral-inviter-coins").value) || 0,
      referral_invitee_coins: Number($("referral-invitee-coins").value) || 0,
      pass_15_coin_cost: Math.max(1, Math.floor(Number($("pass-15-coin-cost").value) || 15)),
      pass_30_coin_cost: Math.max(1, Math.floor(Number($("pass-30-coin-cost").value) || 29)),
      min_app_version: $("min-android-version").value.trim(),
      force_update: $("android-force-update").checked,
      min_cli_version: $("min-cli-version").value.trim(),
      cli_force_update: $("cli-force-update").checked,
      min_desktop_version: $("min-desktop-version").value.trim(),
      desktop_force_update: $("desktop-force-update").checked,
      version_block_message: $("version-block-message").value.trim(),
    };
    const typedKey = $("llm-api-key").value.trim();
    if (typedKey) payload.llm_api_key = typedKey;

    const updated = await api("/api/settings", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    renderSettings(updated);
    showToast("Provider & billing settings saved");
  } catch (err) {
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});

$("clear-key-btn").addEventListener("click", async () => {
  if (!confirm("Clear the stored LLM API key? Chat will fall back to Supabase env secret (or stop if unset).")) {
    return;
  }
  try {
    const updated = await api("/api/settings", {
      method: "POST",
      body: JSON.stringify({ clear_api_key: true }),
    });
    renderSettings(updated);
    showToast("Stored API key cleared");
  } catch (err) {
    showToast(err.message, true);
  }
});

$("toggle-key-vis").addEventListener("click", () => {
  const inp = $("llm-api-key");
  const isPass = inp.type === "password";
  inp.type = isPass ? "text" : "password";
  $("toggle-key-vis").textContent = isPass ? "Hide" : "Show";
});

$("test-llm-btn").addEventListener("click", async () => {
  const btn = $("test-llm-btn");
  const box = $("test-result");
  btn.disabled = true;
  box.className = "inline-status";
  box.textContent = "Testing provider connection…";
  box.classList.remove("hidden");
  try {
    const res = await api("/api/settings", {
      method: "POST",
      body: JSON.stringify({
        action: "test_llm",
        llm_base_url: $("llm-base-url").value.trim(),
        llm_api_key: $("llm-api-key").value.trim() || undefined,
      }),
    });
    if (res.ok) {
      box.className = "inline-status ok";
      box.textContent = `Connected (HTTP ${res.status}, ${res.latency_ms} ms).`;
    } else {
      box.className = "inline-status err";
      box.textContent = `Connection failed${res.status ? ` (HTTP ${res.status})` : ""}: ${res.error}`;
    }
  } catch (err) {
    box.className = "inline-status err";
    box.textContent = `Test error: ${err.message}`;
  } finally {
    btn.disabled = false;
  }
});

document.querySelectorAll(".preset-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    $("llm-base-url").value = btn.dataset.url;
    $("llm-default-model").value = btn.dataset.model;
    showToast(`Applied ${btn.textContent} preset (click Save Settings)`);
  });
});

$("add-model-btn").addEventListener("click", () => {
  state.models.push({
    id: "",
    label: "",
    context_window: 128000,
    token_multiplier: 1,
    paid_only: false,
    ultra_only: false,
    free_unlimited: false,
    requires_data_consent: false,
    main_agent_only: false,
    secret_daily_token_limit: 0,
    secret_daily_request_limit: 0,
    fallbacks: [],
    free_pool_models: [],
  });
  renderModels();
});

function serializeModelsForSave(list = state.models) {
  return list.map(({ has_api_key, api_key_masked, _fallbacksOpen, fallbacks, free_pool_models, ...m }) => ({
    ...m,
    label: (m.display_name || "").trim() || m.label || m.id,
    fallbacks: (Array.isArray(fallbacks) ? fallbacks : [])
      .slice(0, MAX_MODEL_FALLBACKS)
      .map(({ has_api_key: _h, api_key_masked: _m, ...fb }) => fb),
    free_pool_models: (Array.isArray(free_pool_models) ? free_pool_models : [])
      .slice(0, MAX_FREE_POOL_MODELS)
      .map((item) => ({
        id: String(item?.id || "").trim(),
        label: String(item?.label || "").trim(),
        active: Boolean(item?.active),
        note: String(item?.note || "").trim(),
      }))
      .filter((item) => item.id),
  }));
}

$("save-models-btn").addEventListener("click", async () => {
  const btn = $("save-models-btn");
  btn.disabled = true;
  try {
    const updated = await api("/api/settings", {
      method: "POST",
      body: JSON.stringify({
        models: serializeModelsForSave(state.models),
      }),
    });
    renderSettings(updated);
    showToast("Model catalog saved");
  } catch (err) {
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});

const addChatModelBtn = $("add-chat-model-btn");
if (addChatModelBtn) {
  addChatModelBtn.addEventListener("click", () => {
    state.chat_models.push({
      id: "",
      label: "",
      context_window: 128000,
      token_multiplier: 1,
      paid_only: false,
      ultra_only: false,
      free_unlimited: false,
      requires_data_consent: false,
    main_agent_only: false,
      secret_daily_token_limit: 0,
      secret_daily_request_limit: 0,
      fallbacks: [],
      free_pool_models: [],
    });
    renderChatModels();
  });
}

const saveChatModelsBtn = $("save-chat-models-btn");
if (saveChatModelsBtn) {
  saveChatModelsBtn.addEventListener("click", async () => {
    saveChatModelsBtn.disabled = true;
    try {
      const updated = await api("/api/settings", {
        method: "POST",
        body: JSON.stringify({
          chat_models: serializeModelsForSave(state.chat_models),
        }),
      });
      renderSettings(updated);
      showToast("Chat Mode models saved");
    } catch (err) {
      showToast(err.message, true);
    } finally {
      saveChatModelsBtn.disabled = false;
    }
  });
}

const addFreePoolBtn = $("add-free-pool-btn");
if (addFreePoolBtn) {
  addFreePoolBtn.addEventListener("click", () => {
    const freeIdx = findOpenmiFreeModelIndex();
    if (freeIdx < 0) return;
    if (!Array.isArray(state.models[freeIdx].free_pool_models)) {
      state.models[freeIdx].free_pool_models = [];
    }
    if (state.models[freeIdx].free_pool_models.length >= MAX_FREE_POOL_MODELS) return;
    const isFirst = state.models[freeIdx].free_pool_models.length === 0;
    state.models[freeIdx].free_pool_models.push({
      id: isFirst ? String(state.models[freeIdx].id || "") : "",
      label: "",
      active: isFirst,
      note: "",
    });
    renderFreePoolEditor();
  });
}

const saveFreePoolBtn = $("save-free-pool-btn");
if (saveFreePoolBtn) {
  saveFreePoolBtn.addEventListener("click", async () => {
    saveFreePoolBtn.disabled = true;
    try {
      const updated = await api("/api/settings", {
        method: "POST",
        body: JSON.stringify({
          models: serializeModelsForSave(),
        }),
      });
      renderSettings(updated);
      showToast("Openmi Free pool saved — live on /models");
    } catch (err) {
      showToast(err.message, true);
    } finally {
      saveFreePoolBtn.disabled = false;
    }
  });
}

function formatCompactTokens(n) {
  const v = Math.max(0, Math.floor(Number(n) || 0));
  if (v >= 1_000_000_000) return `${parseFloat((v / 1_000_000_000).toFixed(2))}B`;
  if (v >= 1_000_000) return `${parseFloat((v / 1_000_000).toFixed(2))}M`;
  if (v >= 1_000) return `${parseFloat((v / 1_000).toFixed(1))}K`;
  return v.toLocaleString();
}

function parseTokenAmount(raw) {
  const cleaned = String(raw ?? "").trim().replaceAll(",", "").replaceAll("_", "");
  if (!cleaned) return null;
  const match = cleaned.match(/^(\d+(?:\.\d+)?)\s*([kmb])?$/i);
  if (!match) return null;
  const base = Number(match[1]);
  if (!Number.isFinite(base) || base <= 0) return null;
  const suffix = (match[2] || "").toLowerCase();
  const mult = suffix === "b" ? 1_000_000_000 : suffix === "m" ? 1_000_000 : suffix === "k" ? 1_000 : 1;
  return Math.floor(base * mult);
}

function computePoolPct(remaining, total) {
  const r = Math.max(0, Number(remaining) || 0);
  const t = Math.max(0, Number(total) || 0);
  if (t <= 0 || r <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((r / t) * 100)));
}

function updateFreePoolBudgetPreview() {
  const preview = $("fp-preview-pct");
  const remInput = $("fp-remaining-input");
  const totInput = $("fp-total-input");
  if (!preview || !remInput || !totInput) return;
  const r = Number(remInput.value);
  const t = Number(totInput.value);
  if (!Number.isFinite(r) || !Number.isFinite(t) || r < 0 || t < 0) {
    preview.textContent = "";
    return;
  }
  const pct = computePoolPct(r, t);
  preview.textContent = `(will display ${pct}% on site)`;
}

function renderFreePoolMeter(s) {
  const dot = $("fp-meter-dot");
  const pctEl = $("fp-meter-pct");
  const badge = $("fp-meter-badge");
  const track = $("fp-meter-bar-track");
  const fill = $("fp-meter-bar-fill");
  const remEl = $("fp-stat-remaining");
  const remExactEl = $("fp-stat-remaining-exact");
  const totEl = $("fp-stat-total");
  const totExactEl = $("fp-stat-total-exact");
  const usedEl = $("fp-stat-used");
  const usedExactEl = $("fp-stat-used-exact");
  const remInput = $("fp-remaining-input");
  const totInput = $("fp-total-input");
  if (!pctEl || !fill) return;

  const total = Math.max(0, Math.floor(Number(s?.free_pool_total_tokens ?? 100_000_000)));
  const remaining = Math.max(0, Math.floor(Number(s?.free_pool_remaining_tokens ?? 100_000_000)));
  const used = Math.max(0, total - remaining);
  const pct =
    typeof s?.free_pool_availability_pct === "number" && Number.isFinite(s.free_pool_availability_pct)
      ? Math.max(0, Math.min(100, Math.round(s.free_pool_availability_pct)))
      : computePoolPct(remaining, total);

  pctEl.textContent = `${pct}%`;
  fill.style.width = `${pct}%`;
  if (track) track.setAttribute("aria-valuenow", String(pct));

  dot?.classList.remove("is-available", "is-busy", "is-limited");
  fill.classList.remove("is-busy", "is-limited");
  badge?.classList.remove("badge-active", "badge-zero", "badge-banned");

  if (pct >= 70) {
    dot?.classList.add("is-available");
    badge?.classList.add("badge-active");
    if (badge) badge.textContent = "Available";
  } else if (pct >= 30) {
    dot?.classList.add("is-busy");
    fill.classList.add("is-busy");
    badge?.classList.add("badge-zero");
    if (badge) badge.textContent = "Busy";
  } else {
    dot?.classList.add("is-limited");
    fill.classList.add("is-limited");
    badge?.classList.add("badge-banned");
    if (badge) badge.textContent = "Limited";
  }

  if (remEl) remEl.textContent = formatCompactTokens(remaining);
  if (remExactEl) remExactEl.textContent = `${remaining.toLocaleString()} tokens`;
  if (totEl) totEl.textContent = formatCompactTokens(total);
  if (totExactEl) totExactEl.textContent = `${total.toLocaleString()} tokens`;
  if (usedEl) usedEl.textContent = formatCompactTokens(used);
  if (usedExactEl) usedExactEl.textContent = `${used.toLocaleString()} tokens`;

  if (remInput) remInput.value = String(remaining);
  if (totInput) totInput.value = String(total);
  updateFreePoolBudgetPreview();

  const visible = s?.free_pool_meter_visible !== false;
  const visibleToggle = $("fp-meter-visible-toggle");
  const visibleHint = $("fp-meter-visible-hint");
  if (visibleToggle) visibleToggle.checked = visible;
  if (visibleHint) {
    visibleHint.textContent = visible
      ? "Visible to visitors on /models."
      : "Hidden from visitors on /models.";
  }
}

const fpMeterVisibleToggle = $("fp-meter-visible-toggle");
if (fpMeterVisibleToggle) {
  fpMeterVisibleToggle.addEventListener("change", async (e) => {
    const free_pool_meter_visible = e.target.checked;
    fpMeterVisibleToggle.disabled = true;
    try {
      const updated = await api("/api/settings", {
        method: "POST",
        body: JSON.stringify({ free_pool_meter_visible }),
      });
      renderSettings(updated);
      showToast(
        free_pool_meter_visible
          ? "Free Pool meter is now visible on /models"
          : "Free Pool meter is now hidden from /models",
      );
    } catch (err) {
      fpMeterVisibleToggle.checked = !free_pool_meter_visible;
      showToast(err.message, true);
    } finally {
      fpMeterVisibleToggle.disabled = false;
    }
  });
}

async function runFreePoolAdjustment(payload, successMsg, triggerBtn) {
  if (triggerBtn) triggerBtn.disabled = true;
  try {
    const updated = await api("/api/settings", {
      method: "POST",
      body: JSON.stringify({
        action: "adjust_free_pool",
        ...payload,
      }),
    });
    renderSettings(updated);
    showToast(successMsg);
  } catch (err) {
    showToast(err.message, true);
  } finally {
    if (triggerBtn) triggerBtn.disabled = false;
  }
}

const fpAddBtn = $("fp-add-btn");
if (fpAddBtn) {
  fpAddBtn.addEventListener("click", () => {
    const amt = parseTokenAmount($("fp-delta-input")?.value);
    if (!amt) {
      showToast("Enter a positive token amount (e.g. 5M, 500K, or 1000000)", true);
      return;
    }
    runFreePoolAdjustment(
      { delta: amt },
      `Added ${formatCompactTokens(amt)} tokens to Free Pool`,
      fpAddBtn,
    );
  });
}

const fpDeductBtn = $("fp-deduct-btn");
if (fpDeductBtn) {
  fpDeductBtn.addEventListener("click", () => {
    const amt = parseTokenAmount($("fp-delta-input")?.value);
    if (!amt) {
      showToast("Enter a positive token amount (e.g. 5M, 500K, or 1000000)", true);
      return;
    }
    runFreePoolAdjustment(
      { delta: -amt },
      `Deducted ${formatCompactTokens(amt)} tokens from Free Pool`,
      fpDeductBtn,
    );
  });
}

document.querySelectorAll("[data-fp-delta]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const delta = Number(btn.getAttribute("data-fp-delta"));
    if (!Number.isFinite(delta) || delta === 0) return;
    const label = delta > 0 ? `Added ${formatCompactTokens(delta)}` : `Deducted ${formatCompactTokens(Math.abs(delta))}`;
    runFreePoolAdjustment({ delta }, `${label} tokens on Free Pool`, btn);
  });
});

const fpRefillBtn = $("fp-refill-btn");
if (fpRefillBtn) {
  fpRefillBtn.addEventListener("click", () => {
    runFreePoolAdjustment({ refill: true }, "Free Pool refilled to 100%", fpRefillBtn);
  });
}

const fpEmptyBtn = $("fp-empty-btn");
if (fpEmptyBtn) {
  fpEmptyBtn.addEventListener("click", () => {
    runFreePoolAdjustment({ set_remaining: 0 }, "Free Pool set to 0%", fpEmptyBtn);
  });
}

const fpSaveBudgetBtn = $("fp-save-budget-btn");
if (fpSaveBudgetBtn) {
  fpSaveBudgetBtn.addEventListener("click", () => {
    const rem = Math.floor(Number($("fp-remaining-input")?.value));
    const tot = Math.floor(Number($("fp-total-input")?.value));
    if (!Number.isFinite(rem) || rem < 0 || !Number.isFinite(tot) || tot < 0) {
      showToast("Remaining and Total tokens must be >= 0", true);
      return;
    }
    runFreePoolAdjustment(
      { set_remaining: rem, set_total: tot },
      `Free Pool budget saved (${computePoolPct(rem, tot)}%)`,
      fpSaveBudgetBtn,
    );
  });
}

$("fp-remaining-input")?.addEventListener("input", updateFreePoolBudgetPreview);
$("fp-total-input")?.addEventListener("input", updateFreePoolBudgetPreview);

$("user-search")?.addEventListener("input", () => {
  state.ui.usersPage = 1;
  renderUsers();
});
$("user-platform-filter")?.addEventListener("change", () => {
  state.ui.usersPage = 1;
  renderUsers();
});
$("user-tier-filter")?.addEventListener("change", () => {
  state.ui.usersPage = 1;
  renderUsers();
});
$("user-sort")?.addEventListener("change", () => {
  state.ui.usersPage = 1;
  renderUsers();
});
$("user-page-size")?.addEventListener("change", () => {
  state.ui.usersPage = 1;
  renderUsers();
});
document.querySelectorAll("[data-user-tier-card]").forEach((card) => {
  card.addEventListener("click", () => {
    const tier = card.getAttribute("data-user-tier-card") || "all";
    if ($("user-tier-filter")) $("user-tier-filter").value = tier;
    state.ui.usersPage = 1;
    renderUsers();
  });
});

// Payments, Error Reports & Waitlist filters
$("payments-search")?.addEventListener("input", () => {
  state.ui.paymentsPage = 1;
  renderPayments();
});
$("payments-status-filter")?.addEventListener("change", () => {
  state.ui.paymentsPage = 1;
  renderPayments();
});
$("error-reports-filter")?.addEventListener("change", () => {
  state.ui.errorReportsPage = 1;
  renderErrorReports();
});
$("waitlist-search")?.addEventListener("input", () => {
  state.ui.waitlistPage = 1;
  renderWaitlist();
});
$("waitlist-status-filter")?.addEventListener("change", () => {
  state.ui.waitlistPage = 1;
  renderWaitlist();
});

// User Inspector Slide-Over Drawer
$("drawer-close-btn")?.addEventListener("click", closeUserDrawer);
$("user-drawer-backdrop")?.addEventListener("click", closeUserDrawer);
$("drawer-copy-id")?.addEventListener("click", async () => {
  const id = state.ui.activeDrawerUserId;
  if (!id) return;
  try {
    await navigator.clipboard.writeText(id);
    showToast("Copied user UUID");
  } catch {
    showToast("Could not copy UUID", true);
  }
});

// Sidebar Navigation & Mobile Drawer
document.querySelectorAll("[data-nav-view]").forEach((btn) => {
  btn.addEventListener("click", () => {
    switchView(btn.getAttribute("data-nav-view") || "overview");
  });
});
document.querySelectorAll("[data-jump-view]").forEach((btn) => {
  btn.addEventListener("click", () => {
    switchView(btn.getAttribute("data-jump-view") || "overview");
  });
});
$("sidebar-toggle-btn")?.addEventListener("click", () => {
  const sidebar = $("app-sidebar");
  const backdrop = $("sidebar-backdrop");
  if (!sidebar) return;
  const open = sidebar.classList.toggle("is-open");
  backdrop?.classList.toggle("hidden", !open);
  $("sidebar-toggle-btn")?.setAttribute("aria-expanded", open ? "true" : "false");
});
$("sidebar-backdrop")?.addEventListener("click", closeMobileSidebar);

// Keyboard shortcuts: "/" focuses user search, "Escape" closes drawer/sidebar
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (state.ui.activeDrawerUserId) {
      closeUserDrawer();
      return;
    }
    closeMobileSidebar();
    return;
  }
  if (e.key === "/" && !e.ctrlKey && !e.metaKey && !e.altKey) {
    const tag = (document.activeElement?.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select" || document.activeElement?.isContentEditable) {
      return;
    }
    if ($("app-main")?.classList.contains("hidden")) return;
    e.preventDefault();
    if (state.ui.activeView !== "users") {
      switchView("users");
    }
    $("user-search")?.focus();
    $("user-search")?.select();
  }
});

window.addEventListener("hashchange", () => {
  const hashView = window.location.hash.replace(/^#/, "").trim();
  if (VIEW_META[hashView] && hashView !== state.ui.activeView) {
    switchView(hashView, { pushHash: false });
  }
});

// Restore initial view from hash or localStorage
(() => {
  const hashView = window.location.hash.replace(/^#/, "").trim();
  let savedView = "";
  try {
    savedView = localStorage.getItem("openmi_admin_view") || "";
  } catch {
    savedView = "";
  }
  const initialView = VIEW_META[hashView] ? hashView : VIEW_META[savedView] ? savedView : "overview";
  switchView(initialView, { pushHash: false });
})();
$("power-users-range")?.addEventListener("change", () => {
  const custom = $("power-users-range").value === "custom";
  $("power-users-custom-range").classList.toggle("hidden", !custom);
  if (!custom) {
    loadPowerUsers().catch((err) => renderPowerUsers({ error: err.message }));
  } else {
    const formatDate = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    const today = new Date();
    const to = formatDate(today);
    today.setDate(today.getDate() - 6);
    $("power-users-from").value = formatDate(today);
    $("power-users-to").value = to;
  }
});
$("power-users-refresh")?.addEventListener("click", () => {
  loadPowerUsers().catch((err) => renderPowerUsers({ error: err.message }));
});
$("power-users-apply")?.addEventListener("click", () => {
  loadPowerUsers().catch((err) => renderPowerUsers({ error: err.message }));
});

$("toggle-create-user-btn").addEventListener("click", () => {
  $("create-user-form").classList.toggle("hidden");
});

$("create-user-submit").addEventListener("click", async () => {
  const btn = $("create-user-submit");
  btn.disabled = true;
  try {
    await api("/api/users", {
      method: "POST",
      body: JSON.stringify({
        action: "create_user",
        email: $("new-user-email").value.trim(),
        password: $("new-user-password").value,
        plan: $("new-user-plan").value,
        balance: Number($("new-user-credits").value) || 0,
      }),
    });
    $("new-user-email").value = "";
    $("new-user-password").value = "";
    $("create-user-form").classList.add("hidden");
    showToast("User created");
    await loadAll();
  } catch (err) {
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});

$("purge-devices-btn").addEventListener("click", async () => {
  try {
    await api("/api/devices", {
      method: "POST",
      body: JSON.stringify({ action: "purge_expired" }),
    });
    showToast("Expired device codes cleaned");
    await loadAll();
  } catch (err) {
    showToast(err.message, true);
  }
});

$("run-diagnostics-btn")?.addEventListener("click", runDiagnostics);

$("refresh-btn").addEventListener("click", loadAll);

$("refresh-error-reports-btn")?.addEventListener("click", async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const result = await api("/api/error-reports");
    renderErrorReports(result.reports || []);
  } catch (err) {
    showToast(err.message, true);
  } finally {
    button.disabled = false;
  }
});

$("lock-btn").addEventListener("click", async () => {
  try {
    await api("/api/auth", {
      method: "POST",
      body: JSON.stringify({ action: "logout" }),
    });
  } catch (err) {
    showAuthGate(err.message || "Sign-out could not be confirmed.");
    return;
  }
  showAuthGate("");
});

$("auth-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = $("auth-submit-btn");
  const input = $("auth-passphrase");
  const totpInput = $("auth-totp");
  const passphrase = input.value.trim();
  const totp = totpInput ? totpInput.value.trim() : "";
  if (!passphrase) return;
  btn.disabled = true;
  $("auth-error").classList.add("hidden");
  try {
    await api("/api/auth", {
      method: "POST",
      body: JSON.stringify(totp ? { passphrase, totp } : { passphrase }),
    });
    input.value = "";
    if (totpInput) totpInput.value = "";
    showConsole();
    await loadAll();
  } catch (err) {
    showAuthGate(err.message || "Invalid passphrase.");
  } finally {
    btn.disabled = false;
  }
});

async function bootAuth() {
  try {
    const status = await api("/api/auth");
    const totpField = $("auth-totp-field");
    const totpInput = $("auth-totp");
    if (totpField && totpInput) {
      const needTotp = Boolean(status.totpRequired);
      totpField.classList.toggle("hidden", !needTotp);
      totpInput.required = needTotp;
    }
    if (!status.configured) {
      showAuthGate("ADMIN_PASSPHRASE is not configured in Supabase Secrets.");
      return;
    }
    if (status.authenticated) {
      showConsole();
      await loadAll();
    } else {
      showAuthGate("");
    }
  } catch (err) {
    showAuthGate(err.message || "Unable to verify session.");
  }
}

function renderCodes(codes) {
  const tbody = $("codes-tbody");
  if (!tbody) return;
  if (!Array.isArray(codes) || codes.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-cell">No giveaway codes created yet.</td></tr>`;
    return;
  }

  tbody.innerHTML = "";
  const now = Date.now();
  for (const c of codes) {
    const expired = c.expires_at && Date.parse(c.expires_at) <= now;
    const depleted = c.max_uses !== null && c.max_uses !== undefined && c.uses_count >= c.max_uses;
    let statusBadge = `<span class="badge badge-ok">Active</span>`;
    if (!c.is_active) statusBadge = `<span class="badge badge-muted">Paused</span>`;
    else if (expired) statusBadge = `<span class="badge badge-danger">Expired</span>`;
    else if (depleted) statusBadge = `<span class="badge badge-warn">Depleted</span>`;

    const rewardParts = [];
    if (c.coins > 0) rewardParts.push(`+${c.coins} Coins`);
    if (c.bonus_pass_days > 0) rewardParts.push(`+${c.bonus_pass_days}d Pass`);
    const usageText = c.max_uses ? `${c.uses_count} / ${c.max_uses}` : `${c.uses_count} / ∞`;
    const tierLabel = c.eligible_tier === "free" ? "Free only" : c.eligible_tier === "paid" ? "Paid only" : "Everyone";
    const expLabel = c.expires_at ? `Exp ${fmtShortDate(c.expires_at)}` : "No expiry";

    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>
        <div class="mono" style="font-weight:700;">${escapeHtml(c.code)}</div>
        ${c.note ? `<div class="hint">${escapeHtml(c.note)}</div>` : ""}
      </td>
      <td class="mono">${escapeHtml(rewardParts.join(" · ") || "—")}</td>
      <td class="mono">${escapeHtml(usageText)} <span class="hint">(${c.per_user_limit}/user)</span></td>
      <td>
        <div>${escapeHtml(tierLabel)}</div>
        <div class="hint">${escapeHtml(expLabel)}</div>
      </td>
      <td>${statusBadge}</td>
      <td class="col-actions">
        <div class="row-actions">
          <button type="button" class="btn btn-sm btn-ghost" data-copy-code="${escapeHtml(c.code)}">Copy</button>
          <button type="button" class="btn btn-sm btn-secondary" data-toggle-code>${c.is_active ? "Pause" : "Resume"}</button>
          <button type="button" class="btn btn-sm btn-danger-ghost" data-delete-code>Delete</button>
        </div>
      </td>
    `;

    tr.querySelector("[data-copy-code]").addEventListener("click", async (e) => {
      try {
        await navigator.clipboard.writeText(c.code);
        e.currentTarget.textContent = "Copied";
        setTimeout(() => { e.currentTarget.textContent = "Copy"; }, 1200);
      } catch (_) {}
    });

    tr.querySelector("[data-toggle-code]").addEventListener("click", async (e) => {
      e.currentTarget.disabled = true;
      try {
        await api("/api/codes", {
          method: "POST",
          body: JSON.stringify({ action: "toggle", id: c.id, is_active: !c.is_active }),
        });
        showToast(`${c.code} ${c.is_active ? "paused" : "resumed"}`);
        await loadAll();
      } catch (err) {
        showToast(err.message, true);
        e.currentTarget.disabled = false;
      }
    });

    tr.querySelector("[data-delete-code]").addEventListener("click", async (e) => {
      if (!confirm(`Delete giveaway code ${c.code}?`)) return;
      e.currentTarget.disabled = true;
      try {
        await api("/api/codes", {
          method: "POST",
          body: JSON.stringify({ action: "delete", id: c.id }),
        });
        showToast(`Deleted ${c.code}`);
        await loadAll();
      } catch (err) {
        showToast(err.message, true);
        e.currentTarget.disabled = false;
      }
    });

    tbody.appendChild(tr);
  }
}

$("create-code-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = $("create-code-btn");
  btn.disabled = true;
  try {
    const expiresRaw = $("code-expires").value.trim();
    const res = await api("/api/codes", {
      method: "POST",
      body: JSON.stringify({
        action: "create",
        code: $("code-input").value.trim(),
        coins: Number($("code-coins").value) || 0,
        bonus_pass_days: Number($("code-pass-days").value) || 0,
        max_uses: $("code-max-uses").value.trim() === "" ? null : Number($("code-max-uses").value),
        per_user_limit: Number($("code-per-user").value) || 1,
        eligible_tier: $("code-tier").value,
        expires_at: expiresRaw ? new Date(expiresRaw).toISOString() : null,
        note: $("code-note").value.trim(),
      }),
    });
    $("code-input").value = "";
    $("code-note").value = "";
    showToast(`Created code ${res.code?.code || ""}`);
    await loadAll();
  } catch (err) {
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});

$("refresh-codes-btn")?.addEventListener("click", () => loadAll());

function renderWaitlist(entries = state.waitlist) {
  state.waitlist = entries || [];
  const tbody = $("waitlist-tbody");
  const badge = $("waitlist-count-badge");
  if (!tbody) return;

  const activeCount = state.waitlist.filter((e) => e.status === "active").length;
  if (badge) {
    badge.textContent = `${activeCount} active / ${state.waitlist.length} total`;
  }
  updateSidebarBadge("nav-badge-waitlist", activeCount, { hideWhenZero: true });

  const q = ($("waitlist-search")?.value || "").trim().toLowerCase();
  const statusFilter = ($("waitlist-status-filter")?.value || "all").trim().toLowerCase();
  const filtered = state.waitlist.filter((entry) => {
    if (statusFilter !== "all" && String(entry.status || "").toLowerCase() !== statusFilter) return false;
    if (!q) return true;
    return String(entry.email || "").toLowerCase().includes(q);
  });

  tbody.innerHTML = "";
  if (!filtered.length) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 5;
    td.className = "empty-cell";
    td.textContent = state.waitlist.length === 0 ? "No Windows App waitlist signups yet." : "No matching waitlist entries.";
    tr.appendChild(td);
    tbody.appendChild(tr);
    renderPaginationBar("waitlist-pagination", {
      page: 1,
      pageSize: state.ui.waitlistPageSize,
      total: 0,
      itemLabel: "entries",
      onPageChange: () => {},
    });
    return;
  }

  const pageSize = state.ui.waitlistPageSize;
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  if (state.ui.waitlistPage > totalPages) state.ui.waitlistPage = totalPages;
  if (state.ui.waitlistPage < 1) state.ui.waitlistPage = 1;
  const startIdx = (state.ui.waitlistPage - 1) * pageSize;
  const pageItems = filtered.slice(startIdx, startIdx + pageSize);

  for (const entry of pageItems) {
    const tr = document.createElement("tr");

    const tdEmail = document.createElement("td");
    tdEmail.className = "mono";
    tdEmail.textContent = entry.email || "—";

    const tdStatus = document.createElement("td");
    const pill = document.createElement("span");
    const isActive = entry.status === "active";
    pill.className = isActive ? "badge badge-ok" : "badge badge-danger";
    pill.textContent = isActive ? "ACTIVE" : "CANCELLED";
    tdStatus.appendChild(pill);

    const tdSource = document.createElement("td");
    tdSource.textContent = entry.source || "web";

    const tdCreated = document.createElement("td");
    tdCreated.className = "mono";
    tdCreated.textContent = entry.created_at
      ? new Date(entry.created_at).toLocaleString()
      : "—";

    const tdActions = document.createElement("td");
    tdActions.className = "col-actions";

    const actionBtn = document.createElement("button");
    actionBtn.type = "button";
    actionBtn.className = isActive ? "btn btn-danger btn-sm" : "btn btn-secondary btn-sm";
    actionBtn.textContent = isActive ? "Cancel" : "Reactivate";
    actionBtn.addEventListener("click", async () => {
      actionBtn.disabled = true;
      try {
        await api("/api/waitlist", {
          method: "POST",
          body: JSON.stringify({
            id: entry.id,
            action: isActive ? "cancel" : "reactivate",
          }),
        });
        showToast(
          isActive
            ? `Cancelled waitlist entry for ${entry.email}`
            : `Reactivated waitlist entry for ${entry.email}`,
        );
        await loadAll();
      } catch (err) {
        showToast(err.message, true);
      } finally {
        actionBtn.disabled = false;
      }
    });
    tdActions.appendChild(actionBtn);

    tr.append(tdEmail, tdStatus, tdSource, tdCreated, tdActions);
    tbody.appendChild(tr);
  }

  renderPaginationBar("waitlist-pagination", {
    page: state.ui.waitlistPage,
    pageSize,
    total: filtered.length,
    itemLabel: "entries",
    onPageChange: (nextPage) => {
      state.ui.waitlistPage = nextPage;
      renderWaitlist();
    },
  });
}

$("refresh-waitlist-btn")?.addEventListener("click", () => loadAll());

bootAuth();

// ── CLI Sponsors & Ads ─────────────────────────────────────────────────────
function renderSponsors(sponsors) {
  state.sponsors = sponsors || [];
  const pendingSponsors = state.sponsors.filter((s) => s.status === "pending").length;
  updateSidebarBadge("nav-badge-sponsors", pendingSponsors, {
    alertWhenPositive: true,
    hideWhenZero: true,
  });
  const tbody = $("sponsors-tbody");
  if (!tbody) return;
  if (state.sponsors.length === 0) {
    tbody.innerHTML = `<tr><td colspan="4" class="empty-cell">No sponsor submissions yet.</td></tr>`;
    return;
  }

  tbody.innerHTML = "";
  for (const s of state.sponsors) {
    const badgeClass =
      s.status === "active"
        ? "badge-active"
        : s.status === "rejected"
          ? "badge-banned"
          : "badge-zero";
    const receiptLink = s.receipt_url
      ? `<a href="${escapeAttr(s.receipt_url)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm btn-ghost">Receipt ↗</a>`
      : s.package_id === "house"
        ? `<span class="hint">House Promo</span>`
        : `<span class="hint">No receipt</span>`;

    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>
        <div style="display:flex;flex-direction:column;gap:5px;min-width:240px;">
          <div style="display:flex;gap:6px;">
            <input type="text" class="input" style="width:130px;font-weight:600;" data-sp-brand value="${escapeAttr(s.brand_name)}" maxlength="40" title="Brand name" />
            <input type="url" class="input mono" style="flex:1;" data-sp-url value="${escapeAttr(s.url)}" title="Target URL" />
          </div>
          <input type="text" class="input" data-sp-tagline value="${escapeAttr(s.tagline)}" maxlength="100" title="Tagline" />
          <div class="hint">${escapeHtml(s.contact_email || "")}</div>
        </div>
      </td>
      <td>
        <div><strong>${escapeHtml(s.package_id)}</strong> (${s.days || 7}d) · <span class="mono">RM ${Number(s.amount_myr || 0).toFixed(2)}</span></div>
        <div class="mono hint">${escapeHtml(s.reference || "—")}</div>
        <div style="margin-top:4px;">${receiptLink}</div>
      </td>
      <td>
        <span class="badge ${badgeClass}">${escapeHtml(s.status)}</span>
        <div class="hint">${Number(s.impressions || 0).toLocaleString()} views</div>
        ${s.ends_at ? `<div class="hint">Ends ${fmtShortDate(s.ends_at)}</div>` : ""}
      </td>
      <td class="col-actions">
        <div class="row-actions" style="flex-wrap:wrap;gap:6px;">
          ${
            s.status === "pending"
              ? `<button type="button" class="btn btn-sm btn-primary" data-sp-approve>Approve &amp; Go Live</button>
                 <button type="button" class="btn btn-sm btn-danger-ghost" data-sp-reject>Reject</button>`
              : s.status === "active"
                ? `<button type="button" class="btn btn-sm btn-ghost" data-sp-pause>Pause</button>`
                : s.status === "paused"
                  ? `<button type="button" class="btn btn-sm btn-primary" data-sp-resume>Resume</button>`
                  : ""
          }
          <button type="button" class="btn btn-sm btn-ghost" data-sp-save>Save Edits</button>
          <button type="button" class="btn btn-sm btn-danger-ghost" data-sp-del>Delete</button>
        </div>
      </td>
    `;

    const readEdits = () => ({
      brand_name: tr.querySelector("[data-sp-brand]").value.trim(),
      tagline: tr.querySelector("[data-sp-tagline]").value.trim(),
      url: tr.querySelector("[data-sp-url]").value.trim(),
    });

    const callSponsorApi = async (payload, okMsg, btn) => {
      if (btn) btn.disabled = true;
      try {
        await api("/api/sponsors", { method: "POST", body: JSON.stringify({ id: s.id, ...payload }) });
        showToast(okMsg);
        await loadAll();
      } catch (err) {
        showToast(err.message, true);
        if (btn) btn.disabled = false;
      }
    };

    tr.querySelector("[data-sp-approve]")?.addEventListener("click", (e) =>
      callSponsorApi({ action: "review", decision: "active", days: s.days || 7, ...readEdits() }, `Approved ${s.brand_name} — now live in Openmi!`, e.currentTarget),
    );
    tr.querySelector("[data-sp-reject]")?.addEventListener("click", (e) =>
      callSponsorApi({ action: "review", decision: "rejected" }, `Rejected sponsor ${s.brand_name}`, e.currentTarget),
    );
    tr.querySelector("[data-sp-pause]")?.addEventListener("click", (e) =>
      callSponsorApi({ action: "toggle", status: "paused" }, `Paused ${s.brand_name}`, e.currentTarget),
    );
    tr.querySelector("[data-sp-resume]")?.addEventListener("click", (e) =>
      callSponsorApi({ action: "toggle", status: "active" }, `Resumed ${s.brand_name}`, e.currentTarget),
    );
    tr.querySelector("[data-sp-save]")?.addEventListener("click", (e) =>
      callSponsorApi({ action: "update", ...readEdits() }, `Saved edits for ${s.brand_name}`, e.currentTarget),
    );
    tr.querySelector("[data-sp-del]")?.addEventListener("click", (e) =>
      callSponsorApi({ action: "delete" }, `Deleted sponsor ${s.brand_name}`, e.currentTarget),
    );

    tbody.appendChild(tr);
  }
}

$("house-sponsor-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    await api("/api/sponsors", {
      method: "POST",
      body: JSON.stringify({
        action: "create_house",
        brand_name: $("house-brand").value.trim(),
        tagline: $("house-tagline").value.trim(),
        url: $("house-url").value.trim(),
        days: Number($("house-days").value) || 30,
      }),
    });
    $("house-brand").value = "";
    $("house-tagline").value = "";
    $("house-url").value = "";
    showToast("House ad is now live in Openmi!");
    await loadAll();
  } catch (err) {
    showToast(err.message, true);
  }
});

$("refresh-sponsors-btn")?.addEventListener("click", () => loadAll());

// ── Global Email Broadcast & Compensation ──────────────────────────────────
const BC_AUDIENCE_LABELS = {
  all: "All signed-up users",
  free: "Free users only",
  paid: "Active Paid Pass users",
  ultra: "Active Ultra Pass users",
  unconfirmed: "Unconfirmed email sign-ups",
  waitlist: "Active Waitlist entries",
  all_and_waitlist: "All signed-up users + Active Waitlist",
};

const bcState = {
  meta: null,
  deliveryMode: "batch", // "batch" | "resend_broadcast"
  resendLoaded: false,
  resendSegments: [],
  resendBroadcasts: [],
  pendingSnapshot: null,
  sending: false,
  stopRequested: false,
};

function renderBroadcastMeta(meta) {
  bcState.meta = meta;
  for (const selectId of ["bc-audience", "bc-sync-audience"]) {
    const select = $(selectId);
    if (select && meta?.counts) {
      for (const opt of select.options) {
        const base = BC_AUDIENCE_LABELS[opt.value] || opt.value;
        const count = meta.counts[opt.value];
        opt.textContent = typeof count === "number" ? `${base} (${count.toLocaleString("en-US")})` : base;
      }
    }
  }
  const fromInput = $("bc-from");
  if (fromInput && !fromInput.value.trim() && meta?.default_from) {
    fromInput.value = meta.default_from;
  }
  const fromHelp = $("bc-from-help");
  if (fromHelp && meta?.default_from) {
    fromHelp.innerHTML = `Defaults to <code>${escapeHtml(meta.default_from)}</code> (fallback: <code>${escapeHtml(meta.receipt_from || "")}</code>).`;
  }
  const warn = $("bc-env-warning");
  if (warn) {
    if (meta && meta.resend_configured === false) {
      warn.textContent = "RESEND_API_KEY is not configured in Vercel for admin-panel. Set it in your environment variables before sending.";
      warn.classList.remove("hidden");
    } else {
      warn.classList.add("hidden");
      warn.textContent = "";
    }
  }
  updateBroadcastAudienceSummary();
}

function updateBroadcastAudienceSummary() {
  const summaryEl = $("bc-audience-summary");
  const select = $("bc-audience");
  if (!summaryEl || !select) return;
  const aud = select.value;
  const counts = bcState.meta?.counts;
  if (!counts) {
    summaryEl.textContent = "Click Refresh Counts to load live recipient counts.";
    return;
  }
  const n = counts[aud] ?? 0;
  const label = BC_AUDIENCE_LABELS[aud] || aud;
  summaryEl.textContent = `${n.toLocaleString("en-US")} recipient${n === 1 ? "" : "s"} in "${label}" (banned users excluded).`;
}

function getSelectedResendSegmentLabel() {
  const segId = $("bc-resend-segment")?.value || "";
  const seg = bcState.resendSegments.find((s) => s.id === segId);
  return seg ? `${seg.name} (${seg.id.slice(0, 8)}…)` : segId || "(none)";
}

function updateResendPrimaryButtonLabel() {
  const prepareBtn = $("bc-prepare-send-btn");
  const previewBtn = $("bc-preview-btn");
  const scheduleField = $("bc-resend-schedule-field");
  if (bcState.deliveryMode !== "resend_broadcast") {
    if (prepareBtn) prepareBtn.textContent = "Review & Send Broadcast…";
    if (previewBtn) previewBtn.textContent = "Preview Email & Recipients";
    scheduleField?.classList.add("hidden");
    return;
  }
  if (previewBtn) previewBtn.textContent = "Preview Broadcast Email";
  const sendMode = $("bc-resend-send-mode")?.value || "send";
  scheduleField?.classList.toggle("hidden", sendMode !== "schedule");
  if (!prepareBtn) return;
  if (sendMode === "draft") {
    prepareBtn.textContent = "Save Draft in Resend";
  } else if (sendMode === "schedule") {
    prepareBtn.textContent = "Review & Schedule Broadcast…";
  } else {
    prepareBtn.textContent = "Review & Send Resend Broadcast…";
  }
}

function setBroadcastDeliveryMode(mode) {
  const next = mode === "resend_broadcast" ? "resend_broadcast" : "batch";
  bcState.deliveryMode = next;
  hideBroadcastConfirm();

  const isResend = next === "resend_broadcast";
  $("bc-mode-batch")?.classList.toggle("active", !isResend);
  $("bc-mode-batch")?.setAttribute("aria-selected", String(!isResend));
  $("bc-mode-resend")?.classList.toggle("active", isResend);
  $("bc-mode-resend")?.setAttribute("aria-selected", String(isResend));

  $("bc-resend-box")?.classList.toggle("hidden", !isResend);
  $("bc-resend-comp-note")?.classList.toggle("hidden", !isResend);
  $("bc-resend-history-box")?.classList.toggle("hidden", !isResend);
  $("bc-audience-field")?.classList.toggle("hidden", isResend);
  $("bc-comp-box")?.classList.toggle("hidden", isResend);

  const msgHelp = $("bc-message-help");
  if (msgHelp) {
    msgHelp.innerHTML = isResend
      ? "Blank lines become paragraphs. HTML is escaped safely and wrapped in the Openmi layout with an automatic <code>{{{RESEND_UNSUBSCRIBE_URL}}}</code> footer."
      : "Blank lines become paragraphs. HTML is escaped safely and wrapped in the Openmi branded email layout.";
  }
  const testLabel = $("bc-test-email-label");
  if (testLabel) {
    testLabel.textContent = isResend
      ? "Send a Test Email First (sends a single preview email with unsubscribe footer)"
      : "Send a Test Email First (creates a real test claim link if compensation is set)";
  }

  updateResendPrimaryButtonLabel();

  if (isResend && !bcState.resendLoaded) {
    loadResendBroadcastMeta().catch(() => {});
  }
}

function renderResendSegmentsDropdown(selectedId = "") {
  const select = $("bc-resend-segment");
  if (!select) return;
  const prev = selectedId || select.value;
  select.innerHTML = "";
  if (!bcState.resendSegments.length) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "No segments found — create one on the right";
    select.appendChild(opt);
    return;
  }
  for (const seg of bcState.resendSegments) {
    const opt = document.createElement("option");
    opt.value = seg.id;
    opt.textContent = `${seg.name} (${seg.id.slice(0, 8)}…)`;
    select.appendChild(opt);
  }
  if (prev && bcState.resendSegments.some((s) => s.id === prev)) {
    select.value = prev;
  }
}

function formatBroadcastTimestamp(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString();
}

function renderResendBroadcastHistory() {
  const tbody = $("bc-resend-history-tbody");
  if (!tbody) return;
  const rows = bcState.resendBroadcasts || [];
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="5" class="empty-cell">No Resend Broadcasts found yet.</td></tr>`;
    return;
  }
  const segMap = new Map((bcState.resendSegments || []).map((s) => [s.id, s.name]));
  tbody.innerHTML = rows
    .map((b) => {
      const status = String(b.status || "draft").toLowerCase();
      const badgeClass =
        status === "sent"
          ? "pill pill-green"
          : status === "queued" || status === "sending" || status === "scheduled"
            ? "pill pill-blue"
            : "pill";
      const segName = segMap.get(b.segment_id) || (b.segment_id ? `${b.segment_id.slice(0, 8)}…` : "—");
      const timeLines = [];
      if (b.sent_at) timeLines.push(`Sent: ${formatBroadcastTimestamp(b.sent_at)}`);
      else if (b.scheduled_at) timeLines.push(`Scheduled: ${formatBroadcastTimestamp(b.scheduled_at)}`);
      if (b.created_at) timeLines.push(`Created: ${formatBroadcastTimestamp(b.created_at)}`);
      const isDraft = status === "draft";
      const actionsHtml = isDraft
        ? `<div style="display:flex;gap:6px;justify-content:flex-end;">
            <button type="button" class="btn btn-sm btn-primary bc-resend-row-send" data-id="${escapeHtml(b.id)}" data-name="${escapeHtml(b.name || b.id)}">Send Now</button>
            <button type="button" class="btn btn-sm btn-danger-ghost bc-resend-row-delete" data-id="${escapeHtml(b.id)}" data-name="${escapeHtml(b.name || b.id)}">Delete</button>
          </div>`
        : `<span class="hint">—</span>`;
      return `
        <tr>
          <td>
            <div style="font-weight:600;">${escapeHtml(b.name || "(Untitled)")}</div>
            <div class="hint mono" style="font-size:11px;">${escapeHtml(b.id)}</div>
          </td>
          <td>${escapeHtml(segName)}</td>
          <td><span class="${badgeClass}">${escapeHtml(status)}</span></td>
          <td style="font-size:12px;">${timeLines.map((l) => `<div>${escapeHtml(l)}</div>`).join("") || "—"}</td>
          <td style="text-align:right;">${actionsHtml}</td>
        </tr>
      `;
    })
    .join("");
}

async function loadResendBroadcastMeta(selectedSegmentId = "") {
  const errEl = $("bc-resend-error");
  if (errEl) {
    errEl.classList.add("hidden");
    errEl.textContent = "";
  }
  const data = await api("/api/broadcast", {
    method: "POST",
    body: JSON.stringify({ action: "resend_meta" }),
  });
  bcState.resendLoaded = true;
  bcState.resendSegments = Array.isArray(data.segments) ? data.segments : [];
  bcState.resendBroadcasts = Array.isArray(data.broadcasts) ? data.broadcasts : [];
  renderResendSegmentsDropdown(selectedSegmentId);
  renderResendBroadcastHistory();
  const errMessages = [data.error, data.segments_error, data.broadcasts_error].filter(Boolean);
  if (errEl && errMessages.length) {
    errEl.textContent = errMessages.join(" · ");
    errEl.classList.remove("hidden");
  }
  return data;
}

function formatCompTokens(n) {
  const num = Math.max(0, Math.floor(Number(n) || 0));
  if (num >= 1_000_000 && num % 1_000_000 === 0) return `${num / 1_000_000}M`;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}M`;
  if (num >= 1_000 && num % 1_000 === 0) return `${num / 1_000}K`;
  return num.toLocaleString("en-US");
}

function readBroadcastFormPayload() {
  const rawExpires = String($("bc-comp-expires-days")?.value ?? "").trim();
  const parsedExpires = rawExpires === "" ? 0 : Math.max(0, Math.min(365, Math.floor(Number(rawExpires) || 0)));
  const rawScheduledLocal = $("bc-resend-scheduled-at")?.value.trim() || "";
  let scheduledIso = "";
  if (rawScheduledLocal) {
    const d = new Date(rawScheduledLocal);
    if (!Number.isNaN(d.getTime())) {
      scheduledIso = d.toISOString();
    }
  }
  return {
    delivery_mode: bcState.deliveryMode,
    segment_id: $("bc-resend-segment")?.value.trim() || "",
    broadcast_name: $("bc-resend-name")?.value.trim() || "",
    send_mode: $("bc-resend-send-mode")?.value || "send",
    scheduled_at: scheduledIso,
    audience: $("bc-audience")?.value || "all",
    from: $("bc-from")?.value.trim() || "",
    reply_to: $("bc-reply-to")?.value.trim() || "",
    subject: $("bc-subject")?.value.trim() || "",
    heading: $("bc-heading")?.value.trim() || "",
    message: $("bc-message")?.value.trim() || "",
    cta_label: $("bc-cta-label")?.value.trim() || "",
    cta_url: $("bc-cta-url")?.value.trim() || "",
    comp_tokens: Math.max(0, Math.min(1_000_000_000, Math.floor(Number($("bc-comp-tokens")?.value) || 0))),
    comp_coins: Math.max(0, Math.floor(Number($("bc-comp-coins")?.value) || 0)),
    comp_pass_days: Math.max(0, Math.floor(Number($("bc-comp-pass-days")?.value) || 0)),
    comp_pass_tier: $("bc-comp-pass-tier")?.value === "ultra" ? "ultra" : "paid",
    comp_expires_days: parsedExpires > 0 ? parsedExpires : "",
    comp_note: $("bc-comp-note")?.value.trim() || "",
  };
}

document.querySelectorAll(".bc-mode-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    if (bcState.sending) return;
    setBroadcastDeliveryMode(btn.dataset.bcMode);
  });
});

$("bc-resend-send-mode")?.addEventListener("change", () => {
  updateResendPrimaryButtonLabel();
  hideBroadcastConfirm();
});

$("bc-resend-segment")?.addEventListener("change", () => hideBroadcastConfirm());

$("bc-resend-refresh-btn")?.addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  try {
    await loadResendBroadcastMeta();
    showToast("Resend segments and broadcasts refreshed");
  } catch (err) {
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});

$("bc-resend-history-refresh-btn")?.addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  try {
    await loadResendBroadcastMeta();
    showToast("Resend broadcasts refreshed");
  } catch (err) {
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});

$("bc-resend-create-segment-btn")?.addEventListener("click", async (e) => {
  const input = $("bc-resend-new-segment-name");
  const name = input?.value.trim() || "";
  if (!name) {
    showToast("Enter a segment name first", true);
    input?.focus();
    return;
  }
  const btn = e.currentTarget;
  btn.disabled = true;
  try {
    const res = await api("/api/broadcast", {
      method: "POST",
      body: JSON.stringify({ action: "resend_create_segment", name }),
    });
    if (input) input.value = "";
    const newId = res.segment?.id || "";
    await loadResendBroadcastMeta(newId);
    showToast(`Created Resend segment "${res.segment?.name || name}"`);
  } catch (err) {
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});

$("bc-resend-sync-btn")?.addEventListener("click", async (e) => {
  if (bcState.sending) return;
  const segmentId = $("bc-resend-segment")?.value.trim() || "";
  if (!segmentId) {
    showToast("Select or create a Resend Segment first", true);
    return;
  }
  const audience = $("bc-sync-audience")?.value || "all";
  const btn = e.currentTarget;
  btn.disabled = true;
  bcState.sending = true;
  bcState.stopRequested = false;

  const progressBox = $("bc-progress-box");
  const progressBar = $("bc-progress-bar");
  const progressLabel = $("bc-progress-label");
  const progressStats = $("bc-progress-stats");
  const progressErrors = $("bc-progress-errors");
  const stopBtn = $("bc-stop-btn");
  const prepareBtn = $("bc-prepare-send-btn");

  progressBox?.classList.remove("hidden");
  stopBtn?.classList.remove("hidden");
  if (prepareBtn) prepareBtn.disabled = true;
  if (progressErrors) {
    progressErrors.classList.add("hidden");
    progressErrors.textContent = "";
  }

  try {
    if (progressLabel) progressLabel.textContent = "Loading Supabase recipients to sync…";
    if (progressBar) progressBar.style.width = "0%";
    if (progressStats) progressStats.textContent = "";

    const listRes = await api("/api/broadcast", {
      method: "POST",
      body: JSON.stringify({ action: "audience_recipients", audience }),
    });
    const emails = Array.isArray(listRes.emails) ? listRes.emails : [];
    const total = emails.length;
    if (!total) {
      if (progressLabel) progressLabel.textContent = "No recipients found to sync.";
      showToast("No matching recipients found for this audience", true);
      return;
    }

    const SYNC_CHUNK = 15;
    let processed = 0;
    let totalSynced = 0;
    let totalFailed = 0;
    const allErrorLines = [];

    const updateSyncProgress = (labelText) => {
      const pct = total > 0 ? Math.min(100, Math.round((processed / total) * 100)) : 100;
      if (progressBar) progressBar.style.width = `${pct}%`;
      if (progressLabel) progressLabel.textContent = labelText;
      if (progressStats) {
        progressStats.textContent = `Processed ${processed}/${total} (${pct}%) · Synced ${totalSynced} · Failed ${totalFailed}`;
      }
      if (progressErrors && allErrorLines.length) {
        progressErrors.textContent = allErrorLines.join("\n");
        progressErrors.classList.remove("hidden");
      }
    };

    const totalBatches = Math.ceil(total / SYNC_CHUNK);
    for (let i = 0; i < total; i += SYNC_CHUNK) {
      if (bcState.stopRequested) break;
      const chunk = emails.slice(i, i + SYNC_CHUNK);
      const batchNum = Math.floor(i / SYNC_CHUNK) + 1;
      updateSyncProgress(`Syncing contacts batch ${batchNum} of ${totalBatches} to Resend…`);

      try {
        const res = await api("/api/broadcast", {
          method: "POST",
          body: JSON.stringify({
            action: "resend_sync_contacts",
            segment_id: segmentId,
            emails: chunk,
          }),
        });
        processed += chunk.length;
        totalSynced += Number(res.synced || 0);
        totalFailed += Number(res.failed || 0);
        for (const errItem of res.errors || []) {
          allErrorLines.push(`[sync] ${errItem.email}: ${errItem.error}`);
        }
      } catch (chunkErr) {
        processed += chunk.length;
        totalFailed += chunk.length;
        allErrorLines.push(`[sync batch ${batchNum}] ${chunkErr.message}`);
      }
      updateSyncProgress(`Syncing contacts batch ${batchNum} of ${totalBatches} to Resend…`);
    }

    const doneLabel = bcState.stopRequested
      ? `Sync stopped (${totalSynced} synced, ${totalFailed} failed)`
      : totalFailed === 0
        ? `Contact sync complete! Synced ${totalSynced} contact${totalSynced === 1 ? "" : "s"} to Resend Segment.`
        : `Contact sync finished with errors (${totalSynced} synced, ${totalFailed} failed).`;
    updateSyncProgress(doneLabel);
    showToast(doneLabel, totalFailed > 0);
  } catch (err) {
    showToast(err.message, true);
  } finally {
    bcState.sending = false;
    bcState.stopRequested = false;
    btn.disabled = false;
    stopBtn?.classList.add("hidden");
    if (prepareBtn) prepareBtn.disabled = false;
  }
});

$("bc-resend-history-tbody")?.addEventListener("click", async (e) => {
  const sendBtn = e.target.closest(".bc-resend-row-send");
  if (sendBtn) {
    const id = sendBtn.dataset.id;
    const name = sendBtn.dataset.name || id;
    if (!window.confirm(`Send Resend Broadcast draft "${name}" immediately to its segment?`)) return;
    sendBtn.disabled = true;
    try {
      await api("/api/broadcast", {
        method: "POST",
        body: JSON.stringify({ action: "resend_broadcast_send", broadcast_id: id }),
      });
      showToast(`Resend broadcast "${name}" queued for delivery`);
      await loadResendBroadcastMeta();
    } catch (err) {
      showToast(err.message, true);
      sendBtn.disabled = false;
    }
    return;
  }

  const delBtn = e.target.closest(".bc-resend-row-delete");
  if (delBtn) {
    const id = delBtn.dataset.id;
    const name = delBtn.dataset.name || id;
    if (!window.confirm(`Delete Resend Broadcast draft "${name}"? This cannot be undone.`)) return;
    delBtn.disabled = true;
    try {
      await api("/api/broadcast", {
        method: "POST",
        body: JSON.stringify({ action: "resend_broadcast_delete", broadcast_id: id }),
      });
      showToast(`Deleted Resend broadcast draft "${name}"`);
      await loadResendBroadcastMeta();
    } catch (err) {
      showToast(err.message, true);
      delBtn.disabled = false;
    }
  }
});

document.querySelectorAll(".bc-token-preset").forEach((btn) => {
  btn.addEventListener("click", () => {
    const val = Math.max(0, Math.floor(Number(btn.dataset.tokens) || 0));
    const input = $("bc-comp-tokens");
    if (input) {
      input.value = String(val);
      hideBroadcastConfirm();
    }
  });
});

function renderBroadcastPreview(data) {
  const box = $("bc-preview-box");
  const metaEl = $("bc-preview-meta");
  const frame = $("bc-preview-frame");
  if (!box || !metaEl || !frame) return;

  if (data.delivery_mode === "resend_broadcast") {
    metaEl.innerHTML = `
      <div><strong>Mode:</strong> Resend Broadcast &nbsp;&middot;&nbsp; <strong>Segment:</strong> ${escapeHtml(getSelectedResendSegmentLabel())}</div>
      <div><strong>From:</strong> <code>${escapeHtml(data.from || "")}</code> &nbsp;&middot;&nbsp; <strong>Subject:</strong> ${escapeHtml(data.preview?.subject || "")}</div>
      <div style="margin-top:4px;"><strong>Unsubscribe:</strong> Automatic <code>{{{RESEND_UNSUBSCRIBE_URL}}}</code> footer included.</div>
    `;
  } else {
    const sampleList = Array.isArray(data.sample_emails) && data.sample_emails.length
      ? data.sample_emails.map((e) => escapeHtml(e)).join(", ") + (data.total > data.sample_emails.length ? `, … (+${data.total - data.sample_emails.length} more)` : "")
      : "No matching recipients";

    metaEl.innerHTML = `
      <div><strong>From:</strong> <code>${escapeHtml(data.from || "")}</code> &nbsp;&middot;&nbsp; <strong>Subject:</strong> ${escapeHtml(data.preview?.subject || "")}</div>
      <div><strong>Recipients:</strong> ${Number(data.total || 0).toLocaleString("en-US")} total (${Number(data.with_account_count || 0).toLocaleString("en-US")} with Openmi accounts${data.waitlist_only_count ? `, ${Number(data.waitlist_only_count).toLocaleString("en-US")} waitlist-only` : ""})</div>
      <div style="margin-top:4px;"><strong>Sample:</strong> <span class="mono">${sampleList}</span></div>
    `;
  }
  frame.srcdoc = data.preview?.html || "";
  box.classList.remove("hidden");
}

function hideBroadcastConfirm() {
  bcState.pendingSnapshot = null;
  $("bc-confirm-box")?.classList.add("hidden");
  const input = $("bc-confirm-input");
  if (input) input.value = "";
  const btn = $("bc-confirm-send-btn");
  if (btn) btn.disabled = true;
}

$("bc-audience")?.addEventListener("change", () => {
  updateBroadcastAudienceSummary();
  hideBroadcastConfirm();
});

$("bc-refresh-btn")?.addEventListener("click", async () => {
  try {
    const meta = await api("/api/broadcast");
    renderBroadcastMeta(meta);
    if (bcState.deliveryMode === "resend_broadcast") {
      await loadResendBroadcastMeta();
    }
    showToast("Broadcast counts refreshed");
  } catch (err) {
    showToast(err.message, true);
  }
});

$("bc-load-apology-btn")?.addEventListener("click", () => {
  if ($("bc-subject")) {
    $("bc-subject").value = "We're sorry about the sign-up bug — come back to Openmi (+ a gift)";
  }
  if ($("bc-heading")) {
    $("bc-heading").value = "We fixed the sign-up bug — and we owe you an apology";
  }
  if ($("bc-message")) {
    $("bc-message").value = [
      "Hi,",
      "",
      "I'm reaching out personally because we recently discovered a major bug in our sign-up flow that affected people trying to join and use Openmi.",
      "",
      "That's completely on us, and I'm genuinely sorry for the frustration it caused. The bug is now fixed, and everything is back up and running smoothly.",
      "",
      "To make it up to you and invite you back to give Openmi another try, we've prepared a compensation gift for your account — just click the Claim Compensation button below to add it.",
      "",
      "Thank you for your patience and for giving Openmi a chance. If you run into anything at all, just reply to this email and I'll help personally.",
    ].join("\n");
  }
  if ($("bc-cta-label")) $("bc-cta-label").value = "Open Openmi Dashboard";
  if ($("bc-cta-url")) $("bc-cta-url").value = "https://www.openmi.space/dashboard";
  if ($("bc-comp-note") && !$("bc-comp-note").value.trim()) {
    $("bc-comp-note").value = "Apology gift for the sign-up bug";
  }
  hideBroadcastConfirm();
  showToast("Loaded apology template — customize text & compensation before sending");
});

$("bc-test-btn")?.addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  const testEmail = $("bc-test-email")?.value.trim() || "";
  if (!testEmail) {
    showToast("Enter a test recipient email address first", true);
    $("bc-test-email")?.focus();
    return;
  }
  btn.disabled = true;
  try {
    const payload = readBroadcastFormPayload();
    const res = await api("/api/broadcast", {
      method: "POST",
      body: JSON.stringify({ ...payload, action: "test", test_email: testEmail }),
    });
    const claimNote = res.claim_created ? " (with live claim link)" : "";
    showToast(`Test email sent to ${res.to} from ${res.from}${claimNote}`);
  } catch (err) {
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});

$("bc-preview-btn")?.addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  try {
    const payload = readBroadcastFormPayload();
    const data = await api("/api/broadcast", {
      method: "POST",
      body: JSON.stringify({ ...payload, action: "preview" }),
    });
    renderBroadcastPreview(data);
    showToast(
      data.delivery_mode === "resend_broadcast"
        ? "Resend Broadcast preview ready"
        : `Preview ready (${data.total} recipient${data.total === 1 ? "" : "s"})`,
    );
  } catch (err) {
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});

$("bc-prepare-send-btn")?.addEventListener("click", async (e) => {
  if (bcState.sending) return;
  const btn = e.currentTarget;
  btn.disabled = true;
  try {
    const payload = readBroadcastFormPayload();

    if (bcState.deliveryMode === "resend_broadcast") {
      if (!payload.segment_id) {
        showToast("Select or create a Resend Segment first", true);
        return;
      }
      if (payload.send_mode === "schedule" && !payload.scheduled_at) {
        showToast("Pick a future date and time to schedule the broadcast", true);
        $("bc-resend-scheduled-at")?.focus();
        return;
      }

      const data = await api("/api/broadcast", {
        method: "POST",
        body: JSON.stringify({ ...payload, action: "preview" }),
      });
      renderBroadcastPreview(data);

      // Saving a Draft doesn't send any emails, so execute immediately without typing SEND
      if (payload.send_mode === "draft") {
        const created = await api("/api/broadcast", {
          method: "POST",
          body: JSON.stringify({ ...payload, action: "resend_broadcast_create" }),
        });
        showToast(`Saved draft "${created.name || payload.subject}" in Resend (${created.id.slice(0, 8)}…)`);
        await loadResendBroadcastMeta(payload.segment_id);
        return;
      }

      bcState.pendingSnapshot = {
        deliveryMode: "resend_broadcast",
        payload,
        from: data.from,
        segmentLabel: getSelectedResendSegmentLabel(),
      };

      const timingText =
        payload.send_mode === "schedule"
          ? ` scheduled for <strong>${escapeHtml(formatBroadcastTimestamp(payload.scheduled_at))}</strong>`
          : " <strong>immediately</strong>";

      const summaryEl = $("bc-confirm-summary");
      if (summaryEl) {
        summaryEl.innerHTML = `You are about to send a Resend Broadcast <strong>"${escapeHtml(payload.subject)}"</strong> from <code>${escapeHtml(data.from)}</code> to Resend Segment <strong>${escapeHtml(getSelectedResendSegmentLabel())}</strong>${timingText}. Type <code>SEND</code> below to confirm.`;
      }
      const input = $("bc-confirm-input");
      if (input) input.value = "";
      const confirmBtn = $("bc-confirm-send-btn");
      if (confirmBtn) {
        confirmBtn.disabled = true;
        confirmBtn.textContent =
          payload.send_mode === "schedule" ? "Confirm & Schedule Broadcast" : "Confirm & Send Now";
      }
      $("bc-confirm-box")?.classList.remove("hidden");
      input?.focus();
      return;
    }

    const data = await api("/api/broadcast", {
      method: "POST",
      body: JSON.stringify({ ...payload, action: "preview" }),
    });
    renderBroadcastPreview(data);
    if (!data.total) {
      showToast("No matching recipients found for this audience", true);
      return;
    }

    bcState.pendingSnapshot = {
      deliveryMode: "batch",
      payload,
      campaignId: data.campaign_id || "",
      recipients: data.recipients || [],
      total: data.total,
      withAccountCount: data.with_account_count || 0,
      waitlistOnlyCount: data.waitlist_only_count || 0,
      from: data.from,
    };

    const compParts = [];
    if (payload.comp_tokens > 0) compParts.push(`+${formatCompTokens(payload.comp_tokens)} Permanent Tokens`);
    if (payload.comp_coins > 0) compParts.push(`+${payload.comp_coins.toLocaleString("en-US")} Wallet Coins`);
    if (payload.comp_pass_days > 0) {
      compParts.push(`+${payload.comp_pass_days}d ${payload.comp_pass_tier === "ultra" ? "Ultra" : "Paid"} Pass`);
    }
    const expiryNote = payload.comp_expires_days ? ` (expires in ${payload.comp_expires_days}d)` : " (no expiry)";
    const compSummary = compParts.length
      ? ` with click-to-claim links for <strong>${escapeHtml(compParts.join(" + "))}</strong>${escapeHtml(expiryNote)}`
      : "";

    const summaryEl = $("bc-confirm-summary");
    if (summaryEl) {
      summaryEl.innerHTML = `You are about to send <strong>"${escapeHtml(payload.subject)}"</strong> from <code>${escapeHtml(data.from)}</code> to <strong>${Number(data.total).toLocaleString("en-US")}</strong> recipient${data.total === 1 ? "" : "s"}${compSummary}. Type <code>SEND</code> below to confirm.`;
    }
    const input = $("bc-confirm-input");
    if (input) input.value = "";
    const confirmBtn = $("bc-confirm-send-btn");
    if (confirmBtn) {
      confirmBtn.disabled = true;
      confirmBtn.textContent = "Confirm & Send Now";
    }
    $("bc-confirm-box")?.classList.remove("hidden");
    input?.focus();
  } catch (err) {
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});

$("bc-confirm-input")?.addEventListener("input", (e) => {
  const ok = e.target.value.trim() === "SEND";
  const confirmBtn = $("bc-confirm-send-btn");
  if (confirmBtn) confirmBtn.disabled = !ok || bcState.sending;
});

$("bc-confirm-cancel-btn")?.addEventListener("click", () => hideBroadcastConfirm());

$("bc-stop-btn")?.addEventListener("click", () => {
  bcState.stopRequested = true;
  const label = $("bc-progress-label");
  if (label) label.textContent = "Stopping after current batch…";
});

$("bc-confirm-send-btn")?.addEventListener("click", async () => {
  const snap = bcState.pendingSnapshot;
  if (!snap || bcState.sending) return;

  bcState.sending = true;
  bcState.stopRequested = false;
  hideBroadcastConfirm();

  const progressBox = $("bc-progress-box");
  const progressBar = $("bc-progress-bar");
  const progressLabel = $("bc-progress-label");
  const progressStats = $("bc-progress-stats");
  const progressErrors = $("bc-progress-errors");
  const stopBtn = $("bc-stop-btn");
  const prepareBtn = $("bc-prepare-send-btn");

  if (snap.deliveryMode === "resend_broadcast") {
    if (prepareBtn) prepareBtn.disabled = true;
    try {
      const created = await api("/api/broadcast", {
        method: "POST",
        body: JSON.stringify({
          ...snap.payload,
          action: "resend_broadcast_create",
        }),
      });
      const verb =
        created.status === "scheduled"
          ? `scheduled for ${formatBroadcastTimestamp(created.scheduled_at)}`
          : "queued for delivery";
      showToast(`Resend Broadcast "${created.name || snap.payload.subject}" ${verb} (${created.id.slice(0, 8)}…)`);
      await loadResendBroadcastMeta(snap.payload.segment_id);
    } catch (err) {
      showToast(err.message, true);
    } finally {
      bcState.sending = false;
      if (prepareBtn) prepareBtn.disabled = false;
    }
    return;
  }

  progressBox?.classList.remove("hidden");
  stopBtn?.classList.remove("hidden");
  if (prepareBtn) prepareBtn.disabled = true;
  if (progressErrors) {
    progressErrors.classList.add("hidden");
    progressErrors.textContent = "";
  }

  const total = snap.recipients.length;
  const BATCH_SIZE = 25;
  const hasComp =
    snap.payload.comp_tokens > 0 || snap.payload.comp_coins > 0 || snap.payload.comp_pass_days > 0;
  let processed = 0;
  let totalSent = 0;
  let totalFailed = 0;
  let totalClaimsCreated = 0;
  let totalClaimFailed = 0;
  const allErrorLines = [];

  const updateProgressUi = (labelText) => {
    const pct = total > 0 ? Math.min(100, Math.round((processed / total) * 100)) : 100;
    if (progressBar) progressBar.style.width = `${pct}%`;
    if (progressLabel) progressLabel.textContent = labelText;
    if (progressStats) {
      const compText = hasComp
        ? ` · Claim links ${totalClaimsCreated} (failed ${totalClaimFailed})`
        : "";
      progressStats.textContent = `Processed ${processed}/${total} (${pct}%) · Sent ${totalSent} · Failed ${totalFailed}${compText}`;
    }
    if (progressErrors && allErrorLines.length) {
      progressErrors.textContent = allErrorLines.join("\n");
      progressErrors.classList.remove("hidden");
    }
  };

  updateProgressUi(`Sending batch 1 of ${Math.ceil(total / BATCH_SIZE)}…`);

  try {
    for (let i = 0; i < total; i += BATCH_SIZE) {
      if (bcState.stopRequested) break;
      const chunk = snap.recipients.slice(i, i + BATCH_SIZE);
      const batchNum = Math.floor(i / BATCH_SIZE) + 1;
      const batchTotal = Math.ceil(total / BATCH_SIZE);
      updateProgressUi(`Sending batch ${batchNum} of ${batchTotal}…`);

      try {
        const res = await api("/api/broadcast", {
          method: "POST",
          body: JSON.stringify({
            ...snap.payload,
            campaign_id: snap.campaignId || undefined,
            action: "send_batch",
            recipients: chunk,
          }),
        });
        processed += chunk.length;
        totalSent += Number(res.sent || 0);
        totalFailed += Number(res.failed || 0);
        totalClaimsCreated += Number(res.claims_created || 0);
        totalClaimFailed += Number(res.claim_failed || 0);
        for (const errItem of res.errors || []) {
          allErrorLines.push(`[email] ${errItem.email}: ${errItem.error}`);
        }
        for (const cErr of res.claim_errors || []) {
          allErrorLines.push(`[claim] ${cErr.email}: ${cErr.error}`);
        }
      } catch (batchErr) {
        processed += chunk.length;
        totalFailed += chunk.length;
        allErrorLines.push(`[batch ${batchNum}] ${batchErr.message}`);
      }
      updateProgressUi(`Sending batch ${batchNum} of ${batchTotal}…`);
    }

    const doneLabel = bcState.stopRequested
      ? `Stopped (${totalSent} sent, ${totalFailed} failed)`
      : totalFailed === 0 && totalClaimFailed === 0
        ? `Broadcast complete! Sent ${totalSent} email${totalSent === 1 ? "" : "s"}.`
        : `Broadcast finished with errors (${totalSent} sent, ${totalFailed} failed).`;
    updateProgressUi(doneLabel);
    showToast(doneLabel, totalFailed > 0 || totalClaimFailed > 0);
  } finally {
    bcState.sending = false;
    bcState.stopRequested = false;
    stopBtn?.classList.add("hidden");
    if (prepareBtn) prepareBtn.disabled = false;
  }
});

// ==================== Analytics & Trackers Panel ====================
const analyticsRegionNames = (() => {
  try {
    return typeof Intl !== "undefined" && Intl.DisplayNames
      ? new Intl.DisplayNames(["en"], { type: "region" })
      : null;
  } catch {
    return null;
  }
})();

function formatCountryLabel(code) {
  const iso = String(code || "XX").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(iso) || iso === "XX") return "🌐 Unknown";
  const flag = String.fromCodePoint(...[...iso].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
  let name = iso;
  try {
    name = analyticsRegionNames?.of(iso) || iso;
  } catch {
    name = iso;
  }
  return `${flag} ${name} (${iso})`;
}

function fmtNum(value) {
  return Number(value || 0).toLocaleString("en-US");
}

function fmtPct(part, total) {
  const t = Number(total || 0);
  if (!t) return "0%";
  const pct = (Number(part || 0) / t) * 100;
  return pct >= 10 ? `${pct.toFixed(0)}%` : `${pct.toFixed(1)}%`;
}

function formatTierSplitCell(paid, free) {
  const p = Number(paid || 0);
  const f = Number(free || 0);
  return `<span class="analytics-tier-pill"><span class="analytics-tier-paid">${fmtNum(p)}P</span> / <span class="analytics-tier-free">${fmtNum(f)}F</span></span>`;
}

function renderBarsList(container, items, labelFn, valueFn, subFn, barClass = "") {
  if (!container) return;
  if (!Array.isArray(items) || items.length === 0) {
    container.innerHTML = `<div class="analytics-empty">No data recorded in this window yet.</div>`;
    return;
  }
  const maxVal = Math.max(1, ...items.map((item) => Number(valueFn(item) || 0)));
  container.innerHTML = items.map((item) => {
    const val = Number(valueFn(item) || 0);
    const width = Math.max(3, Math.round((val / maxVal) * 100));
    const sub = subFn ? subFn(item) : "";
    return `<div class="analytics-bar-item">
      <div class="analytics-bar-item-head">
        <span>${labelFn(item)}</span>
        <span class="mono">${fmtNum(val)}${sub ? ` <span class="hint">${escapeHtml(sub)}</span>` : ""}</span>
      </div>
      <div class="analytics-progress-track">
        <div class="analytics-progress-bar ${barClass}" style="width:${width}%"></div>
      </div>
    </div>`;
  }).join("");
}

function renderDailyTrendChart(series) {
  const el = $("analytics-daily-chart");
  if (!el) return;
  if (!Array.isArray(series) || series.length === 0) {
    el.innerHTML = `<div class="analytics-empty" style="width:100%;">No daily trend data yet.</div>`;
    return;
  }
  const maxActors = Math.max(1, ...series.map((d) => Number(d.actors || 0)));
  const step = series.length > 35 ? 7 : series.length > 14 ? 4 : series.length > 7 ? 2 : 1;
  el.innerHTML = series.map((d, idx) => {
    const actors = Number(d.actors || 0);
    const events = Number(d.events || 0);
    const height = actors > 0 ? Math.max(6, Math.round((actors / maxActors) * 100)) : 2;
    const isPeak = actors > 0 && actors === maxActors;
    const showLbl = idx === 0 || idx === series.length - 1 || idx % step === 0;
    const shortDay = String(d.day || "").slice(5);
    const title = `${d.day}: ${fmtNum(actors)} actors · ${fmtNum(events)} events (${fmtNum(d.paid_users)} paid / ${fmtNum(d.free_users)} free)`;
    return `<div class="analytics-bar-col${isPeak ? " is-peak" : ""}" title="${escapeHtml(title)}">
      <div class="analytics-bar-fill" style="height:${height}%"></div>
      ${showLbl ? `<span class="analytics-bar-lbl">${escapeHtml(shortDay)}</span>` : ""}
    </div>`;
  }).join("");
}

function renderPeakHoursChart(hours) {
  const el = $("analytics-hours-chart");
  const metaEl = $("analytics-peak-meta");
  if (!el) return;
  if (!Array.isArray(hours) || hours.length === 0) {
    el.innerHTML = `<div class="analytics-empty" style="width:100%;">No hourly data yet.</div>`;
    return;
  }
  const maxEvents = Math.max(1, ...hours.map((h) => Number(h.events || 0)));
  let peakHour = null;
  let peakVal = 0;
  for (const h of hours) {
    if (Number(h.events || 0) > peakVal) {
      peakVal = Number(h.events || 0);
      peakHour = Number(h.hour_utc || 0);
    }
  }
  if (metaEl) {
    if (peakHour !== null && peakVal > 0) {
      const myt = (peakHour + 8) % 24;
      metaEl.textContent = `Peak: ${String(peakHour).padStart(2, "0")}:00 UTC (${String(myt).padStart(2, "0")}:00 MYT)`;
    } else {
      metaEl.textContent = "UTC (MYT = UTC+8)";
    }
  }
  el.innerHTML = hours.map((h) => {
    const hr = Number(h.hour_utc || 0);
    const myt = (hr + 8) % 24;
    const events = Number(h.events || 0);
    const height = events > 0 ? Math.max(6, Math.round((events / maxEvents) * 100)) : 2;
    const isPeak = events > 0 && events === maxEvents;
    const showLbl = hr % 4 === 0 || hr === 23;
    const title = `${String(hr).padStart(2, "0")}:00 UTC (${String(myt).padStart(2, "0")}:00 MYT): ${fmtNum(events)} events · ${fmtNum(h.actors)} actors`;
    return `<div class="analytics-bar-col${isPeak ? " is-peak" : ""}" title="${escapeHtml(title)}">
      <div class="analytics-bar-fill" style="height:${height}%"></div>
      ${showLbl ? `<span class="analytics-bar-lbl">${String(hr).padStart(2, "0")}h</span>` : ""}
    </div>`;
  }).join("");
}

function fmtDurationSec(sec) {
  const s = Math.max(0, Math.round(Number(sec || 0)));
  if (!s) return "—";
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m < 60) return rem > 0 ? `${m}m ${rem}s` : `${m}m`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  return remM > 0 ? `${h}h ${remM}m` : `${h}h`;
}

function fmtCompactNum(val) {
  const n = Number(val || 0);
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return fmtNum(n);
}

function renderLivePresence(live) {
  const setText = (id, text) => {
    const node = $(id);
    if (node) node.textContent = text;
  };
  if (!live || typeof live !== "object") {
    setText("alive-now", "0");
    setText("alive-15m", "0");
    setText("alive-streaming", "0");
    setText("alive-tier-split", "Apply migration 20270102000001 for live presence");
    return;
  }

  setText("alive-now", fmtNum(live.active_now));
  setText("alive-15m", fmtNum(live.active_15m));
  setText("alive-streaming", fmtNum(live.streaming_now));
  setText(
    "alive-tier-split",
    `Paid ${fmtNum(live.paid_now)} · Ultra ${fmtNum(live.ultra_now)} · Free ${fmtNum(live.free_now)} · Anon ${fmtNum(live.anon_now)}`,
  );

  const updatedEl = $("analytics-live-updated");
  if (updatedEl) {
    const stamp = live.as_of ? new Date(live.as_of) : new Date();
    updatedEl.textContent = `Updated ${stamp.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}`;
  }

  const platEl = $("analytics-live-platforms");
  if (platEl) {
    const items = Array.isArray(live.by_platform) ? live.by_platform : [];
    platEl.innerHTML = items.length === 0
      ? `<span class="hint">No active sessions right now</span>`
      : items.map((p) => {
          const streamBadge = Number(p.streaming_now || 0) > 0 ? ` <span class="hint">(${fmtNum(p.streaming_now)} running)</span>` : "";
          return `<span class="analytics-live-pill">${formatPlatformBadge(p.platform)} <strong class="mono">${fmtNum(p.active_now)}</strong>${streamBadge}</span>`;
        }).join("");
  }

  const srcEl = $("analytics-live-sources");
  if (srcEl) {
    const sourceLabels = {
      cloud: "Openmi Cloud",
      byok: "BYOK",
      free_api: "Free-API",
      local: "Local (Ollama)",
      idle: "Browsing / Idle",
    };
    const items = Array.isArray(live.by_source) ? live.by_source : [];
    srcEl.innerHTML = items.length === 0
      ? `<span class="hint">—</span>`
      : items.map((s) => {
          const lbl = sourceLabels[s.source] || s.source || "idle";
          const running = Number(s.streaming_now || 0) > 0 ? ` · ${fmtNum(s.streaming_now)} AI` : "";
          return `<span class="analytics-live-pill"><span>${escapeHtml(lbl)}</span> <strong class="mono">${fmtNum(s.active_now)}</strong><span class="hint">${escapeHtml(running)}</span></span>`;
        }).join("");
  }

  const modelsEl = $("analytics-live-models");
  if (modelsEl) {
    const items = Array.isArray(live.top_active_models) ? live.top_active_models : [];
    modelsEl.innerHTML = items.length === 0
      ? `<span class="hint">None selected right now</span>`
      : items.slice(0, 6).map((m) => {
          const prov = m.byok_provider ? ` (${m.byok_provider})` : m.source === "cloud" ? " (cloud)" : "";
          return `<span class="analytics-live-pill"><span class="mono">${escapeHtml(m.model_id)}</span><span class="hint">${escapeHtml(prov)}</span> <strong class="mono">${fmtNum(m.active_now)}</strong></span>`;
        }).join("");
  }
}

function renderAnalytics(data) {
  const errEl = $("analytics-error");
  if (!errEl) return;
  if (!data || data.error) {
    errEl.textContent = data?.error || "Could not load analytics.";
    errEl.classList.remove("hidden");
    return;
  }
  errEl.classList.add("hidden");

  renderLivePresence(data.live);

  const ov = data.overview || {};
  const dau = Number(ov.dau || 0);
  const wau = Number(ov.wau || 0);
  const mau = Number(ov.mau || 0);
  const stickiness = mau > 0 ? `${((dau / mau) * 100).toFixed(1)}%` : "—";

  const setText = (id, text) => {
    const node = $(id);
    if (node) node.textContent = text;
  };
  setText("akpi-dau-wau-mau", `${fmtNum(dau)} / ${fmtNum(wau)} / ${fmtNum(mau)}`);
  setText("akpi-stickiness", `DAU/MAU stickiness: ${stickiness}`);
  setText("akpi-actors", fmtNum(ov.unique_actors));
  setText("akpi-new-ret", `New ${fmtNum(ov.new_actors)} · Returning ${fmtNum(ov.returning_actors)}`);
  setText("akpi-identified", fmtNum(ov.identified_users));
  setText("akpi-paid-free", `Paid ${fmtNum(ov.paid_users)} · Free ${fmtNum(ov.free_users)} · Anon ${fmtNum(ov.anon_actors)}`);
  setText("akpi-events", fmtNum(ov.total_events));
  setText("akpi-errors", `${fmtNum(ov.error_reports)} error report${Number(ov.error_reports || 0) === 1 ? "" : "s"}`);

  // Tab 1: Trends, Funnel, Session Engagement & Retention
  renderDailyTrendChart(data.daily_trend || []);
  renderPeakHoursChart(data.peak_hours || []);

  const funnel = data.funnel || {};
  const funnelStages = [
    { label: "Page Views", val: Number(funnel.page_view || 0), cls: "is-ink" },
    { label: "App Opens", val: Number(funnel.app_open || 0), cls: "is-ink" },
    { label: "Download Clicks", val: Number(funnel.download_click || 0), cls: "" },
    { label: "Signup Started", val: Number(funnel.signup_start || 0), cls: "" },
    { label: "Signup Completed", val: Number(funnel.signup_done || 0), cls: "" },
    { label: "First Message", val: Number(funnel.first_message_sent || 0), cls: "is-lime" },
    { label: "Checkout Click", val: Number(funnel.checkout_click || 0), cls: "is-lime" },
    { label: "Payment Done", val: Number(funnel.payment_done || 0), cls: "is-lime" },
  ];
  const funnelMax = Math.max(1, ...funnelStages.map((s) => s.val));
  const funnelBase = Math.max(1, funnelStages[0].val || funnelStages[1].val || funnelMax);
  const funnelEl = $("analytics-funnel");
  if (funnelEl) {
    funnelEl.innerHTML = funnelStages.map((stage) => {
      const width = stage.val > 0 ? Math.max(3, Math.round((stage.val / funnelMax) * 100)) : 0;
      return `<div class="analytics-funnel-row">
        <span class="analytics-funnel-label">${escapeHtml(stage.label)}</span>
        <div class="analytics-progress-track">
          <div class="analytics-progress-bar ${stage.cls}" style="width:${width}%"></div>
        </div>
        <span class="analytics-funnel-val">${fmtNum(stage.val)} <span class="hint">(${fmtPct(stage.val, funnelBase)})</span></span>
      </div>`;
    }).join("");
  }

  const eng = data.engagement || {};
  const engStatsEl = $("analytics-engagement-stats");
  if (engStatsEl) {
    engStatsEl.innerHTML = [
      { label: "Avg Session", val: fmtDurationSec(eng.avg_session_sec), sub: `Median ${fmtDurationSec(eng.median_session_sec)}` },
      { label: "Msgs / Session", val: Number(eng.avg_messages_per_session || 0).toFixed(1), sub: `${fmtNum(eng.sessions_measured)} ended sessions` },
      { label: "Model Runs / Actor", val: Number(eng.avg_models_per_active_actor || 0).toFixed(1), sub: "In selected window" },
      { label: "Sessions (Window)", val: fmtNum(ov.unique_sessions), sub: "Unique sessions" },
    ].map((s) => `<div class="analytics-mini-stat">
      <span class="analytics-kpi-label">${escapeHtml(s.label)}</span>
      <strong class="mono">${escapeHtml(s.val)}</strong>
      <span class="hint">${escapeHtml(s.sub)}</span>
    </div>`).join("");
  }

  const ret = eng.retention || {};
  const retRows = [
    { label: "Day-1 Return (D1)", retained: Number(ret.d1_retained || 0), eligible: Number(ret.d1_eligible || 0) },
    { label: "Day-7 Return (D7)", retained: Number(ret.d7_retained || 0), eligible: Number(ret.d7_eligible || 0) },
    { label: "Day-30 Return (D30)", retained: Number(ret.d30_retained || 0), eligible: Number(ret.d30_eligible || 0) },
  ];
  const retEl = $("analytics-retention-bars");
  if (retEl) {
    retEl.innerHTML = retRows.map((r) => {
      const pctNum = r.eligible > 0 ? Math.round((r.retained / r.eligible) * 100) : 0;
      return `<div class="analytics-bar-item">
        <div class="analytics-bar-item-head">
          <span>${escapeHtml(r.label)}</span>
          <span class="mono">${r.eligible > 0 ? fmtPct(r.retained, r.eligible) : "—"} <span class="hint">(${fmtNum(r.retained)} / ${fmtNum(r.eligible)})</span></span>
        </div>
        <div class="analytics-progress-track">
          <div class="analytics-progress-bar is-lime" style="width:${r.eligible > 0 ? Math.max(2, pctNum) : 0}%"></div>
        </div>
      </div>`;
    }).join("");
  }

  renderBarsList(
    $("analytics-downloads"),
    funnel.downloads_by_platform || [],
    (d) => formatPlatformBadge(d.target),
    (d) => d.clicks,
    (d) => `(${fmtNum(d.actors)} actors)`,
    "is-lime",
  );

  // Tab 2: Countries & Platforms
  const countries = data.countries || [];
  const totalCountryActors = countries.reduce((sum, c) => sum + Number(c.actors || 0), 0) || 1;
  const countriesTbody = $("analytics-countries-tbody");
  if (countriesTbody) {
    countriesTbody.innerHTML = countries.length === 0
      ? `<tr><td colspan="5" class="empty-cell">No country events in this window yet.</td></tr>`
      : countries.map((c) => {
          const pct = Math.max(2, Math.round((Number(c.actors || 0) / totalCountryActors) * 100));
          return `<tr>
            <td>${escapeHtml(formatCountryLabel(c.country))}</td>
            <td class="mono">${fmtNum(c.actors)}</td>
            <td><div class="analytics-inline-bar"><div class="analytics-progress-track"><div class="analytics-progress-bar is-ink" style="width:${pct}%"></div></div><span class="mono">${fmtPct(c.actors, totalCountryActors)}</span></div></td>
            <td>${formatTierSplitCell(c.paid_users, c.free_users)}</td>
            <td class="mono">${fmtNum(c.events)}</td>
          </tr>`;
        }).join("");
  }

  const platforms = data.platforms || [];
  const totalPlatformActors = platforms.reduce((sum, p) => sum + Number(p.actors || 0), 0) || 1;
  const platformsTbody = $("analytics-platforms-tbody");
  if (platformsTbody) {
    platformsTbody.innerHTML = platforms.length === 0
      ? `<tr><td colspan="5" class="empty-cell">No platform events in this window yet.</td></tr>`
      : platforms.map((p) => {
          const pct = Math.max(2, Math.round((Number(p.actors || 0) / totalPlatformActors) * 100));
          return `<tr>
            <td>${formatPlatformBadge(p.platform)}</td>
            <td class="mono">${fmtNum(p.actors)}</td>
            <td><div class="analytics-inline-bar"><div class="analytics-progress-track"><div class="analytics-progress-bar" style="width:${pct}%"></div></div><span class="mono">${fmtPct(p.actors, totalPlatformActors)}</span></div></td>
            <td>${formatTierSplitCell(p.paid_users, p.free_users)}</td>
            <td class="mono">${fmtNum(p.events)}</td>
          </tr>`;
        }).join("");
  }

  renderBarsList(
    $("analytics-os-list"),
    data.operating_systems || [],
    (o) => `<span class="mono">${escapeHtml(o.os)}</span> <span class="hint">· ${escapeHtml(o.device_type)}</span>`,
    (o) => o.actors,
    (o) => `(${fmtNum(o.events)} ev)`,
    "is-ink",
  );

  renderBarsList(
    $("analytics-browsers-list"),
    data.browsers || [],
    (b) => `<span class="mono">${escapeHtml(b.browser)}</span>`,
    (b) => b.actors,
    (b) => `(${fmtNum(b.events)} ev)`,
    "",
  );

  // Tab 3: Models vs BYOK
  const mvb = data.models_vs_byok || {};
  const seg = mvb.user_segments || {};
  const mvbEl = $("analytics-cloud-vs-byok");
  if (mvbEl) {
    const cloudOnly = Number(seg.cloud_only || 0);
    const hybrid = Number(seg.hybrid || 0);
    const byokOnly = Number(seg.byok_only || 0);
    const totalActors = cloudOnly + hybrid + byokOnly;
    const cloudReq = Number(seg.cloud_requests || 0);
    const byokReq = Number(seg.byok_requests || 0) + Number(seg.free_api_requests || 0) + Number(seg.local_requests || 0);
    const totalReq = cloudReq + byokReq + Number(seg.unknown_requests || 0);
    if (totalActors === 0 && totalReq === 0) {
      mvbEl.innerHTML = `<div class="analytics-empty">No Cloud vs BYOK model runs recorded in this window yet.</div>`;
    } else {
      const parts = [
        { key: "cloud", label: "Openmi Cloud Only", val: cloudOnly, color: "var(--lime-border)" },
        { key: "hybrid", label: "Hybrid (Both)", val: hybrid, color: "#a78bfa" },
        { key: "byok", label: "BYOK / Local Only", val: byokOnly, color: "#60a5fa" },
      ].filter((p) => p.val > 0);
      const segments = parts.map((p) => {
        const pct = ((p.val / Math.max(1, totalActors)) * 100).toFixed(1);
        return `<div class="analytics-stacked-seg seg-${p.key}" style="width:${pct}%" title="${escapeHtml(p.label)}: ${fmtNum(p.val)} (${pct}%)"></div>`;
      }).join("");
      const legend = parts.map((p) => `<span><span class="analytics-tier-dot" style="background:${p.color}"></span><strong>${escapeHtml(p.label)}</strong> <span class="mono">${fmtNum(p.val)}</span> <span class="hint">(${fmtPct(p.val, totalActors)})</span></span>`).join("");
      const reqSummary = `<div class="hint" style="margin-top:4px;">Requests: <strong class="mono">${fmtNum(cloudReq)}</strong> Cloud (${fmtPct(cloudReq, totalReq)}) · <strong class="mono">${fmtNum(seg.byok_requests || 0)}</strong> BYOK · <strong class="mono">${fmtNum(seg.free_api_requests || 0)}</strong> Free-API · <strong class="mono">${fmtNum(seg.local_requests || 0)}</strong> Local</div>`;
      mvbEl.innerHTML = `<div class="analytics-stacked-bar">${segments}</div><div class="analytics-tier-legend">${legend}</div>${reqSummary}`;
    }
  }

  const tiers = data.model_tiers || [];
  const tiersEl = $("analytics-model-tiers");
  if (tiersEl) {
    const totalUses = tiers.reduce((sum, t) => sum + Number(t.uses || 0), 0);
    if (totalUses === 0) {
      tiersEl.innerHTML = `<div class="analytics-empty">No model usage events recorded in this window yet.</div>`;
    } else {
      const tierLabels = {
        paid: { label: "Paid", color: "var(--lime-border)" },
        ultra: { label: "Ultra", color: "#16a34a" },
        free_pool: { label: "Free Pool", color: "var(--pink-border)" },
        free_api: { label: "Free-API", color: "#f59e0b" },
        byok: { label: "BYOK", color: "#60a5fa" },
        local: { label: "Local", color: "#a78bfa" },
        unknown: { label: "Other", color: "var(--chrome)" },
      };
      const segments = tiers.map((t) => {
        const pct = ((Number(t.uses || 0) / totalUses) * 100).toFixed(1);
        const key = escapeHtml(t.model_tier || "unknown");
        return `<div class="analytics-stacked-seg tier-${key}" style="width:${pct}%" title="${key}: ${fmtNum(t.uses)} (${pct}%)"></div>`;
      }).join("");
      const legend = tiers.map((t) => {
        const meta = tierLabels[t.model_tier] || tierLabels.unknown;
        return `<span><span class="analytics-tier-dot" style="background:${meta.color}"></span><strong>${escapeHtml(meta.label)}</strong> <span class="mono">${fmtNum(t.uses)}</span> <span class="hint">(${fmtPct(t.uses, totalUses)} · ${fmtNum(t.actors)} actors)</span></span>`;
      }).join("");
      tiersEl.innerHTML = `<div class="analytics-stacked-bar">${segments}</div><div class="analytics-tier-legend">${legend}</div>`;
    }
  }

  const mvbPlatTbody = $("analytics-mvb-platform-tbody");
  if (mvbPlatTbody) {
    const rows = mvb.by_platform || [];
    mvbPlatTbody.innerHTML = rows.length === 0
      ? `<tr><td colspan="4" class="empty-cell">No per-platform model usage recorded yet.</td></tr>`
      : rows.map((r) => `<tr>
          <td>${formatPlatformBadge(r.platform)}</td>
          <td class="mono">${fmtNum(r.cloud_only_actors)} / ${fmtNum(r.hybrid_actors)} / ${fmtNum(r.byok_only_actors)}</td>
          <td class="mono">${fmtNum(r.cloud_uses)}</td>
          <td class="mono">${fmtNum(r.byok_uses)} / ${fmtNum(r.free_api_uses)} / ${fmtNum(r.local_uses)}</td>
        </tr>`).join("");
  }

  const cfgEl = $("analytics-byok-configured");
  if (cfgEl) {
    const cva = mvb.configured_vs_active || {};
    const cfgUsers = Number(cva.configured_users || 0);
    const activeByokUsers = Number(cva.active_byok_users_in_window || 0);
    const presets = Array.isArray(cva.configured_by_preset) ? cva.configured_by_preset : [];
    const statsHtml = `<div class="analytics-mini-stats">
      <div class="analytics-mini-stat">
        <span class="analytics-kpi-label">Saved BYOK Users</span>
        <strong class="mono">${fmtNum(cfgUsers)}</strong>
        <span class="hint">BYOK ${fmtNum(cva.configured_byok_users)} · Free-API ${fmtNum(cva.configured_free_api_users)}</span>
      </div>
      <div class="analytics-mini-stat">
        <span class="analytics-kpi-label">Active BYOK (Window)</span>
        <strong class="mono">${fmtNum(cva.active_byok_actors_in_window)}</strong>
        <span class="hint">${fmtNum(activeByokUsers)} signed-in · ${fmtPct(activeByokUsers, cfgUsers)} of saved</span>
      </div>
    </div>`;
    const presetHtml = presets.length === 0
      ? `<div class="analytics-empty" style="padding:10px 0 2px;">No saved providers in user_providers yet.</div>`
      : `<div class="analytics-live-pills" style="margin-top:10px;">${presets.map((p) => {
          const modeTag = p.is_free_api ? "free-api" : "byok";
          return `<span class="analytics-live-pill"><span class="mono">${escapeHtml(p.preset)}</span> <span class="hint">${modeTag}</span> <strong class="mono">${fmtNum(p.users)}</strong></span>`;
        }).join("")}</div>`;
    cfgEl.innerHTML = statsHtml + presetHtml;
  }

  const byokProvTbody = $("analytics-byok-providers-tbody");
  if (byokProvTbody) {
    const provs = mvb.byok_providers || [];
    byokProvTbody.innerHTML = provs.length === 0
      ? `<tr><td colspan="5" class="empty-cell">No BYOK or Free-API model requests recorded yet.</td></tr>`
      : provs.map((p) => `<tr>
          <td class="mono">${escapeHtml(p.provider || "custom")}</td>
          <td><span class="badge">${escapeHtml(p.source || "byok")}</span></td>
          <td class="mono">${fmtNum(p.uses)}</td>
          <td class="mono">${fmtNum(p.actors)}</td>
          <td>${formatTierSplitCell(p.paid_users, p.free_users)}</td>
        </tr>`).join("");
  }

  const outcomesTbody = $("analytics-turn-outcomes-tbody");
  if (outcomesTbody) {
    const outcomes = mvb.turn_outcomes || [];
    outcomesTbody.innerHTML = outcomes.length === 0
      ? `<tr><td colspan="5" class="empty-cell">No turn outcome telemetry recorded yet.</td></tr>`
      : outcomes.map((o) => {
          const dur = o.avg_duration_ms ? `${(Number(o.avg_duration_ms) / 1000).toFixed(1)}s` : "—";
          const steps = o.avg_steps != null ? `${Number(o.avg_steps).toFixed(1)} st` : "—";
          return `<tr>
            <td><span class="badge">${escapeHtml(o.outcome || "unknown")}</span></td>
            <td class="mono">${escapeHtml(o.model_source || "unknown")}</td>
            <td class="mono">${fmtNum(o.turns)}</td>
            <td class="mono">${escapeHtml(dur)} / ${escapeHtml(steps)}</td>
            <td class="mono">${fmtCompactNum(o.total_tokens)}</td>
          </tr>`;
        }).join("");
  }

  const modelsTbody = $("analytics-models-tbody");
  if (modelsTbody) {
    const models = data.models || [];
    modelsTbody.innerHTML = models.length === 0
      ? `<tr><td colspan="5" class="empty-cell">No model usage tracked yet.</td></tr>`
      : models.map((m) => {
          const prov = m.byok_provider ? ` · ${m.byok_provider}` : "";
          return `<tr>
            <td class="mono">${escapeHtml(m.model_id)}</td>
            <td><span class="badge">${escapeHtml(m.model_tier || "unknown")}</span><span class="hint">${escapeHtml(prov)}</span></td>
            <td class="mono">${fmtNum(m.uses)}</td>
            <td class="mono">${fmtNum(m.actors)}</td>
            <td>${formatTierSplitCell(m.paid_users, m.free_users)}</td>
          </tr>`;
        }).join("");
  }

  const versionsTbody = $("analytics-versions-tbody");
  if (versionsTbody) {
    const versions = data.app_versions || [];
    versionsTbody.innerHTML = versions.length === 0
      ? `<tr><td colspan="5" class="empty-cell">No client version pings recorded yet.</td></tr>`
      : versions.map((v) => {
          const seen = v.last_seen ? new Date(v.last_seen).toISOString().slice(0, 10) : "—";
          return `<tr>
            <td>${formatPlatformBadge(v.platform)}</td>
            <td class="mono">${escapeHtml(v.app_version)}</td>
            <td class="mono">${escapeHtml(v.arch || "—")}</td>
            <td class="mono">${fmtNum(v.actors)}</td>
            <td class="mono">${escapeHtml(seen)}</td>
          </tr>`;
        }).join("");
  }

  // Tab 4: Friction & Funnels
  const fr = data.friction || {};
  const qHitsTbody = $("analytics-quota-hits-tbody");
  if (qHitsTbody) {
    const hits = fr.quota_hits || [];
    qHitsTbody.innerHTML = hits.length === 0
      ? `<tr><td colspan="4" class="empty-cell">No quota hits tracked in this window.</td></tr>`
      : hits.map((h) => `<tr>
          <td class="mono">${escapeHtml(h.reason || "quota_exhausted")}</td>
          <td>${formatPlatformBadge(h.platform)}</td>
          <td class="mono">${fmtNum(h.hits)}</td>
          <td class="mono">${fmtNum(h.actors)}</td>
        </tr>`).join("");
  }

  const qActTbody = $("analytics-quota-actions-tbody");
  if (qActTbody) {
    const actions = fr.quota_actions || [];
    qActTbody.innerHTML = actions.length === 0
      ? `<tr><td colspan="4" class="empty-cell">No post-quota actions tracked yet.</td></tr>`
      : actions.map((a) => `<tr>
          <td class="mono">${escapeHtml(a.action || "unknown")}</td>
          <td>${formatPlatformBadge(a.platform)}</td>
          <td class="mono">${fmtNum(a.clicks)}</td>
          <td class="mono">${fmtNum(a.actors)}</td>
        </tr>`).join("");
  }

  const rf = fr.refill_funnel || {};
  renderBarsList(
    $("analytics-refill-funnel"),
    [
      { label: "Started (/refill)", val: Number(rf.started || 0), sub: "" },
      { label: "Claimed Refill", val: Number(rf.done || 0), sub: `(${fmtNum(rf.done_events || 0)} claims)` },
      { label: "Blocked / Adblock", val: Number(rf.blocked || 0), sub: `(${fmtNum(rf.blocked_events || 0)} events)` },
    ],
    (x) => escapeHtml(x.label),
    (x) => x.val,
    (x) => x.sub,
    "is-lime",
  );

  const qw = fr.queue_waits || {};
  const qwEl = $("analytics-queue-waits");
  if (qwEl) {
    qwEl.innerHTML = [
      { label: "Queue Events", val: fmtNum(qw.events), sub: `${fmtNum(qw.actors)} actors` },
      { label: "Avg Wait", val: qw.avg_wait_ms ? `${(Number(qw.avg_wait_ms) / 1000).toFixed(1)}s` : "—", sub: `${fmtNum(qw.timeouts)} timed out / cancelled` },
    ].map((s) => `<div class="analytics-mini-stat">
      <span class="analytics-kpi-label">${escapeHtml(s.label)}</span>
      <strong class="mono">${escapeHtml(s.val)}</strong>
      <span class="hint">${escapeHtml(s.sub)}</span>
    </div>`).join("");
  }

  const obTbody = $("analytics-onboarding-tbody");
  if (obTbody) {
    const steps = fr.onboarding || [];
    obTbody.innerHTML = steps.length === 0
      ? `<tr><td colspan="4" class="empty-cell">No onboarding steps tracked yet.</td></tr>`
      : steps.map((s) => `<tr>
          <td class="mono">${escapeHtml(s.step)}</td>
          <td>${formatPlatformBadge(s.platform)}</td>
          <td class="mono">${fmtNum(s.events)}</td>
          <td class="mono">${fmtNum(s.actors)}</td>
        </tr>`).join("");
  }

  const authTbody = $("analytics-auth-methods-tbody");
  if (authTbody) {
    const rows = fr.auth_methods || [];
    authTbody.innerHTML = rows.length === 0
      ? `<tr><td colspan="4" class="empty-cell">No auth method events recorded yet.</td></tr>`
      : rows.map((r) => `<tr>
          <td class="mono">${escapeHtml(r.event)}</td>
          <td><span class="badge">${escapeHtml(r.method || "unknown")}</span></td>
          <td>${formatPlatformBadge(r.platform)}</td>
          <td class="mono">${fmtNum(r.actors)}</td>
        </tr>`).join("");
  }

  // Tab 5: Traffic, Features & Errors
  const sourcesTbody = $("analytics-sources-tbody");
  if (sourcesTbody) {
    const sources = data.traffic_sources || [];
    sourcesTbody.innerHTML = sources.length === 0
      ? `<tr><td colspan="4" class="empty-cell">No referrer or UTM traffic recorded yet.</td></tr>`
      : sources.map((s) => {
          const med = [s.medium, s.campaign].filter(Boolean).join(" / ");
          return `<tr>
            <td class="mono">${escapeHtml(s.source || "direct")}</td>
            <td class="hint">${escapeHtml(med || "—")}</td>
            <td class="mono">${fmtNum(s.actors)}</td>
            <td class="mono">${fmtNum(s.events)}</td>
          </tr>`;
        }).join("");
  }

  const pagesTbody = $("analytics-pages-tbody");
  if (pagesTbody) {
    const pages = data.top_pages || [];
    pagesTbody.innerHTML = pages.length === 0
      ? `<tr><td colspan="3" class="empty-cell">No page views recorded yet.</td></tr>`
      : pages.map((p) => `<tr>
          <td class="mono">${escapeHtml(p.path || "/")}</td>
          <td class="mono">${fmtNum(p.views)}</td>
          <td class="mono">${fmtNum(p.actors)}</td>
        </tr>`).join("");
  }

  const featuresTbody = $("analytics-features-tbody");
  if (featuresTbody) {
    const features = data.features || [];
    featuresTbody.innerHTML = features.length === 0
      ? `<tr><td colspan="4" class="empty-cell">No feature events tracked yet.</td></tr>`
      : features.map((f) => `<tr>
          <td class="mono">${escapeHtml(f.feature)}</td>
          <td>${formatPlatformBadge(f.platform)}</td>
          <td class="mono">${fmtNum(f.uses)}</td>
          <td class="mono">${fmtNum(f.actors)}</td>
        </tr>`).join("");
  }

  const errorsTbody = $("analytics-errors-tbody");
  if (errorsTbody) {
    const hotspots = data.error_hotspots || [];
    errorsTbody.innerHTML = hotspots.length === 0
      ? `<tr><td colspan="4" class="empty-cell">No error reports in this window.</td></tr>`
      : hotspots.map((h) => {
          const rate = h.errors_per_1k_sessions != null ? `${Number(h.errors_per_1k_sessions).toFixed(1)}` : "—";
          return `<tr>
            <td>${formatPlatformBadge(h.platform)} <span class="mono">${escapeHtml(h.app_version || "unknown")}</span></td>
            <td class="mono">${escapeHtml(h.context || "general")}</td>
            <td class="mono">${fmtNum(h.errors)}</td>
            <td class="mono">${escapeHtml(rate)}</td>
          </tr>`;
        }).join("");
  }
}

let analyticsLivePollTimer = null;

async function loadLivePresence() {
  const platform = $("analytics-platform")?.value || "all";
  const tier = $("analytics-tier")?.value || "all";
  const params = new URLSearchParams({ resource: "live", platform, tier, window: "180" });
  const result = await api(`/api/analytics?${params}`);
  if (result && !result.error) {
    renderLivePresence(result);
  }
  return result;
}

function syncAnalyticsLivePolling() {
  if (analyticsLivePollTimer) {
    clearInterval(analyticsLivePollTimer);
    analyticsLivePollTimer = null;
  }
  const autoEl = $("analytics-live-auto");
  if (!autoEl || !autoEl.checked) return;
  analyticsLivePollTimer = setInterval(() => {
    if (document.visibilityState !== "visible") return;
    const panel = $("analytics-heading")?.closest("section");
    if (!panel || panel.classList.contains("hidden")) return;
    loadLivePresence().catch(() => {});
  }, 30_000);
}

async function loadAnalytics() {
  const days = $("analytics-days")?.value || "30";
  const platform = $("analytics-platform")?.value || "all";
  const tier = $("analytics-tier")?.value || "all";
  const params = new URLSearchParams({ days, platform, tier });
  const result = await api(`/api/analytics?${params}`);
  renderAnalytics(result);
  syncAnalyticsLivePolling();
  return result;
}

$("analytics-live-auto")?.addEventListener("change", () => {
  syncAnalyticsLivePolling();
  if ($("analytics-live-auto")?.checked) {
    loadLivePresence().catch(() => {});
  }
});

["analytics-days", "analytics-platform", "analytics-tier"].forEach((id) => {
  $(id)?.addEventListener("change", () => {
    loadAnalytics().catch((err) => renderAnalytics({ error: err.message }));
  });
});

$("analytics-refresh-btn")?.addEventListener("click", async (event) => {
  const btn = event.currentTarget;
  btn.disabled = true;
  try {
    await loadAnalytics();
  } catch (err) {
    renderAnalytics({ error: err.message });
  } finally {
    btn.disabled = false;
  }
});

document.querySelectorAll("[data-analytics-tab]").forEach((tabBtn) => {
  tabBtn.addEventListener("click", () => {
    const target = tabBtn.getAttribute("data-analytics-tab");
    document.querySelectorAll("[data-analytics-tab]").forEach((b) => {
      const active = b.getAttribute("data-analytics-tab") === target;
      b.classList.toggle("is-active", active);
      b.setAttribute("aria-selected", active ? "true" : "false");
    });
    document.querySelectorAll("[data-analytics-pane]").forEach((pane) => {
      pane.classList.toggle("hidden", pane.getAttribute("data-analytics-pane") !== target);
    });
  });
});

// ============================================================================
// Anti-Abuse & Multi-Account Monitor
// ============================================================================
const ABUSE_REASON_LABELS = {
  device_limit_reached: "Device limit reached",
  ip_limit_reached: "IP / subnet limit reached",
  email_already_claimed: "Email already claimed",
  oauth_already_claimed: "OAuth account already claimed",
  disposable_email: "Disposable / temp email",
};

function formatAbuseReason(reason) {
  const key = String(reason || "unknown").trim().toLowerCase();
  return ABUSE_REASON_LABELS[key] || key.replace(/_/g, " ");
}

function formatAbuseTimestamp(iso) {
  if (!iso) return "—";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return "—";
  return dt.toLocaleString("en-MY", {
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function renderAbuseSampleEmails(emails) {
  if (!Array.isArray(emails) || emails.length === 0) {
    return `<span class="hint">Deleted / no email</span>`;
  }
  return emails
    .map(
      (email) =>
        `<button type="button" class="btn btn-xs btn-ghost mono" data-abuse-inspect-email="${escapeHtml(email)}" title="Inspect in Users & Passes" style="margin: 1px 4px 1px 0; padding: 2px 6px;">${escapeHtml(email)}</button>`,
    )
    .join("");
}

function renderAbuseClusterTable(tbodyEl, clusters, emptyMessage) {
  if (!tbodyEl) return;
  if (!Array.isArray(clusters) || clusters.length === 0) {
    tbodyEl.innerHTML = `<tr><td colspan="7" class="empty-cell">${escapeHtml(emptyMessage)}</td></tr>`;
    return;
  }
  tbodyEl.innerHTML = clusters
    .map((row) => {
      const accounts = Number(row.account_count || 0);
      const signups = Number(row.signup_count || 0);
      const granted = Number(row.granted_count || 0);
      const denied = Number(row.denied_count || 0);
      const platforms = Array.isArray(row.platforms) && row.platforms.length > 0
        ? row.platforms.map((p) => formatPlatformBadge(p)).join(" ")
        : `<span class="hint">—</span>`;
      const alertClass = accounts >= 4 || denied >= 2 ? "badge-danger" : accounts >= 2 ? "badge-warn" : "";
      return `<tr>
        <td class="mono">${escapeHtml(row.hash_short || "—")}</td>
        <td><span class="badge mono ${alertClass}">${fmtNum(accounts)}</span></td>
        <td class="mono">${fmtNum(signups)}</td>
        <td class="mono">${fmtNum(granted)} / <span class="${denied > 0 ? "text-danger" : "hint"}">${fmtNum(denied)}</span></td>
        <td>${platforms}</td>
        <td>${renderAbuseSampleEmails(row.sample_emails)}</td>
        <td class="mono">${escapeHtml(formatAbuseTimestamp(row.last_seen))}</td>
      </tr>`;
    })
    .join("");
}

function renderAbuseVelocityChart(velocity, granularity) {
  const el = $("abuse-velocity-chart");
  const metaEl = $("abuse-velocity-meta");
  if (!el) return;
  if (!Array.isArray(velocity) || velocity.length === 0) {
    el.innerHTML = `<div class="analytics-empty" style="width:100%;">No signup data in this window.</div>`;
    return;
  }
  const maxVal = Math.max(1, ...velocity.map((v) => Number(v.signups || 0)));
  const totalSignups = velocity.reduce((s, v) => s + Number(v.signups || 0), 0);
  if (metaEl) {
    metaEl.textContent = `${fmtNum(totalSignups)} signups · ${granularity === "hour" ? "Hourly" : "Daily"} buckets`;
  }
  const step = Math.max(1, Math.ceil(velocity.length / 8));
  el.innerHTML = velocity
    .map((v, idx) => {
      const signups = Number(v.signups || 0);
      const granted = Number(v.granted || 0);
      const denied = Number(v.denied || 0);
      const height = signups > 0 ? Math.max(6, Math.round((signups / maxVal) * 100)) : 2;
      const isPeak = signups > 0 && signups === maxVal;
      const dt = new Date(v.bucket);
      const label =
        granularity === "hour"
          ? `${String(dt.getUTCHours()).padStart(2, "0")}h`
          : String(v.bucket || "").slice(5, 10);
      const showLbl = idx === 0 || idx === velocity.length - 1 || idx % step === 0;
      const title = `${formatAbuseTimestamp(v.bucket)}: ${fmtNum(signups)} signups · ${fmtNum(granted)} granted · ${fmtNum(denied)} denied`;
      return `<div class="analytics-bar-col${isPeak ? " is-peak" : ""}" title="${escapeHtml(title)}">
        <div class="analytics-bar-fill" style="height:${height}%"></div>
        ${showLbl ? `<span class="analytics-bar-lbl">${escapeHtml(label)}</span>` : ""}
      </div>`;
    })
    .join("");
}

function renderAbuseMonitor(data) {
  const errEl = $("abuse-error");
  if (!errEl) return;
  if (!data || data.error) {
    errEl.textContent = data?.error || "Could not load anti-abuse summary.";
    errEl.classList.remove("hidden");
    return;
  }
  errEl.classList.add("hidden");

  const ov = data.overview || {};
  const settings = data.settings || {};
  const setText = (id, text) => {
    const node = $(id);
    if (node) node.textContent = text;
  };

  const multiDevices = Number(ov.multi_account_devices || 0);
  const multiIps = Number(ov.multi_account_ips || 0);
  const multiSubnets = Number(ov.multi_account_subnets || 0);
  const claimsGranted = Number(ov.claims_granted || 0);
  const claimsDenied = Number(ov.claims_denied || 0);

  setText("abuse-kpi-devices", fmtNum(multiDevices));
  setText("abuse-kpi-networks", `IPs (2+): ${fmtNum(multiIps)} · Subnets (3+): ${fmtNum(multiSubnets)}`);
  setText("abuse-kpi-signups", fmtNum(ov.total_signups));
  setText(
    "abuse-kpi-signups-sub",
    `24h: ${fmtNum(ov.signups_24h)} · Fingerprinted: ${fmtNum(ov.fingerprinted_signups)}`,
  );
  setText("abuse-kpi-claims", `${fmtNum(claimsGranted)} / ${fmtNum(claimsDenied)}`);
  setText(
    "abuse-kpi-claims-sub",
    `Confirmed unclaimed: ${fmtNum(ov.confirmed_unclaimed)} · Unconfirmed: ${fmtNum(ov.unconfirmed_signups)}`,
  );
  setText(
    "abuse-kpi-limits",
    `${settings.max_claims_per_device ?? 1} dev · ${settings.max_claims_per_ip ?? 2} IP · ${settings.max_claims_per_subnet ?? 5} /24`,
  );
  setText(
    "abuse-kpi-limits-sub",
    `Window: ${settings.ip_window_hours ?? 168}h · Turnstile: ${settings.require_turnstile === false ? "Off" : "On"} · Disposable: ${settings.block_disposable_emails === false ? "Off" : "Block"}`,
  );

  updateSidebarBadge("nav-badge-abuse", multiDevices + claimsDenied, {
    alertWhenPositive: true,
    hideWhenZero: true,
  });

  renderAbuseClusterTable(
    $("abuse-devices-tbody"),
    data.same_device_clusters || [],
    "No multi-account devices detected in this window.",
  );
  renderAbuseClusterTable(
    $("abuse-ips-tbody"),
    data.same_ip_clusters || [],
    "No multi-account IPs detected in this window.",
  );
  renderAbuseClusterTable(
    $("abuse-subnets-tbody"),
    data.same_subnet_clusters || [],
    "No multi-account subnets (3+) detected in this window.",
  );

  renderAbuseVelocityChart(data.velocity || [], data.granularity || "day");
  renderBarsList(
    $("abuse-denial-reasons"),
    data.denial_reasons || [],
    (r) => escapeHtml(formatAbuseReason(r.reason)),
    (r) => Number(r.total || 0),
    () => "blocked",
    "",
  );

  const deniedRows = data.recent_denied_claims || [];
  const deniedTbody = $("abuse-denied-tbody");
  if (deniedTbody) {
    deniedTbody.innerHTML =
      deniedRows.length === 0
        ? `<tr><td colspan="6" class="empty-cell">No blocked starter-token claims in this window.</td></tr>`
        : deniedRows
            .map(
              (r) => `<tr>
                <td class="mono">${escapeHtml(formatAbuseTimestamp(r.created_at))}</td>
                <td>${
                  r.email
                    ? `<button type="button" class="btn btn-xs btn-ghost mono" data-abuse-inspect-email="${escapeHtml(r.email)}">${escapeHtml(r.email)}</button>`
                    : `<span class="hint">Deleted account</span>`
                }</td>
                <td><span class="badge badge-danger">${escapeHtml(formatAbuseReason(r.denial_reason))}</span></td>
                <td>${formatPlatformBadge(r.platform)}</td>
                <td class="mono">${escapeHtml(r.device_hash_short || "—")}</td>
                <td class="mono">${escapeHtml(r.ip_hash_short || "—")}</td>
              </tr>`,
            )
            .join("");
  }
}

async function loadAbuseMonitor() {
  const days = $("abuse-days")?.value || "7";
  const params = new URLSearchParams({ days });
  const result = await api(`/api/abuse?${params}`);
  renderAbuseMonitor(result);
  return result;
}

$("abuse-days")?.addEventListener("change", () => {
  loadAbuseMonitor().catch((err) => renderAbuseMonitor({ error: err.message }));
});

$("abuse-refresh-btn")?.addEventListener("click", async (event) => {
  const btn = event.currentTarget;
  btn.disabled = true;
  try {
    await loadAbuseMonitor();
  } catch (err) {
    renderAbuseMonitor({ error: err.message });
  } finally {
    btn.disabled = false;
  }
});

document.querySelectorAll("[data-abuse-tab]").forEach((tabBtn) => {
  tabBtn.addEventListener("click", () => {
    const target = tabBtn.getAttribute("data-abuse-tab");
    document.querySelectorAll("[data-abuse-tab]").forEach((b) => {
      const active = b.getAttribute("data-abuse-tab") === target;
      b.classList.toggle("is-active", active);
      b.setAttribute("aria-selected", active ? "true" : "false");
    });
    document.querySelectorAll("[data-abuse-pane]").forEach((pane) => {
      pane.classList.toggle("hidden", pane.getAttribute("data-abuse-pane") !== target);
    });
  });
});

$("abuse-panel")?.addEventListener("click", (event) => {
  const btn = event.target.closest("[data-abuse-inspect-email]");
  if (!btn) return;
  const email = btn.getAttribute("data-abuse-inspect-email") || "";
  if (!email) return;
  switchView("users");
  const searchInput = $("user-search");
  if (searchInput) {
    searchInput.value = email;
    searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    searchInput.focus();
  }
});

// ── API Proxy Credits Admin Section ────────────────────────────────────
function fmtProxyUsd(val) {
  const n = Number(val ?? 0);
  return Number.isFinite(n) ? `$${n.toFixed(4)}` : "$0.0000";
}

function fmtProxyTimestamp(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

let proxyModelsCache = [];
let proxyTopupsCache = [];

function renderProxyTopupCodes() {
  const topupsTbody = $("proxy-topups-tbody");
  if (!topupsTbody) return;
  const q = ($("proxy-topup-search")?.value || "").trim().toLowerCase();
  const filtered = q
    ? proxyTopupsCache.filter((r) => {
        const hay = `${r.reference_code || ""} ${r.email || ""} ${r.user_id || ""} ${r.sociabuzz_name || ""} ${r.status || ""}`.toLowerCase();
        return hay.includes(q);
      })
    : proxyTopupsCache;

  if (filtered.length === 0) {
    topupsTbody.innerHTML = q
      ? '<tr><td colspan="6" class="empty-cell">No payment codes match that search.</td></tr>'
      : '<tr><td colspan="6" class="empty-cell">No API payment codes generated yet.</td></tr>';
    return;
  }

  topupsTbody.innerHTML = filtered
    .map((r) => {
      const statusBadge =
        r.status === "approved"
          ? '<span class="badge badge-ok">Approved</span>'
          : r.status === "rejected"
            ? '<span class="badge badge-danger">Rejected</span>'
            : '<span class="badge badge-warn">Pending</span>';
      const sbSub = r.sociabuzz_name ? `<div class="hint">SociaBuzz: ${escapeHtml(r.sociabuzz_name)}</div>` : "";
      const localPaySub =
        r.paid_currency &&
        r.paid_currency !== "ANY" &&
        r.paid_amount !== null &&
        r.paid_amount !== undefined &&
        Number.isFinite(Number(r.paid_amount)) &&
        Number(r.paid_amount) > 0
          ? `<div class="hint mono">Pay: ${escapeHtml(r.paid_currency)} ${escapeHtml(Number(r.paid_amount).toFixed(2))}</div>`
          : "";
      const uidSub = r.user_id ? `<div class="hint mono" style="font-size:11px;">${escapeHtml(r.user_id)}</div>` : "";
      const existingVal = r.amount_usd !== null && Number.isFinite(Number(r.amount_usd)) && Number(r.amount_usd) > 0
        ? Number(r.amount_usd).toFixed(2)
        : "";
      const amountCell =
        r.status === "pending"
          ? `<input type="number" class="input mono" style="width:110px;padding:4px 8px;" step="0.01" min="0.01" placeholder="e.g. 5.00" value="${existingVal}" data-topup-usd-input="${escapeHtml(r.id)}" />${localPaySub}`
          : `<span class="mono">${r.amount_usd !== null ? escapeHtml(fmtProxyUsd(r.amount_usd)) : "—"}</span>${localPaySub}`;
      const actionsCell =
        r.status === "pending"
          ? `<div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button type="button" class="btn btn-primary btn-xs" data-proxy-topup-approve="${escapeHtml(r.id)}" data-ref-code="${escapeHtml(r.reference_code)}">Add Balance</button>
              <button type="button" class="btn btn-danger btn-xs" data-proxy-topup-reject="${escapeHtml(r.id)}" data-ref-code="${escapeHtml(r.reference_code)}">Reject</button>
            </div>`
          : `<span class="hint">${escapeHtml(r.reviewed_at ? fmtProxyTimestamp(r.reviewed_at) : "—")}</span>`;
      return `<tr>
        <td class="mono"><strong>${escapeHtml(r.reference_code)}</strong></td>
        <td><strong>${escapeHtml(r.email)}</strong>${sbSub}${uidSub}</td>
        <td>${escapeHtml(fmtProxyTimestamp(r.created_at))}</td>
        <td>${statusBadge}</td>
        <td>${amountCell}</td>
        <td>${actionsCell}</td>
      </tr>`;
    })
    .join("");
}

function renderProxyCredits(payload) {
  const usersTbody = $("proxy-users-tbody");
  const logsTbody = $("proxy-logs-tbody");
  const modelsTbody = $("proxy-models-tbody");
  const topupsTbody = $("proxy-topups-tbody");
  if (!usersTbody || !logsTbody) return;

  if (!payload || payload.error) {
    const msg = escapeHtml(payload?.error || "Could not load API keys data.");
    usersTbody.innerHTML = `<tr><td colspan="5" class="empty-cell">${msg}</td></tr>`;
    logsTbody.innerHTML = `<tr><td colspan="9" class="empty-cell">${msg}</td></tr>`;
    if (modelsTbody) modelsTbody.innerHTML = `<tr><td colspan="6" class="empty-cell">${msg}</td></tr>`;
    if (topupsTbody) topupsTbody.innerHTML = `<tr><td colspan="6" class="empty-cell">${msg}</td></tr>`;
    return;
  }

  const users = Array.isArray(payload.users) ? payload.users : [];
  const logs = Array.isArray(payload.logs) ? payload.logs : [];
  const models = Array.isArray(payload.models) ? payload.models : [];
  const topups = Array.isArray(payload.topup_requests) ? payload.topup_requests : [];
  proxyModelsCache = models;
  proxyTopupsCache = topups;
  const summary = payload.summary || {};
  const pendingCount = Number(summary.pending_topups ?? topups.filter((r) => r.status === "pending").length);

  if ($("proxy-stat-users")) $("proxy-stat-users").textContent = String(summary.total_users ?? users.length);
  if ($("proxy-stat-keys")) $("proxy-stat-keys").textContent = String(summary.active_keys ?? 0);
  if ($("proxy-stat-balance")) $("proxy-stat-balance").textContent = fmtProxyUsd(summary.total_balance ?? 0);
  if ($("proxy-stat-cost")) $("proxy-stat-cost").textContent = fmtProxyUsd(summary.recent_cost ?? 0);
  updateSidebarBadge("nav-badge-proxy", pendingCount > 0 ? pendingCount : users.length, {
    alertWhenPositive: pendingCount > 0,
    hideWhenZero: true,
  });

  renderProxyTopupCodes();

  if (users.length === 0) {
    usersTbody.innerHTML = '<tr><td colspan="5" class="empty-cell">No API proxy users yet. Top up any signed-up user email above to provision them.</td></tr>';
  } else {
    usersTbody.innerHTML = users
      .map((u) => {
        const email = escapeHtml(u.email || u.id);
        const prefix = u.api_key_prefix ? `<span class="mono">${escapeHtml(u.api_key_prefix)}••••</span>` : '<span class="hint">Not generated</span>';
        const bal = escapeHtml(fmtProxyUsd(u.credits_remaining));
        const updated = escapeHtml(fmtProxyTimestamp(u.updated_at || u.created_at));
        return `<tr>
          <td>${email}</td>
          <td>${prefix}</td>
          <td class="mono">${bal}</td>
          <td>${updated}</td>
          <td><button type="button" class="btn btn-secondary btn-xs" data-proxy-fill-email="${escapeHtml(u.email || u.id)}">Top up</button></td>
        </tr>`;
      })
      .join("");
  }

  if (modelsTbody) {
    if (models.length === 0) {
      modelsTbody.innerHTML = '<tr><td colspan="6" class="empty-cell">No curated API models added yet. Add models above to show them on <span class="mono">/models#api</span> and <span class="mono">/api/v1/models</span>.</td></tr>';
    } else {
      modelsTbody.innerHTML = models
        .map((m) => {
          const ctx = Number(m.context_window || 128000) >= 1000
            ? `${Math.round(Number(m.context_window || 128000) / 1000)}K`
            : String(m.context_window || 128000);
          const price =
            m.prompt_price_per_1m !== null && m.completion_price_per_1m !== null
              ? `$${Number(m.prompt_price_per_1m).toFixed(2)} / $${Number(m.completion_price_per_1m).toFixed(2)}`
              : "Auto";
          const statusBadge = m.is_enabled
            ? '<span class="badge badge-ok">Visible</span>'
            : '<span class="badge">Hidden</span>';
          const toggleLabel = m.is_enabled ? "Hide" : "Show";
          return `<tr>
            <td><strong>${escapeHtml(m.display_name)}</strong>${m.description ? `<div class="hint">${escapeHtml(m.description)}</div>` : ""}</td>
            <td class="mono">${escapeHtml(m.model_id)}</td>
            <td class="mono">${escapeHtml(ctx)}</td>
            <td class="mono">${escapeHtml(price)}</td>
            <td>${statusBadge}</td>
            <td style="display:flex;gap:6px;flex-wrap:wrap;">
              <button type="button" class="btn btn-secondary btn-xs" data-proxy-model-toggle="${escapeHtml(m.id)}" data-next-enabled="${m.is_enabled ? "false" : "true"}">${toggleLabel}</button>
              <button type="button" class="btn btn-secondary btn-xs" data-proxy-model-edit="${escapeHtml(m.id)}">Edit</button>
              <button type="button" class="btn btn-danger btn-xs" data-proxy-model-delete="${escapeHtml(m.id)}" data-model-name="${escapeHtml(m.display_name)}">Delete</button>
            </td>
          </tr>`;
        })
        .join("");
    }
  }

  if (logs.length === 0) {
    logsTbody.innerHTML = '<tr><td colspan="9" class="empty-cell">No API proxy requests logged yet.</td></tr>';
  } else {
    logsTbody.innerHTML = logs
      .map((row) => {
        const ts = escapeHtml(fmtProxyTimestamp(row.created_at));
        const user = escapeHtml(row.email || row.user_id);
        const keyLabel = escapeHtml(row.api_key_name || "Default Key");
        const keyPrefix = row.api_key_prefix ? `<div class="hint mono">${escapeHtml(row.api_key_prefix)}••••</div>` : "";
        const model = escapeHtml(row.model || "unknown");
        const mode = row.is_stream ? '<span class="badge badge-ok">Stream</span>' : '<span class="badge">JSON</span>';
        const statusCode = Number(row.status_code || 200);
        const promptTok = Number(row.prompt_tokens || 0).toLocaleString("en-US");
        const compTok = Number(row.completion_tokens || 0).toLocaleString("en-US");
        const totalTok = Number(row.total_tokens || (Number(row.prompt_tokens || 0) + Number(row.completion_tokens || 0))).toLocaleString("en-US");
        const latencyMs = Number(row.latency_ms || 0);
        const latency = latencyMs >= 1000 ? `${(latencyMs / 1000).toFixed(2)}s` : latencyMs > 0 ? `${Math.round(latencyMs)}ms` : "—";
        const cost = escapeHtml(fmtProxyUsd(row.cost_deducted));
        return `<tr>
          <td>${ts}</td>
          <td>${user}</td>
          <td><strong>${keyLabel}</strong>${keyPrefix}</td>
          <td class="mono">${model}</td>
          <td>${mode}</td>
          <td class="mono">${statusCode}</td>
          <td class="mono">${promptTok} / ${compTok} / ${totalTok}</td>
          <td class="mono">${escapeHtml(latency)}</td>
          <td class="mono">${cost}</td>
        </tr>`;
      })
      .join("");
  }
}

async function loadProxyCredits() {
  const data = await api("/api/proxy-credits");
  renderProxyCredits(data);
  return data;
}

$("proxy-topup-search")?.addEventListener("input", () => {
  renderProxyTopupCodes();
});

$("proxy-credits-refresh-btn")?.addEventListener("click", async (event) => {
  const btn = event.currentTarget;
  btn.disabled = true;
  try {
    await loadProxyCredits();
    showToast("Refreshed API proxy credits.");
  } catch (err) {
    showToast(err.message || "Failed to refresh API proxy credits.", true);
  } finally {
    btn.disabled = false;
  }
});

document.querySelectorAll("[data-proxy-preset]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const val = Number(btn.getAttribute("data-proxy-preset"));
    const input = $("proxy-topup-amount");
    if (input && Number.isFinite(val)) {
      input.value = val.toFixed(2);
    }
  });
});

$("proxy-credits-panel")?.addEventListener("click", async (event) => {
  const approveTopupBtn = event.target.closest("[data-proxy-topup-approve]");
  if (approveTopupBtn) {
    const id = approveTopupBtn.getAttribute("data-proxy-topup-approve");
    const refCode = approveTopupBtn.getAttribute("data-ref-code") || "";
    const usdInput = document.querySelector(`[data-topup-usd-input="${id}"]`);
    const amountUsd = Number(usdInput?.value);
    if (!Number.isFinite(amountUsd) || amountUsd <= 0) {
      showToast("Enter a valid positive USD amount to credit.", true);
      usdInput?.focus();
      return;
    }
    if (!window.confirm(`Approve ${refCode} and credit $${amountUsd.toFixed(2)} USD?`)) return;
    approveTopupBtn.disabled = true;
    try {
      const res = await api("/api/proxy-credits", {
        method: "POST",
        body: JSON.stringify({ action: "approve_topup_request", id, amount_usd: amountUsd }),
      });
      showToast(`Approved ${refCode}: credited $${amountUsd.toFixed(2)} USD (new balance ${fmtProxyUsd(res.credits_remaining)}).`);
      await loadProxyCredits();
    } catch (err) {
      showToast(err.message || "Failed to approve top-up.", true);
      approveTopupBtn.disabled = false;
    }
    return;
  }

  const rejectTopupBtn = event.target.closest("[data-proxy-topup-reject]");
  if (rejectTopupBtn) {
    const id = rejectTopupBtn.getAttribute("data-proxy-topup-reject");
    const refCode = rejectTopupBtn.getAttribute("data-ref-code") || "";
    if (!window.confirm(`Reject top-up request ${refCode}?`)) return;
    rejectTopupBtn.disabled = true;
    try {
      await api("/api/proxy-credits", {
        method: "POST",
        body: JSON.stringify({ action: "reject_topup_request", id }),
      });
      showToast(`Rejected ${refCode}.`);
      await loadProxyCredits();
    } catch (err) {
      showToast(err.message || "Failed to reject top-up.", true);
      rejectTopupBtn.disabled = false;
    }
    return;
  }

  const fillBtn = event.target.closest("[data-proxy-fill-email]");
  if (fillBtn) {
    const email = fillBtn.getAttribute("data-proxy-fill-email") || "";
    const input = $("proxy-topup-target");
    if (input && email) {
      input.value = email;
      input.focus();
    }
    return;
  }

  const editBtn = event.target.closest("[data-proxy-model-edit]");
  if (editBtn) {
    const id = editBtn.getAttribute("data-proxy-model-edit");
    const m = proxyModelsCache.find((x) => x.id === id);
    if (!m) return;
    if ($("proxy-model-id")) $("proxy-model-id").value = m.model_id || "";
    if ($("proxy-model-name")) $("proxy-model-name").value = m.display_name || "";
    if ($("proxy-model-context")) $("proxy-model-context").value = String(m.context_window || 128000);
    if ($("proxy-model-category")) $("proxy-model-category").value = m.category || "general";
    if ($("proxy-model-prompt-price")) $("proxy-model-prompt-price").value = m.prompt_price_per_1m ?? "";
    if ($("proxy-model-completion-price")) $("proxy-model-completion-price").value = m.completion_price_per_1m ?? "";
    if ($("proxy-model-sort")) $("proxy-model-sort").value = String(m.sort_order ?? 100);
    if ($("proxy-model-desc")) $("proxy-model-desc").value = m.description || "";
    if ($("proxy-model-enabled")) $("proxy-model-enabled").checked = Boolean(m.is_enabled);
    $("proxy-model-id")?.focus();
    return;
  }

  const toggleBtn = event.target.closest("[data-proxy-model-toggle]");
  if (toggleBtn) {
    const id = toggleBtn.getAttribute("data-proxy-model-toggle");
    const nextEnabled = toggleBtn.getAttribute("data-next-enabled") === "true";
    toggleBtn.disabled = true;
    try {
      await api("/api/proxy-credits", {
        method: "POST",
        body: JSON.stringify({ action: "toggle_model", id, is_enabled: nextEnabled }),
      });
      showToast(nextEnabled ? "Model is now visible on /models#api." : "Model hidden from /models#api.");
      await loadProxyCredits();
    } catch (err) {
      showToast(err.message || "Failed to toggle model.", true);
      toggleBtn.disabled = false;
    }
    return;
  }

  const delBtn = event.target.closest("[data-proxy-model-delete]");
  if (delBtn) {
    const id = delBtn.getAttribute("data-proxy-model-delete");
    const name = delBtn.getAttribute("data-model-name") || "this model";
    if (!window.confirm(`Delete ${name} from curated API models?`)) return;
    delBtn.disabled = true;
    try {
      await api("/api/proxy-credits", {
        method: "POST",
        body: JSON.stringify({ action: "delete_model", id }),
      });
      showToast(`Deleted ${name}.`);
      await loadProxyCredits();
    } catch (err) {
      showToast(err.message || "Failed to delete model.", true);
      delBtn.disabled = false;
    }
  }
});

$("proxy-model-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const saveBtn = $("proxy-model-save-btn");
  const modelId = ($("proxy-model-id")?.value || "").trim();
  const displayName = ($("proxy-model-name")?.value || "").trim();
  if (!modelId || !displayName) {
    showToast("Model ID and Display Name are required.", true);
    return;
  }
  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.textContent = "Saving…";
  }
  try {
    await api("/api/proxy-credits", {
      method: "POST",
      body: JSON.stringify({
        action: "upsert_model",
        model_id: modelId,
        display_name: displayName,
        context_window: Number($("proxy-model-context")?.value || 128000),
        category: ($("proxy-model-category")?.value || "general").trim(),
        prompt_price_per_1m: $("proxy-model-prompt-price")?.value || null,
        completion_price_per_1m: $("proxy-model-completion-price")?.value || null,
        sort_order: Number($("proxy-model-sort")?.value ?? 100),
        description: ($("proxy-model-desc")?.value || "").trim(),
        is_enabled: Boolean($("proxy-model-enabled")?.checked),
      }),
    });
    showToast(`Saved ${displayName} (${modelId}).`);
    $("proxy-model-form")?.reset();
    if ($("proxy-model-context")) $("proxy-model-context").value = "128000";
    if ($("proxy-model-category")) $("proxy-model-category").value = "general";
    if ($("proxy-model-sort")) $("proxy-model-sort").value = "100";
    if ($("proxy-model-enabled")) $("proxy-model-enabled").checked = true;
    await loadProxyCredits();
  } catch (err) {
    showToast(err.message || "Failed to save model.", true);
  } finally {
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.textContent = "Save Model";
    }
  }
});

$("proxy-topup-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const targetInput = $("proxy-topup-target");
  const amountInput = $("proxy-topup-amount");
  const submitBtn = $("proxy-topup-submit");
  const statusEl = $("proxy-topup-status");
  const target = (targetInput?.value || "").trim();
  const amount = Number(amountInput?.value);

  if (!target) {
    showToast("Enter a user email or UUID.", true);
    targetInput?.focus();
    return;
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    showToast("Enter a positive credit amount.", true);
    amountInput?.focus();
    return;
  }

  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = "Adding…";
  }
  if (statusEl) statusEl.textContent = "Crediting user balance…";

  try {
    const res = await api("/api/proxy-credits", {
      method: "POST",
      body: JSON.stringify({ action: "topup", target, amount }),
    });
    const msg = `Added ${fmtProxyUsd(res.amount_added)} to ${res.email || res.user_id}. New balance: ${fmtProxyUsd(res.credits_remaining)}.`;
    if (statusEl) statusEl.textContent = msg;
    showToast(msg);
    await loadProxyCredits();
  } catch (err) {
    const msg = err.message || "Top-up failed.";
    if (statusEl) statusEl.textContent = msg;
    showToast(msg, true);
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = "Add Credits";
    }
  }
});






// ── Free Refill Tracker ─────────────────────────────────────────────────────
async function loadRefillTracker() {
  const days = $("refills-days")?.value || "30";
  try {
    renderRefillTracker(await api(`/api/power-users?view=refills&days=${encodeURIComponent(days)}`));
  } catch (err) {
    showToast(err.message, true);
  }
}

function renderRefillTracker(data) {
  const t = data.totals || {};
  const kpi = (label, value, sub = "") =>
    `<div class="panel" style="padding:12px 14px;"><div style="opacity:.7;font-size:12px;">${escapeHtml(label)}</div><div class="mono" style="font-size:22px;font-weight:700;">${escapeHtml(String(value))}</div><div style="opacity:.6;font-size:11px;">${escapeHtml(sub)}</div></div>`;
  $("refills-kpis").innerHTML = [
    kpi("Claims today", fmtNum(t.claims_today), `${fmtNum(t.users_today)} users`),
    kpi("Tokens granted today", fmtNum(t.tokens_today)),
    kpi("Claims all-time", fmtNum(t.claims_all), `${fmtNum(t.users_all)} unique users`),
    kpi("Tokens granted all-time", fmtNum(t.tokens_all)),
    ...(data.platforms || []).map((p) => kpi(`Platform: ${p.platform}`, fmtNum(p.claims), `${fmtNum(p.tokens)} tokens (${data.days}d)`)),
  ].join("");

  const rows = (items, cols, empty) =>
    items.length ? items.map((r) => `<tr>${cols(r)}</tr>`).join("") : `<tr><td colspan="6" class="empty-cell">${empty}</td></tr>`;
  const when = (iso) => escapeHtml(new Date(iso).toLocaleString());
  const who = (r) => `<td>${escapeHtml(r.email || r.user_id)}</td>`;

  $("refills-daily-tbody").innerHTML = rows(data.daily || [], (r) =>
    `<td class="mono">${escapeHtml(r.day)}</td><td>${fmtNum(r.claims)}</td><td>${fmtNum(r.tokens)}</td><td>${fmtNum(r.users)}</td>`, "No claims in this range.");
  $("refills-top-tbody").innerHTML = rows(data.top_users || [], (r) =>
    `${who(r)}<td>${fmtNum(r.claims)}</td><td>${fmtNum(r.tokens)}</td><td>${fmtNum(r.distinct_ips)}</td><td>${when(r.last_claim)}</td>`, "No claimers yet.");
  $("refills-ips-tbody").innerHTML = rows(data.shared_ips || [], (r) =>
    `<td class="mono">${escapeHtml(r.ip_ref)}</td><td>${fmtNum(r.users)}</td><td>${fmtNum(r.claims)}</td><td>${fmtNum(r.tokens)}</td>`, "No shared networks detected.");
  $("refills-recent-tbody").innerHTML = rows(data.recent || [], (r) =>
    `<td>${when(r.claimed_at)}</td>${who(r)}<td>${fmtNum(r.tokens_granted)}</td><td>${escapeHtml(r.platform)}</td><td class="mono">${escapeHtml(r.ip_ref || "—")}</td>`, "No claims yet.");
}

$("refresh-refills-btn")?.addEventListener("click", loadRefillTracker);
$("refills-days")?.addEventListener("change", loadRefillTracker);
