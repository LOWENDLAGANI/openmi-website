import { useEffect } from "react";
import { X } from "lucide-react";
import { STARTER_TEMPLATES, type StarterTemplate } from "../lib/templates";

interface TemplateModalProps {
  open: boolean;
  onClose: () => void;
  onSelect: (template: StarterTemplate) => void;
}

export function TemplateModal({ open, onClose, onSelect }: TemplateModalProps) {
  useEffect(() => {
    if (!open) return;
    function onKeyDown(ev: KeyboardEvent) {
      if (ev.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>Start from a Template</h2>
          <button type="button" className="btn btn-sm" onClick={onClose} aria-label="Close">
            <X size={15} />
          </button>
        </div>
        <p style={{ margin: "0 0 16px", fontSize: 13.5, color: "var(--muted)" }}>
          Pick a responsive HTML/CSS/JS starter to create a new project, then customize it with prompts or publish straight to <code>&lt;slug&gt;.openmi.space</code>.
        </p>
        <div className="template-grid">
          {STARTER_TEMPLATES.map((tpl) => (
            <button
              key={tpl.id}
              type="button"
              className="template-card"
              onClick={() => onSelect(tpl)}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                <span
                  style={{
                    width: 10,
                    height: 10,
                    borderRadius: "50%",
                    background: tpl.accent,
                    border: "1px solid var(--border-strong)",
                  }}
                />
                <span style={{ fontSize: 11, fontWeight: 600, color: "var(--muted)" }}>{tpl.category}</span>
              </div>
              <div style={{ fontWeight: 700, fontSize: 14.5, marginBottom: 4 }}>{tpl.name}</div>
              <div style={{ fontSize: 12.5, color: "var(--muted)", lineHeight: 1.45 }}>{tpl.description}</div>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
