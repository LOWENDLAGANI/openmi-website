export const TURNSTILE_SITE_KEY =
  (typeof window !== "undefined" &&
    (window as unknown as { OPENMI_TURNSTILE_SITE_KEY?: string }).OPENMI_TURNSTILE_SITE_KEY) ||
  "0x4AAAAAAGYHL3ohFluM7wM3";

interface TurnstileApi {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      theme?: "light" | "dark" | "auto";
      callback?: (token: string) => void;
      "expired-callback"?: () => void;
      "error-callback"?: () => void;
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
    const existing = document.querySelector('script[src*="challenges.cloudflare.com/turnstile"]');
    if (existing) {
      existing.addEventListener("load", () => resolve(window.turnstile ?? null), { once: true });
      existing.addEventListener("error", () => resolve(null), { once: true });
      if (window.turnstile) resolve(window.turnstile);
      return;
    }

    const script = document.createElement("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.async = true;
    script.defer = true;
    script.onload = () => resolve(window.turnstile ?? null);
    script.onerror = () => resolve(null);
    document.head.appendChild(script);
  });

  return scriptLoadPromise;
}

export async function renderTurnstileWidget(
  container: HTMLElement,
  opts: {
    theme?: "light" | "dark" | "auto";
    onToken: (token: string) => void;
    onExpire?: () => void;
    onError?: () => void;
  },
): Promise<string | null> {
  if (!TURNSTILE_SITE_KEY) return null;
  const ts = await loadTurnstileScript();
  if (!ts) return null;

  container.innerHTML = "";
  return ts.render(container, {
    sitekey: TURNSTILE_SITE_KEY,
    theme: opts.theme ?? "auto",
    callback: (token) => opts.onToken(token),
    "expired-callback": () => opts.onExpire?.(),
    "error-callback": () => opts.onError?.(),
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
