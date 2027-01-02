/**
 * GET /api/admin/dev/outbox: captured emails, newest first, for QA (EMAIL_MODE=capture only).
 * Reached only through worker/admin/index.js (Cloudflare Access). 404 in any other mode, unset
 * included, so production (EMAIL_MODE=send) never shows it.
 *
 * Query: to (an email), limit 1 to 50 (default 20).
 * Item: { id, to, subject, text, html, tag, createdAt }
 */

import { normalizeEmail } from "../auth/identity.js";
import { emailMode } from "./index.js";

export const OUTBOX_DEFAULT_LIMIT = 20;
export const OUTBOX_MAX_LIMIT = 50;

export async function handleOutbox(request, env) {
  if (emailMode(env) !== "capture") return json(404, { error: { code: "not_found", message: "Not found." } });
  const params = new URL(request.url).searchParams;
  const toText = params.get("to");
  const to = toText === null ? null : normalizeEmail(toText);
  if (toText !== null && !to) return json(400, { error: { code: "invalid_query", message: "to must be an email address." } });
  const limitText = params.get("limit");
  const limit = limitText === null ? OUTBOX_DEFAULT_LIMIT : Number(limitText);
  if ((limitText !== null && !/^\d+$/.test(limitText)) || limit < 1 || limit > OUTBOX_MAX_LIMIT) {
    return json(400, { error: { code: "invalid_query", message: `limit must be 1 to ${OUTBOX_MAX_LIMIT}.` } });
  }
  if (!env?.DB) return json(503, { error: { code: "unavailable", message: "The outbox is not available right now." } });
  const { results } = await env.DB
    .prepare(
      "SELECT id, to_email, subject, text_body, html_body, tag, created_at FROM email_outbox" +
        (to ? " WHERE to_email = ?" : "") +
        " ORDER BY id DESC LIMIT ?"
    )
    .bind(...(to ? [to] : []), limit)
    .all();
  const items = results.map((row) => ({
    id: row.id,
    to: row.to_email,
    subject: row.subject,
    text: row.text_body,
    html: row.html_body ?? null,
    tag: row.tag,
    createdAt: row.created_at,
  }));
  return json(200, { items });
}

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}
