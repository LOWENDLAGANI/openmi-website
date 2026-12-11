import { requireAdminAuth, readBody, sendJson, supabaseFetch } from "./_supabase.js";

export default async function handler(req, res) {
  if (!(await requireAdminAuth(req, res))) return;

  try {
    if (req.method === "GET") {
      const q = String(req.query?.q || "")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-]/g, "");
      let path =
        "/rest/v1/published_sites?select=id,project_id,user_id,slug,title,bundle_bytes,is_published,is_flagged,flag_reason,remix_enabled,remix_count,views_count,published_at,updated_at&order=updated_at.desc&limit=200";
      if (q) {
        path += `&slug=ilike.*${encodeURIComponent(q)}*`;
      }
      const rows = await supabaseFetch(path);
      return sendJson(res, 200, { sites: Array.isArray(rows) ? rows : [] });
    }

    if (req.method === "POST") {
      const body = await readBody(req);
      const id = String(body.id || "").trim();
      const action = String(body.action || "").trim();
      const reason = String(body.reason || "Policy violation").trim().slice(0, 240);
      if (!id) return sendJson(res, 400, { error: "Missing site id" });

      if (action === "takedown") {
        const rows = await supabaseFetch(
          `/rest/v1/published_sites?id=eq.${encodeURIComponent(id)}&select=id,slug,storage_path`,
        );
        const site = Array.isArray(rows) ? rows[0] : null;
        if (!site) return sendJson(res, 404, { error: "Site not found" });

        // Purge public storage bundle best-effort (encode each segment, retry once on transient errors)
        let storageWarning = null;
        const encodedPath = String(site.storage_path || "")
          .split("/")
          .filter(Boolean)
          .map((seg) => encodeURIComponent(seg))
          .join("/");
        if (encodedPath) {
          for (let attempt = 1; attempt <= 2; attempt += 1) {
            try {
              await supabaseFetch(`/storage/v1/object/published-sites/${encodedPath}`, {
                method: "DELETE",
              });
              storageWarning = null;
              break;
            } catch (delErr) {
              if (delErr?.status === 404 || /not\s*found|no such/i.test(delErr?.message || "")) {
                storageWarning = null;
                break;
              }
              storageWarning = `Failed to delete storage bundle (${site.storage_path}): ${delErr?.message || "unknown error"}`;
            }
          }
        }

        const updated = await supabaseFetch(
          `/rest/v1/published_sites?id=eq.${encodeURIComponent(id)}`,
          {
            method: "PATCH",
            headers: { Prefer: "return=representation" },
            body: JSON.stringify({
              is_flagged: true,
              is_published: false,
              flag_reason: reason,
              updated_at: new Date().toISOString(),
            }),
          },
        );
        return sendJson(res, 200, {
          site: Array.isArray(updated) ? updated[0] : updated,
          ...(storageWarning ? { storage_warning: storageWarning } : {}),
        });
      }

      if (action === "restore") {
        const updated = await supabaseFetch(
          `/rest/v1/published_sites?id=eq.${encodeURIComponent(id)}`,
          {
            method: "PATCH",
            headers: { Prefer: "return=representation" },
            body: JSON.stringify({
              is_flagged: false,
              flag_reason: null,
              updated_at: new Date().toISOString(),
            }),
          },
        );
        return sendJson(res, 200, { site: Array.isArray(updated) ? updated[0] : updated });
      }

      return sendJson(res, 400, { error: `Unknown action: ${action}` });
    }

    return sendJson(res, 405, { error: "Method not allowed" });
  } catch (err) {
    return sendJson(res, err.status || 500, { error: err.message });
  }
}
