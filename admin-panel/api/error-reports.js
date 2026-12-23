import { requireAdminAuth, readBody, sendJson, supabaseFetch } from "./_supabase.js";

export default async function handler(req, res) {
  if (!(await requireAdminAuth(req, res))) return;

  try {
    if (req.method === "GET") {
      const reports = await supabaseFetch(
        "/rest/v1/error_reports?select=id,platform,message,path,context,app_version,status,notification_sent,created_at&order=created_at.desc&limit=100",
      );
      return sendJson(res, 200, { reports: Array.isArray(reports) ? reports : [] });
    }

    if (req.method === "PATCH") {
      const body = await readBody(req);
      const id = String(body.id || "").trim();
      if (!/^[0-9a-f-]{36}$/i.test(id)) {
        return sendJson(res, 400, { error: "A valid report id is required." });
      }
      if (body.status !== "reviewed" && body.status !== "new") {
        return sendJson(res, 400, { error: "Status must be reviewed or new." });
      }

      const updated = await supabaseFetch(
        `/rest/v1/error_reports?id=eq.${encodeURIComponent(id)}`,
        {
          method: "PATCH",
          headers: { Prefer: "return=representation" },
          body: JSON.stringify({ status: body.status }),
        },
      );
      if (!Array.isArray(updated) || updated.length === 0) {
        return sendJson(res, 404, { error: "Error report not found." });
      }
      return sendJson(res, 200, { report: updated[0] });
    }

    return sendJson(res, 405, { error: "Method not allowed" });
  } catch (err) {
    return sendJson(res, err.status || 500, { error: err.message || "Could not load error reports." });
  }
}
