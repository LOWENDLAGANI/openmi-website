export const DEFAULT_TURNSTILE_SITE_KEY = "0x4AAAAAAGYHL3ohFluM7wM3";

export function resolveTurnstileSiteKey(serverSiteKey?: string | null): string {
  const fromServer = typeof serverSiteKey === "string" ? serverSiteKey.trim() : "";
  if (fromServer) return fromServer;

  const fromViteEnv = (
    (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_TURNSTILE_SITE_KEY ?? ""
  ).trim();
  if (fromViteEnv) return fromViteEnv;

  if (typeof window !== "undefined") {
    const fromGlobal = (
      (window as unknown as { OPENMI_TURNSTILE_SITE_KEY?: string }).OPENMI_TURNSTILE_SITE_KEY ?? ""
    ).trim();
    if (fromGlobal) return fromGlobal;
  }

  return DEFAULT_TURNSTILE_SITE_KEY;
}

export const TURNSTILE_SITE_KEY = resolveTurnstileSiteKey();

interface TurnstileApi {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      theme?: "light" | "dark" | "auto";
      callback?: (token: string) => void;
      "expired-callback"?: () => void;
      "error-callback"?: (errorCode?: string | number) => void;
    },
  ) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let scriptLoadPromise: Promise<TurnstileApi | null> | null = null;

function loadTurnstileScript(): Promise<TurnstileApi | null> {
  if (typeof window === "undefined") return Promise.resolve(null);
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (scriptLoadPromise) return scriptLoadPromise;

  scriptLoadPromise = new Promise((resolve) => {
    const finish = (api: TurnstileApi | null) => {
      if (!api) {
        scriptLoadPromise = null;
      }
      resolve(api);
    };

    const existing = document.querySelector('script[src*="challenges.cloudflare.com/turnstile"]');
    if (existing) {
      if (window.turnstile) {
        finish(window.turnstile);
        return;
      }
      existing.addEventListener("load", () => finish(window.turnstile ?? null), { once: true });
      existing.addEventListener("error", () => finish(null), { once: true });
      return;
    }

    const script = document.createElement("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.async = true;
    script.defer = true;
    script.onload = () => finish(window.turnstile ?? null);
    script.onerror = () => finish(null);
    document.head.appendChild(script);
  });

  return scriptLoadPromise;
}

export async function renderTurnstileWidget(
  container: HTMLElement,
  opts: {
    siteKey?: string | null;
    theme?: "light" | "dark" | "auto";
    onToken: (token: string) => void;
    onExpire?: () => void;
    onError?: (errorCode?: string | number) => void;
  },
): Promise<string | null> {
  const siteKey = resolveTurnstileSiteKey(opts.siteKey);
  if (!siteKey) return null;
  const ts = await loadTurnstileScript();
  if (!ts) return null;

  container.innerHTML = "";
  return ts.render(container, {
    sitekey: siteKey,
    theme: opts.theme ?? "auto",
    callback: (token) => opts.onToken(token),
    "expired-callback": () => opts.onExpire?.(),
    "error-callback": (code) => opts.onError?.(code),
  });
}

export function resetTurnstileWidget(widgetId: string | null): void {
  if (!widgetId || typeof window === "undefined" || !window.turnstile) return;
  try {
    window.turnstile.reset(widgetId);
  } catch {
    // ignore
  }
}

export function removeTurnstileWidget(widgetId: string | null): void {
  if (!widgetId || typeof window === "undefined" || !window.turnstile) return;
  try {
    window.turnstile.remove(widgetId);
  } catch {
    // ignore
  }
}
