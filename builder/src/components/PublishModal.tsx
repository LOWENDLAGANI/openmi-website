import { useEffect, useRef, useState } from "react";
import { Check, Copy, ExternalLink, Globe, Trash2, X } from "lucide-react";
import {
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
  const [liveUrl, setLiveUrl] = useState(
    publishedSite?.is_published ? `https://${publishedSite.slug}.openmi.space` : "",
  );
  const [copied, setCopied] = useState(false);

  const [captchaRequired, setCaptchaRequired] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState("");
  const turnstileBoxRef = useRef<HTMLDivElement>(null);
  const turnstileWidgetIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setSlug(publishedSite?.slug || normalizeSlug(project.title) || `app-${project.id.slice(0, 6)}`);
    setRemixEnabled(publishedSite?.remix_enabled ?? true);
    setLiveUrl(publishedSite?.is_published ? `https://${publishedSite.slug}.openmi.space` : "");
    setError("");
    setTurnstileToken("");
  }, [open, project.id, project.title, publishedSite]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(ev: KeyboardEvent) {
      if (ev.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) {
      removeTurnstileWidget(turnstileWidgetIdRef.current);
      turnstileWidgetIdRef.current = null;
      setCaptchaRequired(false);
      setTurnstileToken("");
      return;
    }

    let cancelled = false;
    fetchPublishConfig()
      .then(async (cfg) => {
        if (cancelled) return;
        const required = Boolean(cfg.captcha_enabled);
        setCaptchaRequired(required);
        if (required && turnstileBoxRef.current) {
          const widgetId = await renderTurnstileWidget(turnstileBoxRef.current, {
            theme: theme === "light" ? "light" : "dark",
            onToken: (tok) => {
              if (!cancelled) setTurnstileToken(tok);
            },
            onExpire: () => {
              if (!cancelled) setTurnstileToken("");
            },
            onError: () => {
              if (!cancelled) setTurnstileToken("");
            },
          });
          if (!cancelled) {
            turnstileWidgetIdRef.current = widgetId;
          } else {
            removeTurnstileWidget(widgetId);
          }
        }
      })
      .catch(() => {
        if (!cancelled) setCaptchaRequired(false);
      });

    return () => {
      cancelled = true;
      removeTurnstileWidget(turnstileWidgetIdRef.current);
      turnstileWidgetIdRef.current = null;
    };
  }, [open, theme]);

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
    const v = validateSlug(slug);
    if (!v.ok) {
      setError(v.error || "Invalid subdomain.");
      return;
    }
    if (captchaRequired && !turnstileToken) {
      setError("Please complete the Cloudflare verification check.");
      return;
    }

    setBusy(true);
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
      onPublished({
        ...res.site,
        project_id: project.id,
        is_published: true,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to publish site.");
    } finally {
      setBusy(false);
      if (captchaRequired) {
        setTurnstileToken("");
        resetTurnstileWidget(turnstileWidgetIdRef.current);
      }
    }
  }

  async function handleUnpublish() {
    setError("");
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

        {captchaRequired && (
          <div style={{ marginTop: 14 }}>
            <div ref={turnstileBoxRef} />
          </div>
        )}

        {error && (
          <div className="sql-err" style={{ marginTop: 12 }}>
            {error}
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
                {publishedSite.views_count ?? 0} views · {publishedSite.remix_count ?? 0} remixes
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
            disabled={busy || !availability.available || (captchaRequired && !turnstileToken)}
          >
            <Globe size={14} />
            {busy ? "Publishing…" : publishedSite?.is_published ? "Update Live Site" : "Publish Live"}
          </button>
        </div>
      </div>
    </div>
  );
}
