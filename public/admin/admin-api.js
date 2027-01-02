/**
 * Calls to the admin API (/api/admin/*) from the admin page. The Cloudflare Access cookie goes
 * with every same-origin request; nothing here holds a token.
 *
 * Every POST is JSON with an Idempotency-Key. One key covers one moderator action: a retry of
 * the same action with the same body reuses it (so a lost response can't publish twice), and
 * a new action or a changed body gets a new key.
 */

export const SIGN_OUT_URL = "/cdn-cgi/access/logout";

/**
 * @returns {Promise<{ ok: boolean, status: number, data?: any, error?: { code: string, message: string, state?: any, detail?: any }, retryAfter?: number | null }>}
 */
export async function adminFetch(path, { method = "GET", body, key, fetchImpl = globalThis.fetch } = {}) {
  const headers = { Accept: "application/json" };
  const init = { method, headers, credentials: "same-origin", cache: "no-store", redirect: "manual" };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    if (key) headers["Idempotency-Key"] = key;
    init.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetchImpl(path, init);
  } catch {
    return { ok: false, status: 0, error: { code: "network", message: "The server couldn't be reached." } };
  }
  // Cloudflare Access answers an expired session with a redirect to its sign-in page.
  if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) {
    return { ok: false, status: 401, error: { code: "signed_out", message: "Your sign-in has expired." } };
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (res.ok) return { ok: true, status: res.status, data };
  const error = data?.error && typeof data.error === "object" && typeof data.error.code === "string"
    ? data.error
    : { code: `http_${res.status}`, message: "Something went wrong." };
  const retryAfter = Number(res.headers?.get?.("Retry-After"));
  return { ok: false, status: res.status, error, retryAfter: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null };
}

/** True when a failed call may be retried with the same key: no answer, a 5xx, or a 429. */
export function isRetryable(result) {
  return !result.ok && (result.status === 0 || result.status >= 500 || result.status === 429);
}

/**
 * Idempotency keys by action. `keyFor` returns the same key for the same action and body until
 * `settle` is called after a definitive answer.
 */
export function createKeyStore(newKey = () => globalThis.crypto.randomUUID()) {
  const keys = new Map();
  return {
    keyFor(action, body) {
      const id = `${action}\n${JSON.stringify(body)}`;
      if (!keys.has(id)) keys.set(id, newKey());
      return keys.get(id);
    },
    settle(action, body) {
      keys.delete(`${action}\n${JSON.stringify(body)}`);
    },
  };
}

const path = (id, action) => `/api/admin/events/${encodeURIComponent(id)}/${action}`;

export const api = {
  whoami: (opts) => adminFetch("/api/admin/whoami", opts),
  pending: ({ cursor } = {}, opts) => adminFetch(`/api/admin/pending?limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, opts),
  published: ({ q, from, cursor } = {}, opts) => {
    const params = new URLSearchParams({ status: "published", limit: "50" });
    if (from) params.set("from", from);
    if (q) params.set("q", q);
    if (cursor) params.set("cursor", cursor);
    return adminFetch(`/api/admin/events?${params}`, opts);
  },
  event: (id, opts) => adminFetch(`/api/admin/events/${encodeURIComponent(id)}`, opts),
  history: ({ includeAll, cursor } = {}, opts) =>
    adminFetch(`/api/admin/history?limit=50${includeAll ? "&include=all" : ""}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, opts),
  post: (id, action, body, key, opts) => adminFetch(path(id, action), { ...opts, method: "POST", body, key }),
};
