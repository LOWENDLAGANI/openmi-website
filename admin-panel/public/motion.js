(function () {
  if (window.OpenmiMotion) return;

  const REDUCED =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* ============================================================
     1. ROLLING NUMBER ENGINE
     ============================================================ */
  function buildReelHtml(digit) {
    const digits = "0123456789"
      .split("")
      .map((d) => `<span class="om-roll-digit">${d}</span>`)
      .join("");
    return `<span class="om-roll-slot" aria-hidden="true"><span class="om-roll-reel" data-digit="${digit}">${digits}</span></span>`;
  }

  function rollNumber(el, nextText) {
    if (!el) return;
    const text = String(nextText ?? el.textContent ?? "").trim();
    if (!text) return;

    // Skip if unchanged
    if (el.dataset.omRollValue === text && el.querySelector(".om-roll-wrap")) {
      return;
    }

    // Only roll if the text actually contains at least one digit
    if (!/\d/.test(text)) {
      el.dataset.omRollValue = text;
      return;
    }

    // Do not clobber elements that contain nested HTML markup (e.g. .model-price with <span>)
    const existingWrap = el.querySelector(":scope > .om-roll-wrap");
    if (!existingWrap && el.children.length > 0) {
      return;
    }

    el.dataset.omRollValue = text;
    el.setAttribute("aria-label", text);

    if (REDUCED) {
      el.textContent = text;
      return;
    }

    const chars = Array.from(text);

    // Build signature of digit/non-digit positions to reuse reels smoothly when structure matches
    const signature = chars.map((c) => (c >= "0" && c <= "9" ? "#" : c)).join("");

    el.dataset.omRolling = "1";
    try {
      if (existingWrap && existingWrap.dataset.sig === signature) {
        const reels = existingWrap.querySelectorAll(".om-roll-reel");
        let rIdx = 0;
        for (const ch of chars) {
          if (ch >= "0" && ch <= "9") {
            const reel = reels[rIdx++];
            if (reel) {
              reel.style.transform = `translateY(${-Number(ch) * 1.15}em)`;
              reel.dataset.digit = ch;
            }
          }
        }
      } else {
        const html = chars
          .map((ch) =>
            ch >= "0" && ch <= "9"
              ? buildReelHtml(ch)
              : `<span class="om-roll-static" aria-hidden="true">${ch
                  .replace(/&/g, "&amp;")
                  .replace(/</g, "&lt;")
                  .replace(/>/g, "&gt;")}</span>`
          )
          .join("");
        el.innerHTML = `<span class="om-roll-wrap" data-sig="${signature.replace(/"/g, "&quot;")}">${html}</span>`;
        const reels = el.querySelectorAll(".om-roll-reel");
        // Paint initial 0 frame first, then transition smoothly to each target digit
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            reels.forEach((reel) => {
              const d = Number(reel.dataset.digit || "0");
              reel.style.transform = `translateY(${-d * 1.15}em)`;
            });
          });
        });
      }
    } finally {
      queueMicrotask(() => {
        delete el.dataset.omRolling;
      });
    }
  }

  const ROLL_SELECTORS = [
    "#stat-total",
    "#stat-free",
    "#stat-paid",
    "#stat-vision",
    "#stat-daily",
    "#stat-wallet",
    "#metric-daily-tokens",
    "#metric-max-steps",
    "#convert-wallet-badge",
    "#free-api-tab-count",
    ".plan-price",
    ".model-price",
    "[data-openmi-starter-tokens]",
    "#metric-pending",
    "#metric-users",
    "#metric-rev-30d",
    "#metric-cogs-30d",
    "#metric-margin-30d",
    "#metric-units-30d",
  ];

  const observedRollEls = new WeakSet();

  function attachRollObserver(el) {
    if (!el || observedRollEls.has(el)) return;
    if (el.children.length > 0 && !el.querySelector(":scope > .om-roll-wrap")) return;
    observedRollEls.add(el);

    const initial = (el.textContent || "").trim();
    if (/\d/.test(initial)) {
      rollNumber(el, initial);
    }

    const mo = new MutationObserver(() => {
      if (el.dataset.omRolling === "1") return;
      // Ignore mutations inside our own roll wrapper
      if (el.querySelector(":scope > .om-roll-wrap")) return;
      const latest = (el.textContent || "").trim();
      if (latest && /\d/.test(latest)) {
        rollNumber(el, latest);
      }
    });
    mo.observe(el, { childList: true, characterData: true, subtree: true });
  }

  function scanRollingNumbers(root) {
    const scope = root || document;
    ROLL_SELECTORS.forEach((sel) => {
      scope.querySelectorAll(sel).forEach(attachRollObserver);
    });
  }

  /* ============================================================
     2. SHARED ELEMENT — SLIDING TAB PILLS
     ============================================================ */
  const TAB_CONTAINERS = [
    { container: ".hero-demo-tabs", item: "[data-preview-tab]", active: ".is-active, .active, [aria-selected='true']" },
    { container: ".dl-tabs", item: "[data-dl-tab]", active: ".is-active, .active, [aria-selected='true']" },
    { container: ".models-filters", item: "[data-tier]", active: ".is-active, .active" },
    { container: ".view-toggle", item: "[data-view]", active: ".is-active, .active" },
    { container: ".auth-tabs", item: "button", active: ".active, .is-active" },
    { container: ".byok-tabs", item: "button", active: ".active, .is-active" },
    { container: ".om-desktop-nav", item: ".om-nav-link", active: ".is-active, .active" },
  ];

  const attachedTabHosts = new WeakSet();

  function attachSlidingTabs(container, itemSel, activeSel) {
    if (!container || attachedTabHosts.has(container)) return;
    attachedTabHosts.add(container);
    container.classList.add("om-tab-host");

    const pill = document.createElement("span");
    pill.className = "om-shared-pill";
    pill.setAttribute("aria-hidden", "true");
    pill.style.opacity = "0";
    container.insertBefore(pill, container.firstChild);

    function sync(targetEl) {
      const activeEl = targetEl || container.querySelector(activeSel);
      if (!activeEl) {
        pill.style.opacity = "0";
        return;
      }
      const cRect = container.getBoundingClientRect();
      const aRect = activeEl.getBoundingClientRect();
      if (!aRect.width || !aRect.height) return;
      pill.style.opacity = "1";
      pill.style.width = `${aRect.width}px`;
      pill.style.height = `${aRect.height}px`;
      pill.style.transform = `translate3d(${aRect.left - cRect.left}px, ${aRect.top - cRect.top}px, 0)`;
    }

    container.addEventListener("click", (e) => {
      const btn = e.target.closest(itemSel);
      if (btn) requestAnimationFrame(() => sync(btn));
    });

    const mo = new MutationObserver(() => requestAnimationFrame(() => sync()));
    mo.observe(container, { attributes: true, subtree: true, attributeFilter: ["class", "aria-selected"] });

    window.addEventListener("resize", () => sync(), { passive: true });
    requestAnimationFrame(() => sync());
  }

  function scanSlidingTabs(root) {
    const scope = root || document;
    TAB_CONTAINERS.forEach(({ container, item, active }) => {
      scope.querySelectorAll(container).forEach((el) => attachSlidingTabs(el, item, active));
    });
  }

  /* ============================================================
     3. STAGGER — SCROLL & DYNAMIC LIST REVEALS
     ============================================================ */
  const STAGGER_GROUPS = [
    ".shot-grid > .shot-item",
    ".surface-grid > .surface-card",
    ".model-strip > .model-box",
    ".dl-grid > .dl-card",
    ".metrics-grid > .metric-card",
    "#plans-grid > .plan-card",
    ".models-stats > .stat-tile",
    "#models-cards > .model-card",
    ".models-cta-grid > .models-cta-card",
    ".summary-strip > .metric",
    "[data-stagger] > *",
  ];

  let staggerIO = null;
  if (!REDUCED && typeof IntersectionObserver === "function") {
    staggerIO = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("om-in");
            staggerIO.unobserve(entry.target);
          }
        });
      },
      { rootMargin: "0px 0px -30px 0px", threshold: 0.05 }
    );
  }

  function scanStaggers(root) {
    if (REDUCED) return;
    const scope = root || document;
    STAGGER_GROUPS.forEach((sel) => {
      const nodes = scope.querySelectorAll(sel);
      nodes.forEach((node, idx) => {
        if (node.dataset.omStaggered === "1") return;
        node.dataset.omStaggered = "1";
        node.classList.add("om-stagger-item");
        node.style.setProperty("--om-stagger-delay", `${Math.min(idx, 10) * 45}ms`);
        if (staggerIO) {
          staggerIO.observe(node);
        } else {
          node.classList.add("om-in");
        }
      });
    });
  }

  /* ============================================================
     4. MORPH — COPY BUTTONS & INTERACTIVE PILLS
     ============================================================ */
  function initMorphListeners() {
    document.addEventListener("click", (e) => {
      const copyBtn = e.target.closest("[data-copy], [data-copy-model], #btn-copy-quick-code, #pay-intent-copy");
      if (!copyBtn) return;
      copyBtn.classList.add("om-morphed");
      clearTimeout(copyBtn._omMorphTimer);
      copyBtn._omMorphTimer = setTimeout(() => {
        copyBtn.classList.remove("om-morphed");
      }, 1500);
    });
  }

  /* ============================================================
     5. BOOTSTRAP & DYNAMIC DOM OBSERVER
     ============================================================ */
  function scanAll(root) {
    scanSlidingTabs(root);
    scanStaggers(root);
    scanRollingNumbers(root);
  }

  function boot() {
    initMorphListeners();
    scanAll(document);

    // Watch for dynamically rendered grids/cards (e.g. #plans-grid, #models-cards, #openmi-nav)
    const bodyObserver = new MutationObserver((mutations) => {
      let needsScan = false;
      for (const m of mutations) {
        if (m.addedNodes && m.addedNodes.length > 0) {
          for (const n of m.addedNodes) {
            if (n.nodeType === 1 && !n.classList?.contains("om-roll-wrap") && !n.classList?.contains("om-shared-pill")) {
              needsScan = true;
              break;
            }
          }
        }
        if (needsScan) break;
      }
      if (needsScan) {
        requestAnimationFrame(() => scanAll(document));
      }
    });
    if (document.body) {
      bodyObserver.observe(document.body, { childList: true, subtree: true });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }

  window.OpenmiMotion = {
    rollNumber,
    attachSlidingTabs,
    scanAll,
  };
})();
