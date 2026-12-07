import { useEffect, useRef, useState } from "react";
import { Check, Copy, ExternalLink, Globe, RefreshCw, Trash2, X } from "lucide-react";
import {
  ApiRequestError,
  checkSlugAvailability,
  fetchPublishConfig,
  publishProjectSite,
  unpublishProjectSite,
} from "../lib/builderApi";
import { normalizeSlug, validateSlug } from "../lib/sqlLinter";
import {
  removeTurnstileWidget,
  renderTurnstileWidget,
  resetTurnstileWidget,
} from "../lib/turnstile";
import type { BuilderProject, PublishedSite, ThemeMode } from "../lib/types";

interface PublishModalProps {
  open: boolean;
  onClose: () => void;
  accessToken: string;
  project: BuilderProject;
  publishedSite: PublishedSite | null;
  onPublished: (site: PublishedSite | null) => void;
  theme?: ThemeMode;
}

export function PublishModal({
  open,
  onClose,
  accessToken,
  project,
  publishedSite,
  onPublished,
  theme = "dark",
}: PublishModalProps) {
  const [slug, setSlug] = useState(
    publishedSite?.slug || normalizeSlug(project.title) || `app-${project.id.slice(0, 6)}`,
  );
  const [remixEnabled, setRemixEnabled] = useState(publishedSite?.remix_enabled ?? true);
  const [availability, setAvailability] = useState<{
    checking: boolean;
    available: boolean;
    error?: string | null;
  }>({ checking: false, available: true, error: null });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [warnings, setWarnings] = useState<string[]>([]);
  const [liveUrl, setLiveUrl] = useState(
    publishedSite?.is_published ? `https://${publishedSite.slug}.openmi.space` : "",
  );
  const [copied, setCopied] = useState(false);

  const [configStatus, setConfigStatus] = useState<"loading" | "ready" | "error">("loading");
  const [configError, setConfigError] = useState("");
  const [configReloadNonce, setConfigReloadNonce] = useState(0);

  const [captchaRequired, setCaptchaRequired] = useState(false);
  const [turnstileSiteKey, setTurnstileSiteKey] = useState<string | null>(null);
  const [turnstileToken, setTurnstileToken] = useState("");
  const [turnstileError, setTurnstileError] = useState("");
  const [widgetReloadNonce, setWidgetReloadNonce] = useState(0);

  const turnstileBoxRef = useRef<HTMLDivElement>(null);
  const turnstileWidgetIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setSlug(publishedSite?.slug || normalizeSlug(project.title) || `app-${project.id.slice(0, 6)}`);
    setRemixEnabled(publishedSite?.remix_enabled ?? true);
    setLiveUrl(publishedSite?.is_published ? `https://${publishedSite.slug}.openmi.space` : "");
    setError("");
    setWarnings([]);
    setTurnstileToken("");
    setTurnstileError("");
  }, [open, project.id, project.title, publishedSite]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(ev: KeyboardEvent) {
      if (ev.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  // Effect 1: Load publish/captcha configuration cleanly (never silently fall back to false)
  useEffect(() => {
    if (!open) {
      setConfigStatus("loading");
      setConfigError("");
      setCaptchaRequired(false);
      setTurnstileSiteKey(null);
      setTurnstileToken("");
      setTurnstileError("");
      return;
    }

    let cancelled = false;
    setConfigStatus("loading");
    setConfigError("");

    fetchPublishConfig()
      .then((cfg) => {
        if (cancelled) return;
        setCaptchaRequired(Boolean(cfg.captcha_enabled));
        setTurnstileSiteKey(cfg.turnstile_site_key);
        setConfigStatus("ready");
      })
      .catch((err) => {
        if (cancelled) return;
        setConfigStatus("error");
        setConfigError(
          err instanceof Error ? err.message : "Could not load publish verification settings.",
        );
      });

    return () => {
      cancelled = true;
    };
  }, [open, configReloadNonce]);

  // Effect 2: Mount Turnstile widget once container div is rendered in DOM
  useEffect(() => {
    if (!open || !captchaRequired) {
      removeTurnstileWidget(turnstileWidgetIdRef.current);
      turnstileWidgetIdRef.current = null;
      return;
    }

    const container = turnstileBoxRef.current;
    if (!container) return;

    let cancelled = false;
    setTurnstileError("");
    setTurnstileToken("");

    renderTurnstileWidget(container, {
      siteKey: turnstileSiteKey,
      theme: theme === "light" ? "light" : "dark",
      onToken: (tok) => {
        if (!cancelled) {
          setTurnstileError("");
          setTurnstileToken(tok);
        }
      },
      onExpire: () => {
        if (!cancelled) setTurnstileToken("");
      },
      onError: (code) => {
        if (!cancelled) {
          setTurnstileToken("");
          const codeLabel = code !== undefined && code !== "" ? ` (code ${code})` : "";
          setTurnstileError(
            `Cloudflare verification widget failed to load${codeLabel}. Check site key/domain settings or reload the check.`,
          );
        }
      },
    }).then((widgetId) => {
      if (cancelled) {
        removeTurnstileWidget(widgetId);
        return;
      }
      if (!widgetId) {
        setTurnstileError(
          "Could not initialize Cloudflare verification widget (blocked script or missing site key). Click Reload check to retry.",
        );
        return;
      }
      turnstileWidgetIdRef.current = widgetId;
    });

    return () => {
      cancelled = true;
      removeTurnstileWidget(turnstileWidgetIdRef.current);
      turnstileWidgetIdRef.current = null;
    };
  }, [open, captchaRequired, turnstileSiteKey, theme, widgetReloadNonce]);

  useEffect(() => {
    if (!open) return;
    const localCheck = validateSlug(slug);
    if (!localCheck.ok) {
      setAvailability({ checking: false, available: false, error: localCheck.error });
      return;
    }

    let cancelled = false;
    setAvailability({ checking: true, available: false, error: null });
    const timer = setTimeout(async () => {
      try {
        const res = await checkSlugAvailability(localCheck.slug, project.id);
        if (!cancelled) {
          setAvailability({ checking: false, available: res.available, error: res.error });
        }
      } catch {
        if (!cancelled) {
          setAvailability({ checking: false, available: true, error: null });
        }
      }
    }, 300);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [slug, open, project.id]);

  if (!open) return null;

  async function handlePublish() {
    setError("");
    setWarnings([]);
    const v = validateSlug(slug);
    if (!v.ok) {
      setError(v.error || "Invalid subdomain.");
      return;
    }
    if (configStatus !== "ready") {
      setError("Publish verification settings have not finished loading.");
      return;
    }
    if (captchaRequired && !turnstileToken) {
      setError("Please complete the Cloudflare verification check.");
      return;
    }

    setBusy(true);
    let wasCaptchaRequired = captchaRequired;
    try {
      const res = await publishProjectSite(accessToken, {
        project_id: project.id,
        slug: v.slug,
        title: project.title,
        files: project.files,
        remix_enabled: remixEnabled,
        turnstile_token: turnstileToken || undefined,
      });
      setLiveUrl(res.url);
      setWarnings(Array.isArray(res.warnings) ? res.warnings : []);
      onPublished({
        ...res.site,
        project_id: project.id,
        is_published: true,
      });
    } catch (err) {
      if (
        err instanceof ApiRequestError &&
        (err.captchaRequired || err.code === "captcha_failed")
      ) {
        wasCaptchaRequired = true;
        if (!captchaRequired) {
          setCaptchaRequired(true);
          setConfigReloadNonce((n) => n + 1);
        }
      }
      setError(err instanceof Error ? err.message : "Failed to publish site.");
    } finally {
      setBusy(false);
      if (wasCaptchaRequired) {
        setTurnstileToken("");
        resetTurnstileWidget(turnstileWidgetIdRef.current);
      }
    }
  }

  async function handleUnpublish() {
    setError("");
    setWarnings([]);
    setBusy(true);
    try {
      await unpublishProjectSite(accessToken, project.id);
      setLiveUrl("");
      onPublished(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to unpublish site.");
    } finally {
      setBusy(false);
    }
  }

  async function copyUrl() {
    if (!liveUrl) return;
    try {
      await navigator.clipboard.writeText(liveUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ maxWidth: 500 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>Publish to openmi.space</h2>
          <button type="button" className="btn btn-sm" onClick={onClose} aria-label="Close">
            <X size={15} />
          </button>
        </div>

        <label style={{ display: "block", fontSize: 13, fontWeight: 600, marginBottom: 6 }}>
          Custom Wildcard Subdomain
        </label>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <input
            className="field-input"
            value={slug}
            onChange={(e) => setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))}
            placeholder="my-cool-app"
            maxLength={40}
          />
          <span style={{ fontSize: 13.5, fontWeight: 600, color: "var(--muted)", whiteSpace: "nowrap" }}>
            .openmi.space
          </span>
        </div>

        <div style={{ fontSize: 12, marginTop: 6, minHeight: 18 }}>
          {availability.checking && <span style={{ color: "var(--muted)" }}>Checking availability…</span>}
          {!availability.checking && availability.error && (
            <span style={{ color: "var(--danger)" }}>{availability.error}</span>
          )}
          {!availability.checking && availability.available && !availability.error && (
            <span style={{ color: "var(--ok)" }}>
              ✓ https://{normalizeSlug(slug)}.openmi.space is available
            </span>
          )}
        </div>

        <label
          style={{
            display: "flex",
            alignItems: "flex-start",
            gap: 10,
            marginTop: 16,
            padding: 12,
            borderRadius: 12,
            border: "1px solid var(--border)",
            background: "var(--bg)",
            cursor: "pointer",
          }}
        >
          <input
            type="checkbox"
            checked={remixEnabled}
            onChange={(e) => setRemixEnabled(e.target.checked)}
            style={{ marginTop: 3 }}
          />
          <div>
            <div style={{ fontSize: 13, fontWeight: 700 }}>Enable viral "Remix" button</div>
            <div style={{ fontSize: 12, color: "var(--muted)" }}>
              Visitors can click Remix on your live site to clone a copy into their own Openmi account.
            </div>
          </div>
        </label>

        {configStatus === "loading" && (
          <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 12 }}>
            Loading publish verification settings…
          </div>
        )}

        {configStatus === "error" && (
          <div
            className="sql-err"
            style={{
              marginTop: 12,
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
            }}
          >
            <span>{configError || "Could not load verification settings."}</span>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setConfigReloadNonce((n) => n + 1)}
            >
              <RefreshCw size={12} />
              Retry
            </button>
          </div>
        )}

        {captchaRequired && (
          <div style={{ marginTop: 14 }}>
            <div ref={turnstileBoxRef} />
            {turnstileError && (
              <div
                className="sql-err"
                style={{
                  marginTop: 8,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                }}
              >
                <span>{turnstileError}</span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setWidgetReloadNonce((n) => n + 1)}
                >
                  <RefreshCw size={12} />
                  Reload check
                </button>
              </div>
            )}
          </div>
        )}

        {error && (
          <div className="sql-err" style={{ marginTop: 12 }}>
            {error}
          </div>
        )}

        {warnings.length > 0 && (
          <div className="sql-warn" style={{ marginTop: 12, fontSize: 12 }}>
            {warnings.map((w, idx) => (
              <div key={idx}>{w}</div>
            ))}
          </div>
        )}

        {liveUrl && (
          <div
            style={{
              marginTop: 14,
              padding: 12,
              borderRadius: 12,
              background: "var(--ok-soft)",
              border: "1px solid var(--ok)",
              display: "flex",
              flexDirection: "column",
              gap: 8,
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 8,
              }}
            >
              <a
                href={liveUrl}
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  color: "var(--ok)",
                  fontWeight: 700,
                  fontSize: 13,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  textDecoration: "none",
                }}
              >
                <Globe size={14} />
                {liveUrl}
                <ExternalLink size={12} />
              </a>
              <button type="button" className="btn btn-sm" onClick={copyUrl}>
                {copied ? <Check size={13} /> : <Copy size={13} />}
                {copied ? "Copied" : "Copy"}
              </button>
            </div>
            {publishedSite?.is_published && (
              <div style={{ fontSize: 11.5, color: "var(--ink-2)" }}>
                <span title="Approximate count: live sites are CDN-cached for 60s, so only non-bot cache-miss visits increment this counter.">
                  ~{(publishedSite.views_count ?? 0).toLocaleString()} est. views
                </span>{" "}
                · {(publishedSite.remix_count ?? 0).toLocaleString()} remixes
              </div>
            )}
          </div>
        )}

        <div style={{ display: "flex", justifyContent: "space-between", gap: 8, marginTop: 18 }}>
          {publishedSite?.is_published ? (
            <button type="button" className="btn" onClick={handleUnpublish} disabled={busy}>
              <Trash2 size={14} />
              Unpublish
            </button>
          ) : (
            <div />
          )}

          <button
            type="button"
            className="btn btn-pink"
            onClick={handlePublish}
            disabled={
              busy ||
              configStatus !== "ready" ||
              !availability.available ||
              (captchaRequired && !turnstileToken)
            }
          >
            <Globe size={14} />
            {busy ? "Publishing…" : publishedSite?.is_published ? "Update Live Site" : "Publish Live"}
          </button>
        </div>
      </div>
    </div>
  );
}
