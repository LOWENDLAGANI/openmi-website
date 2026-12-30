(() => {
  const REF_STORAGE_KEY = "openmi_pending_ref_code";

  // Preserve legacy `/?code=XXXX-XXXX` device-login links by forwarding to `/verify`,
  // without hijacking Supabase OAuth PKCE `?code=<uuid>` callbacks.
  const params = new URLSearchParams(window.location.search);
  const urlCode = (params.get("code") || "").trim();
  if (/^[A-Z0-9]{4}-?[A-Z0-9]{4}$/i.test(urlCode)) {
    window.location.replace(`/verify${window.location.search}`);
    return;
  }
  const ref = (params.get("ref") || "").trim().toUpperCase();
  if (ref) {
    try {
      localStorage.setItem(REF_STORAGE_KEY, ref);
    } catch (_) {}
  }

  // Mobile menu toggle
  const menuToggle = document.getElementById("menu-toggle");
  const mobileDrawer = document.getElementById("mobile-drawer");
  if (menuToggle && mobileDrawer) {
    menuToggle.addEventListener("click", () => {
      const open = mobileDrawer.classList.toggle("is-open");
      menuToggle.setAttribute("aria-expanded", String(open));
    });
  }

  // One-click copy for command boxes
  async function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
  }

  document.querySelectorAll("[data-copy]").forEach((btn) => {
    const labelEl = btn.querySelector("[data-copy-label]");
    const defaultLabel = labelEl ? labelEl.textContent : "Copy";
    let timer = null;

    btn.addEventListener("click", async () => {
      const value = btn.getAttribute("data-copy") || "";
      if (!value) return;
      try {
        await copyText(value);
        btn.classList.add("is-copied");
        if (labelEl) labelEl.textContent = "Copied";
        clearTimeout(timer);
        timer = setTimeout(() => {
          btn.classList.remove("is-copied");
          if (labelEl) labelEl.textContent = defaultLabel;
        }, 1800);
      } catch (_) {}
    });
  });

  // Landing page: interactive TUI preview tabs
  const previewTabs = document.querySelectorAll("[data-preview-tab]");
  const previewPanels = document.querySelectorAll("[data-preview-panel]");
  if (previewTabs.length && previewPanels.length) {
    previewTabs.forEach((tab) => {
      tab.addEventListener("click", () => {
        const target = tab.getAttribute("data-preview-tab");
        previewTabs.forEach((t) => {
          const active = t === tab;
          t.classList.toggle("is-active", active);
          t.setAttribute("aria-selected", String(active));
        });
        previewPanels.forEach((panel) => {
          panel.classList.toggle(
            "is-active",
            panel.getAttribute("data-preview-panel") === target
          );
        });
      });
    });
  }


  // Download page: install method tabs
  const methodTabs = document.querySelectorAll("[data-method-tab]");
  const methodPanels = document.querySelectorAll("[data-method-panel]");
  if (methodTabs.length && methodPanels.length) {
    methodTabs.forEach((tab) => {
      tab.addEventListener("click", () => {
        const target = tab.getAttribute("data-method-tab");
        methodTabs.forEach((t) => {
          const active = t === tab;
          t.classList.toggle("is-active", active);
          t.setAttribute("aria-selected", String(active));
        });
        methodPanels.forEach((panel) => {
          panel.classList.toggle(
            "is-active",
            panel.getAttribute("data-method-panel") === target
          );
        });
      });
    });
  }
})();
