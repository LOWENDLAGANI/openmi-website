/**
 * Openmi Adsterra Loader (Free & Non-Paying Users Only)
 * =====================================================
 * Automatically gates all Adsterra slots so paying users
 * (is_paid || is_ultra || has_paid) never see or load ads.
 *
 * Usage on any HTML page:
 *   <link rel="stylesheet" href="/ads.css" />
 *   <div data-ad-slot="banner_responsive"></div>
 *   <div data-ad-slot="banner_300x250" class="openmi-ad-slot--sidebar"></div>
 *   <div data-ad-slot="native_banner" class="openmi-ad-slot--native"></div>
 *   <script src="/ads-config.js"></script>
 *   <script src="/ads.js" defer></script>
 *
 * Deferred slots (e.g. /verify post-login success view):
 *   Add data-ad-deferred="true" on the slot element, then call
 *   window.OpenmiAds.mount(slotEl) when that view becomes visible.
 */
(function () {
  "use strict";

  const SUPABASE_URL = "https://umjlmqeghfrfpduhkits.supabase.co";
  const CREDITS_ENDPOINT = `${SUPABASE_URL}/functions/v1/credits`;
  const SUPABASE_AUTH_STORAGE_KEY = "sb-umjlmqeghfrfpduhkits-auth-token";
  const AD_FREE_CACHE_KEY = "openmi_ad_free_v1";
  const AD_FREE_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
  const SOCIAL_BAR_TS_KEY = "openmi_social_bar_ts_v1";

  const previewMode = new URLSearchParams(window.location.search).get("ad_preview") === "1";

  let cachedDecision = null; // null = unknown, true = ad-free, false = show ads
  let decisionPromise = null;
  let socialBarInjected = false;

  function getConfig() {
    return window.OPENMI_ADS_CONFIG || { enabled: false };
  }

  function readAdFreeCache() {
    try {
      const raw = localStorage.getItem(AD_FREE_CACHE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed.adFree !== "boolean" || typeof parsed.ts !== "number") return null;
      if (Date.now() - parsed.ts > AD_FREE_TTL_MS) return null;
      return parsed.adFree;
    } catch {
      return null;
    }
  }

  function setAdFree(isAdFree) {
    const val = Boolean(isAdFree);
    cachedDecision = val;
    try {
      localStorage.setItem(AD_FREE_CACHE_KEY, JSON.stringify({ adFree: val, ts: Date.now() }));
    } catch {
      // Ignore storage quota errors
    }
    if (val) {
      hideAllSlots();
    }
  }

  function clearAdFree() {
    cachedDecision = null;
    try {
      localStorage.removeItem(AD_FREE_CACHE_KEY);
    } catch {
      // Ignore
    }
  }

  function readStoredAccessToken() {
    try {
      const raw = localStorage.getItem(SUPABASE_AUTH_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      const token =
        parsed?.access_token ||
        parsed?.currentSession?.access_token ||
        (Array.isArray(parsed) ? parsed[0]?.access_token : null);
      return typeof token === "string" && token.length > 20 ? token : null;
    } catch {
      return null;
    }
  }

  async function resolveIsAdFree() {
    if (previewMode) return false;
    if (cachedDecision !== null) return cachedDecision;

    const cached = readAdFreeCache();
    if (cached === true) {
      cachedDecision = true;
      return true;
    }

    const token = readStoredAccessToken();
    if (!token) {
      // Logged-out visitor -> eligible for ads
      cachedDecision = false;
      return false;
    }

    if (cached === false) {
      cachedDecision = false;
      return false;
    }

    if (!decisionPromise) {
      decisionPromise = fetch(CREDITS_ENDPOINT, {
        headers: { Authorization: `Bearer ${token}` },
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (!data || typeof data !== "object") {
            cachedDecision = false;
            return false;
          }
          const adFree = Boolean(data.is_paid || data.is_ultra || data.has_paid);
          setAdFree(adFree);
          return adFree;
        })
        .catch(() => {
          cachedDecision = false;
          return false;
        });
    }

    return decisionPromise;
  }

  function hideAllSlots() {
    document.querySelectorAll("[data-ad-slot]").forEach((el) => {
      el.classList.add("is-hidden");
      el.setAttribute("hidden", "");
      el.innerHTML = "";
    });
  }

  function resolveEffectiveSlotType(slotType) {
    if (slotType === "banner_responsive") {
      return window.innerWidth >= 768 ? "banner_728x90" : "banner_320x50";
    }
    return slotType;
  }

  function buildChrome(slotEl, labelText) {
    slotEl.classList.add("openmi-ad-slot");
    slotEl.classList.remove("is-hidden");
    slotEl.removeAttribute("hidden");
    slotEl.innerHTML = "";

    const frame = document.createElement("div");
    frame.className = "openmi-ad-frame";

    const meta = document.createElement("div");
    meta.className = "openmi-ad-meta";

    const badge = document.createElement("span");
    badge.className = "openmi-ad-badge";
    badge.textContent = labelText || "Advertisement";

    const removeLink = document.createElement("a");
    removeLink.className = "openmi-ad-remove";
    removeLink.href = "/pay";
    removeLink.textContent = "Remove ads";

    meta.appendChild(badge);
    meta.appendChild(removeLink);

    const body = document.createElement("div");
    body.className = "openmi-ad-body";

    frame.appendChild(meta);
    frame.appendChild(body);
    slotEl.appendChild(frame);

    return body;
  }

  function renderPreview(slotEl, effectiveType, width, height) {
    const body = buildChrome(slotEl, "Ad Preview");
    const box = document.createElement("div");
    box.className = "openmi-ad-preview";
    if (width && height) {
      box.style.maxWidth = `${width}px`;
      box.style.minHeight = `${height}px`;
    }
    const title = document.createElement("strong");
    title.textContent = `Adsterra: ${effectiveType}`;
    const sub = document.createElement("span");
    sub.textContent = width && height ? `${width}×${height} px · Free users only` : "Responsive Native Banner · Free users only";
    box.appendChild(title);
    box.appendChild(sub);
    body.appendChild(box);
  }

  function renderBannerIframe(slotEl, cfg) {
    const body = buildChrome(slotEl, slotEl.dataset.adLabel || "Advertisement");
    const iframe = document.createElement("iframe");
    iframe.className = "openmi-ad-iframe";
    iframe.width = String(cfg.width);
    iframe.height = String(cfg.height);
    iframe.scrolling = "no";
    iframe.setAttribute("title", "Sponsored Advertisement");
    // No sandbox attribute: Adsterra banner scripts refuse to render inside sandboxed frames.

    const safeKey = JSON.stringify(String(cfg.key));
    const safeSrc = JSON.stringify(String(cfg.scriptSrc));
    iframe.srcdoc = `<!doctype html>
<html>
<head><meta charset="utf-8"><style>html,body{margin:0;padding:0;overflow:hidden;background:transparent;display:flex;justify-content:center;align-items:center;}</style></head>
<body>
<script>
window.atOptions = {
  key: ${safeKey},
  format: 'iframe',
  height: ${Number(cfg.height)},
  width: ${Number(cfg.width)},
  params: {}
};
</script>
<script data-cfasync="false" src=${safeSrc}></script>
</body>
</html>`;

    body.appendChild(iframe);
  }

  function renderNativeBanner(slotEl, cfg) {
    const body = buildChrome(slotEl, slotEl.dataset.adLabel || "Sponsored");
    const container = document.createElement("div");
    container.id = String(cfg.containerId);
    container.style.width = "100%";
    body.appendChild(container);

    const script = document.createElement("script");
    script.async = true;
    script.setAttribute("data-cfasync", "false");
    script.src = String(cfg.scriptSrc);
    body.appendChild(script);
  }

  async function mountSlot(slotEl) {
    if (!slotEl || slotEl.dataset.adMounted === "1") return false;
    const cfg = getConfig();
    if (!cfg.enabled && !previewMode) {
      slotEl.classList.add("is-hidden");
      slotEl.setAttribute("hidden", "");
      return false;
    }

    const isAdFree = await resolveIsAdFree();
    if (isAdFree) {
      slotEl.classList.add("is-hidden");
      slotEl.setAttribute("hidden", "");
      return false;
    }

    const rawType = String(slotEl.dataset.adSlot || "").trim();
    const effectiveType = resolveEffectiveSlotType(rawType);
    const slotCfg = cfg[effectiveType];

    if (effectiveType === "native_banner") {
      if (slotCfg && slotCfg.scriptSrc && slotCfg.containerId) {
        slotEl.dataset.adMounted = "1";
        renderNativeBanner(slotEl, slotCfg);
        return true;
      }
      if (previewMode) {
        slotEl.dataset.adMounted = "1";
        renderPreview(slotEl, "native_banner", 0, 120);
        return true;
      }
      slotEl.classList.add("is-hidden");
      slotEl.setAttribute("hidden", "");
      return false;
    }

    if (slotCfg && slotCfg.key && slotCfg.scriptSrc && slotCfg.width && slotCfg.height) {
      slotEl.dataset.adMounted = "1";
      renderBannerIframe(slotEl, slotCfg);
      return true;
    }

    if (previewMode && slotCfg) {
      slotEl.dataset.adMounted = "1";
      renderPreview(slotEl, effectiveType, slotCfg.width, slotCfg.height);
      return true;
    }

    slotEl.classList.add("is-hidden");
    slotEl.setAttribute("hidden", "");
    return false;
  }

  async function maybeLoadSocialBar() {
    if (socialBarInjected || previewMode) return;
    if (document.body?.dataset?.adSocialBar !== "true") return;

    const cfg = getConfig();
    const sb = cfg.social_bar;
    if (!cfg.enabled || !sb || !sb.scriptSrc) return;

    const isAdFree = await resolveIsAdFree();
    if (isAdFree) return;

    const cooldownMs = Math.max(5, Number(sb.cooldownMinutes) || 30) * 60 * 1000;
    try {
      const last = Number(localStorage.getItem(SOCIAL_BAR_TS_KEY) || "0");
      if (last && Date.now() - last < cooldownMs) return;
      localStorage.setItem(SOCIAL_BAR_TS_KEY, String(Date.now()));
    } catch {
      // Ignore storage errors
    }

    socialBarInjected = true;
    const script = document.createElement("script");
    script.async = true;
    script.src = String(sb.scriptSrc);
    document.body.appendChild(script);
  }

  function getSmartlinkUrl() {
    const cfg = getConfig();
    if (!cfg.enabled) return "";
    const url = String(cfg.smartlink?.url || "").trim();
    return /^https?:\/\//i.test(url) ? url : "";
  }

  async function init() {
    const slots = Array.from(document.querySelectorAll("[data-ad-slot]")).filter(
      (el) => el.dataset.adDeferred !== "true",
    );
    for (const el of slots) {
      await mountSlot(el);
    }
    await maybeLoadSocialBar();
  }

  // Resolves true once at least one mounted ad slot actually rendered creative content
  // (not just an empty frame, which is what an ad blocker leaves behind). Polls until timeout.
  function slotHasCreative(slotEl) {
    try {
      const container = slotEl.querySelector("[id^='container-']");
      if (container) return container.children.length > 0 && container.offsetHeight > 20;
      const frame = slotEl.querySelector("iframe.openmi-ad-iframe");
      if (!frame) return false;
      const doc = frame.contentDocument;
      if (!doc || !doc.body) return false;
      return Boolean(doc.body.querySelector("iframe, img, ins, a, canvas, object, embed"));
    } catch {
      // Cross-origin access means the network replaced the frame content: treat as rendered.
      return true;
    }
  }

  function waitForAdLoad(timeoutMs) {
    const limit = Date.now() + (Number(timeoutMs) || 20000);
    return new Promise((resolve) => {
      const tick = () => {
        const slots = Array.from(document.querySelectorAll("[data-ad-slot][data-ad-mounted='1']"));
        if (slots.some(slotHasCreative)) return resolve(true);
        if (Date.now() >= limit) return resolve(false);
        setTimeout(tick, 500);
      };
      tick();
    });
  }

  window.OpenmiAds = {
    waitForAdLoad,
    init,
    mount: mountSlot,
    setAdFree,
    clearAdFree,
    isAdFree: resolveIsAdFree,
    getSmartlinkUrl,
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();
