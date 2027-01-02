/**
 * Calls to the organizer sign-in API (worker/auth/routes.js). The session is an HttpOnly cookie,
 * so nothing here reads or stores a token; every call is same-origin with credentials.
 * POSTs are JSON (the server refuses anything else with 415, and cross-site posts with 403).
 */

/**
 * @returns {Promise<{ ok: boolean, status: number, data?: any, error?: { code: string, message: string }, retryAfter?: number | null }>}
 */
export async function authFetch(path, { method = "GET", body, fetchImpl = globalThis.fetch } = {}) {
  const init = { method, headers: { Accept: "application/json" }, credentials: "same-origin", cache: "no-store" };
  if (method !== "GET") {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body ?? {});
  }
  let res;
  try {
    res = await fetchImpl(path, init);
  } catch {
    return { ok: false, status: 0, error: { code: "network", message: "The server couldn't be reached." } };
  }
  let data = null;
  if (res.status !== 204) {
    try {
      data = await res.json();
    } catch {
      data = null;
    }
  }
  if (res.ok) return { ok: true, status: res.status, data };
  const error = data?.error && typeof data.error.code === "string" ? data.error : { code: `http_${res.status}`, message: "Something went wrong." };
  const retryAfter = Number(res.headers?.get?.("Retry-After"));
  return { ok: false, status: res.status, error, retryAfter: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null };
}

export const authApi = {
  me: (opts) => authFetch("/api/me", opts),
  config: (opts) => authFetch("/api/auth/config", opts),
  start: (email, turnstileToken, opts) => authFetch("/api/auth/start", { ...opts, method: "POST", body: { email, turnstileToken } }),
  verify: (token, opts) => authFetch("/api/auth/verify", { ...opts, method: "POST", body: { token } }),
  logout: (opts) => authFetch("/api/auth/logout", { ...opts, method: "POST" }),
  logoutAll: (opts) => authFetch("/api/auth/logout-all", { ...opts, method: "POST" }),
};
