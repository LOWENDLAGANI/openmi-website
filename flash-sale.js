/* Openmi Flash Sale — Live Countdown Sticky Bar & First-Visit Takeover Modal
 * Ends: 2026-12-29T04:00:00Z
 */
(function () {
  if (window.__openmiFlashSaleMounted) return;
  window.__openmiFlashSaleMounted = true;

  const SALE_END_ISO = "2026-12-29T04:00:00Z";
  const SALE_END_MS = Date.parse(SALE_END_ISO);
  const MODAL_SEEN_KEY = "openmi_flash_sale_20261229_seen_v1";
  const DISCOUNTS_CACHE_KEY = "openmi_flash_discounts_cache_v1";
  const DISCOUNTS_ENDPOINT = "https://umjlmqeghfrfpduhkits.supabase.co/functions/v1/discounts";

  if (!Number.isFinite(SALE_END_MS) || Date.now() >= SALE_END_MS) {
    return;
  }

  // Fallback snapshot matching active Supabase discounts so the UI renders with zero flicker
  let deals = [
    { id: "pass-15", name: "15-Day Pass", percent: 50, baseMyr: 14.99, finalMyr: 7.5, note: "1st purchase" },
    { id: "pass-30", name: "Pro Pass", percent: 30, baseMyr: 29, finalMyr: 20.3, note: "30 days · 50M" },
    { id: "ultra-30", name: "Ultra Pass", percent: 10, baseMyr: 89, finalMyr: 80.1, note: "30 days · 200M" },
  ];

  function pad2(n) {
    return String(Math.max(0, Math.floor(n))).padStart(2, "0");
  }

  let currencyMod = null;

  function formatDealPrice(amountMyr) {
    const num = Number(amountMyr);
    if (!Number.isFinite(num)) return "";
    if (currencyMod) {
      try {
        const curr = currencyMod.getCurrencyState().currency;
        return currencyMod.formatFromMyr(num, curr).text;
      } catch (_) {}
    }
    return `MYR ${num.toFixed(2)}`;
  }

  function formatPct(v) {
    const num = Number(v);
    if (!Number.isFinite(num)) return "0";
    return num.toFixed(2).replace(/\.?0+$/, "");
  }

  function getMaxPercent() {
    return deals.reduce((max, d) => Math.max(max, Number(d.percent) || 0), 0);
  }

  function getRemainingParts(nowMs) {
    const diff = Math.max(0, SALE_END_MS - nowMs);
    const totalSeconds = Math.floor(diff / 1000);
    const days = Math.floor(totalSeconds / 86400);
    const hours = Math.floor((totalSeconds % 86400) / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    return { diff, days, hours, minutes, seconds };
  }

  function formatLocalDeadline() {
    try {
      return new Date(SALE_END_MS).toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });
    } catch (_) {
      return "Dec 29, 2026 · 04:00 UTC";
    }
  }

  function isPayPage() {
    const p = (window.location.pathname || "/").toLowerCase().replace(/\.html$/, "").replace(/\/+$/, "") || "/";
    return p === "/pay" || p === "/pricing";
  }

  function hasSeenModal() {
    try {
      return localStorage.getItem(MODAL_SEEN_KEY) === "1";
    } catch (_) {
      return false;
    }
  }

  function markModalSeen() {
    try {
      localStorage.setItem(MODAL_SEEN_KEY, "1");
    } catch (_) {}
  }

  function renderDealsHtml() {
    return deals
      .filter((d) => d.percent > 0)
      .map(
        (d) =>
          `<div class="om-flash-deal-card">` +
            `<span class="om-flash-deal-badge">-${formatPct(d.percent)}% OFF</span>` +
            `<div class="om-flash-deal-info">` +
              `<div class="om-flash-deal-name">${d.name}</div>` +
              `<div class="om-flash-deal-price"><s>${formatDealPrice(d.baseMyr)}</s>${formatDealPrice(d.finalMyr)}</div>` +
              `<div class="om-flash-deal-note">${d.note}</div>` +
            `</div>` +
          `</div>`
      )
      .join("");
  }

  function refreshDealCards() {
    const dealsEl = document.getElementById("om-flash-deals");
    if (dealsEl) dealsEl.innerHTML = renderDealsHtml();
  }

  function mount() {
    if (!document.body || Date.now() >= SALE_END_MS) return;

    const onPay = isPayPage();
    const ctaHref = onPay ? "#plans-grid" : "/pay";
    const maxPct = getMaxPercent();

    // 1. Sticky Top Bar (non-dismissible)
    const bar = document.createElement("aside");
    bar.id = "om-flash-bar";
    bar.className = "om-flash-bar";
    bar.setAttribute("role", "region");
    bar.setAttribute("aria-label", "Flash sale countdown announcement");
    bar.innerHTML =
      `<div class="om-flash-bar-inner">` +
        `<div class="om-flash-bar-lead">` +
          `<span class="om-flash-live-pill"><span class="om-flash-pulse-dot" aria-hidden="true"></span>FLASH SALE LIVE</span>` +
          `<span class="om-flash-bar-msg">Free models &amp; free tier are shutting down &mdash; <strong id="om-flash-bar-pct">up to ${formatPct(maxPct)}% OFF</strong> active now</span>` +
        `</div>` +
        `<div class="om-flash-bar-timer" aria-live="off">` +
          `<span class="om-flash-bar-timer-label">Ends in</span>` +
          `<span id="om-bar-days-wrap" hidden><span id="om-bar-d">00</span>d<span class="om-t-sep">:</span></span>` +
          `<span id="om-bar-h">00</span>h<span class="om-t-sep">:</span>` +
          `<span id="om-bar-m">00</span>m<span class="om-t-sep">:</span>` +
          `<span id="om-bar-s">00</span>s` +
        `</div>` +
        `<div class="om-flash-bar-actions">` +
          `<a class="om-flash-bar-cta" id="om-flash-bar-cta" href="${ctaHref}">${onPay ? "View Sale Prices" : "Claim Flash Sale"} &rarr;</a>` +
          `<button type="button" class="om-flash-bar-details" id="om-flash-open-modal">Details</button>` +
        `</div>` +
      `</div>`;

    document.body.insertBefore(bar, document.body.firstChild);
    document.documentElement.classList.add("has-flash-sale-bar");

    // Keep --om-flash-bar-h synced with exact rendered bar height so sticky navbars never overlap
    const syncBarHeight = () => {
      const h = bar.getBoundingClientRect().height;
      document.documentElement.style.setProperty("--om-flash-bar-h", `${Math.ceil(h)}px`);
    };
    syncBarHeight();
    if (typeof ResizeObserver === "function") {
      const ro = new ResizeObserver(syncBarHeight);
      ro.observe(bar);
    } else {
      window.addEventListener("resize", syncBarHeight);
    }

    // 2. First-Visit Takeover Modal
    const backdrop = document.createElement("div");
    backdrop.id = "om-flash-modal-backdrop";
    backdrop.className = "om-flash-modal-backdrop";
    backdrop.setAttribute("role", "dialog");
    backdrop.setAttribute("aria-modal", "true");
    backdrop.setAttribute("aria-labelledby", "om-flash-modal-title");
    backdrop.setAttribute("aria-hidden", "true");
    backdrop.innerHTML =
      `<div class="om-flash-modal">` +
        `<div class="om-flash-modal-stripe" aria-hidden="true"></div>` +
        `<button type="button" class="om-flash-modal-close" id="om-flash-modal-close" aria-label="Close announcement">&times;</button>` +
        `<div class="om-flash-modal-body">` +
          `<div class="om-flash-modal-eyebrow">` +
            `<span class="om-flash-pulse-dot" aria-hidden="true"></span>` +
            `<span>Urgent Notice &middot; Flash Sale Active Now</span>` +
          `</div>` +
          `<h2 class="om-flash-modal-title" id="om-flash-modal-title">Free Models &amp; Free Perks Are <em>Shutting Down</em></h2>` +
          `<p class="om-flash-modal-desc">` +
            `We're shutting down Openmi's free models and free tier perks. ` +
            `To thank early users, our <strong>Flash Sale is already active right now</strong> &mdash; grab a discounted pass before the countdown hits zero.` +
          `</p>` +
          `<div class="om-flash-clock-wrap">` +
            `<div class="om-flash-clock-kicker">Flash Sale Ends In</div>` +
            `<div class="om-flash-clock-grid" aria-live="off">` +
              `<div class="om-flash-clock-unit" id="om-mod-days-unit" hidden>` +
                `<span class="om-flash-clock-num" id="om-mod-d">00</span>` +
                `<span class="om-flash-clock-label">Days</span>` +
              `</div>` +
              `<span class="om-flash-clock-colon" id="om-mod-days-colon" hidden>:</span>` +
              `<div class="om-flash-clock-unit">` +
                `<span class="om-flash-clock-num" id="om-mod-h">00</span>` +
                `<span class="om-flash-clock-label">Hours</span>` +
              `</div>` +
              `<span class="om-flash-clock-colon">:</span>` +
              `<div class="om-flash-clock-unit">` +
                `<span class="om-flash-clock-num" id="om-mod-m">00</span>` +
                `<span class="om-flash-clock-label">Mins</span>` +
              `</div>` +
              `<span class="om-flash-clock-colon">:</span>` +
              `<div class="om-flash-clock-unit">` +
                `<span class="om-flash-clock-num" id="om-mod-s">00</span>` +
                `<span class="om-flash-clock-label">Secs</span>` +
              `</div>` +
            `</div>` +
            `<div class="om-flash-clock-deadline">Expires <strong>${formatLocalDeadline()}</strong> (your local time)</div>` +
          `</div>` +
          `<div class="om-flash-deals" id="om-flash-deals">${renderDealsHtml()}</div>` +
          `<div class="om-flash-modal-actions">` +
            `<a class="om-flash-modal-cta" id="om-flash-modal-cta" href="${ctaHref}">${onPay ? "See Active Flash Sale Plans" : "Claim Flash Sale Now"} &rarr;</a>` +
            `<button type="button" class="om-flash-modal-dismiss" id="om-flash-modal-dismiss">I understand, continue to site</button>` +
          `</div>` +
        `</div>` +
      `</div>`;

    document.body.appendChild(backdrop);

    let lastFocused = null;
    function openModal() {
      if (Date.now() >= SALE_END_MS) return;
      lastFocused = document.activeElement;
      backdrop.classList.add("is-open");
      backdrop.setAttribute("aria-hidden", "false");
      document.documentElement.style.overflow = "hidden";
      const cta = document.getElementById("om-flash-modal-cta");
      if (cta) cta.focus({ preventScroll: true });
    }

    function closeModal() {
      backdrop.classList.remove("is-open");
      backdrop.setAttribute("aria-hidden", "true");
      document.documentElement.style.overflow = "";
      markModalSeen();
      if (lastFocused && typeof lastFocused.focus === "function") {
        lastFocused.focus({ preventScroll: true });
      }
    }

    document.getElementById("om-flash-open-modal")?.addEventListener("click", openModal);
    document.getElementById("om-flash-modal-close")?.addEventListener("click", closeModal);
    document.getElementById("om-flash-modal-dismiss")?.addEventListener("click", closeModal);
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closeModal();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && backdrop.classList.contains("is-open")) {
        closeModal();
      }
    });

    const modalCta = document.getElementById("om-flash-modal-cta");
    if (modalCta) {
      modalCta.addEventListener("click", () => {
        markModalSeen();
        if (onPay) {
          closeModal();
          const plansEl = document.getElementById("plans-grid");
          if (plansEl) plansEl.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      });
    }

    const barCta = document.getElementById("om-flash-bar-cta");
    if (barCta && onPay) {
      barCta.addEventListener("click", (e) => {
        const plansEl = document.getElementById("plans-grid");
        if (plansEl) {
          e.preventDefault();
          plansEl.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      });
    }

    // Countdown updater
    const barDaysWrap = document.getElementById("om-bar-days-wrap");
    const barD = document.getElementById("om-bar-d");
    const barH = document.getElementById("om-bar-h");
    const barM = document.getElementById("om-bar-m");
    const barS = document.getElementById("om-bar-s");

    const modDaysUnit = document.getElementById("om-mod-days-unit");
    const modDaysColon = document.getElementById("om-mod-days-colon");
    const modD = document.getElementById("om-mod-d");
    const modH = document.getElementById("om-mod-h");
    const modM = document.getElementById("om-mod-m");
    const modS = document.getElementById("om-mod-s");

    let timerId = null;
    function tick() {
      const parts = getRemainingParts(Date.now());
      if (parts.diff <= 0) {
        if (timerId) clearInterval(timerId);
        closeModal();
        bar.remove();
        backdrop.remove();
        document.documentElement.classList.remove("has-flash-sale-bar");
        document.documentElement.style.setProperty("--om-flash-bar-h", "0px");
        return;
      }

      const showDays = parts.days > 0;
      if (barDaysWrap) barDaysWrap.hidden = !showDays;
      if (modDaysUnit) modDaysUnit.hidden = !showDays;
      if (modDaysColon) modDaysColon.hidden = !showDays;

      const dStr = pad2(parts.days);
      const hStr = pad2(parts.hours);
      const mStr = pad2(parts.minutes);
      const sStr = pad2(parts.seconds);

      if (barD) barD.textContent = dStr;
      if (barH) barH.textContent = hStr;
      if (barM) barM.textContent = mStr;
      if (barS) barS.textContent = sStr;

      if (modD) modD.textContent = dStr;
      if (modH) modH.textContent = hStr;
      if (modM) modM.textContent = mStr;
      if (modS) modS.textContent = sStr;
    }

    tick();
    timerId = setInterval(tick, 1000);

    // Show takeover modal automatically on first visit
    if (!hasSeenModal()) {
      setTimeout(openModal, 220);
    }

    // Sync visitor country/currency conversion via shared currency.js
    syncLocalCurrency();

    // Refresh live discount percentages from Supabase (cached 2 min in sessionStorage)
    syncLiveDiscounts();
  }

  function syncLocalCurrency() {
    import("/currency.js")
      .then((mod) => {
        if (!mod || typeof mod.initCurrency !== "function") return;
        currencyMod = mod;
        mod.initCurrency();
        refreshDealCards();
        if (typeof mod.subscribeCurrency === "function") {
          mod.subscribeCurrency(() => refreshDealCards());
        }
      })
      .catch(() => {});
  }

  function applyLivePlans(plans) {
    if (!plans || typeof plans !== "object") return;
    const planMeta = [
      { id: "pass-15", name: "15-Day Pass", fallbackNote: "15 days · 25M" },
      { id: "pass-30", name: "Pro Pass", fallbackNote: "30 days · 50M" },
      { id: "ultra-30", name: "Ultra Pass", fallbackNote: "30 days · 200M" },
    ];
    const updated = planMeta
      .map((meta) => {
        const p = plans[meta.id];
        if (!p || !Number(p.percent)) return null;
        return {
          id: meta.id,
          name: meta.name,
          percent: Number(p.percent),
          baseMyr: Number(p.base_myr),
          finalMyr: Number(p.final_myr),
          note: p.first_purchase_only ? "1st purchase" : meta.fallbackNote,
        };
      })
      .filter(Boolean);

    if (!updated.length) return;
    deals = updated;
    refreshDealCards();

    const pctEl = document.getElementById("om-flash-bar-pct");
    if (pctEl) pctEl.textContent = `up to ${formatPct(getMaxPercent())}% OFF`;
  }

  function syncLiveDiscounts() {
    if (typeof fetch !== "function") return;
    try {
      const cached = JSON.parse(sessionStorage.getItem(DISCOUNTS_CACHE_KEY) || "null");
      if (cached && cached.plans && Date.now() - cached.ts < 2 * 60 * 1000) {
        applyLivePlans(cached.plans);
        return;
      }
    } catch (_) {}

    fetch(DISCOUNTS_ENDPOINT, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && data.plans) {
          try {
            sessionStorage.setItem(
              DISCOUNTS_CACHE_KEY,
              JSON.stringify({ plans: data.plans, ts: Date.now() })
            );
          } catch (_) {}
          applyLivePlans(data.plans);
        }
      })
      .catch(() => {});
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mount, { once: true });
  } else {
    mount();
  }
})();
