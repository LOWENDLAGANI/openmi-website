/* Openmi First-Time API Credit Top-Up Promo — Dismissible Sticky Top Bar
 * Ongoing promotion: First-time API credit top-up gets a free $1.00 USD bonus.
 */
(function () {
  if (window.__openmiPromoBannerMounted) return;
  window.__openmiPromoBannerMounted = true;

  const DISMISS_KEY = "openmi_first_topup_bonus_1usd_dismissed_v1";

  function isDismissed() {
    try {
      return localStorage.getItem(DISMISS_KEY) === "1";
    } catch (_) {
      return false;
    }
  }

  function markDismissed() {
    try {
      localStorage.setItem(DISMISS_KEY, "1");
    } catch (_) {}
  }

  function isDashboardPage() {
    const p = (window.location.pathname || "/").toLowerCase().replace(/\.html$/, "").replace(/\/+$/, "") || "/";
    return p === "/dashboard";
  }

  function syncBarHeight(bar) {
    if (!bar || !bar.isConnected) {
      document.documentElement.style.setProperty("--om-promo-bar-h", "0px");
      document.documentElement.classList.remove("has-promo-bar");
      return;
    }
    const h = Math.ceil(bar.getBoundingClientRect().height);
    document.documentElement.style.setProperty("--om-promo-bar-h", `${h}px`);
    document.documentElement.classList.add("has-promo-bar");
  }

  function mount() {
    if (!document.body || isDismissed()) return;
    if (document.getElementById("om-promo-bar")) return;

    const bar = document.createElement("aside");
    bar.id = "om-promo-bar";
    bar.className = "om-promo-bar";
    bar.setAttribute("role", "region");
    bar.setAttribute("aria-label", "First-time API credit top-up promotion");

    const ctaHref = isDashboardPage() ? "#api-proxy" : "/dashboard#api-proxy";
    const ctaLabel = isDashboardPage() ? "Go to Top Up \u2192" : "Claim Free $1 \u2192";

    bar.innerHTML =
      `<div class="om-promo-bar-inner">` +
        `<div class="om-promo-bar-lead">` +
          `<span class="om-promo-pill"><span class="om-promo-dot" aria-hidden="true"></span>First Top-Up Bonus</span>` +
          `<span class="om-promo-msg">First-time API credit top-up gets <strong>$1.00 USD free</strong> &mdash; pay any amount in any currency.</span>` +
        `</div>` +
        `<a class="om-promo-cta" id="om-promo-bar-cta" href="${ctaHref}">${ctaLabel}</a>` +
        `<button type="button" class="om-promo-close" id="om-promo-bar-close" aria-label="Dismiss promotion" title="Dismiss">&times;</button>` +
      `</div>`;

    document.body.insertBefore(bar, document.body.firstChild);
    syncBarHeight(bar);

    const onResize = () => syncBarHeight(bar);
    window.addEventListener("resize", onResize, { passive: true });
    if (typeof ResizeObserver === "function") {
      const ro = new ResizeObserver(() => syncBarHeight(bar));
      ro.observe(bar);
    }

    const cta = bar.querySelector("#om-promo-bar-cta");
    if (cta && isDashboardPage()) {
      cta.addEventListener("click", (e) => {
        const apiTabBtn = document.getElementById("tab-btn-api-proxy");
        const topupHeading = document.getElementById("proxy-topup-heading");
        if (apiTabBtn) {
          e.preventDefault();
          apiTabBtn.click();
          if (window.location.hash !== "#api-proxy") {
            try {
              history.replaceState(null, "", "#api-proxy");
            } catch (_) {}
          }
          if (topupHeading) {
            topupHeading.scrollIntoView({ behavior: "smooth", block: "start" });
          }
        }
      });
    }

    const closeBtn = bar.querySelector("#om-promo-bar-close");
    if (closeBtn) {
      closeBtn.addEventListener("click", () => {
        markDismissed();
        window.removeEventListener("resize", onResize);
        bar.remove();
        syncBarHeight(null);
      });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mount, { once: true });
  } else {
    mount();
  }
})();
