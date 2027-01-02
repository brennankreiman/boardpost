/**
 * Organizer sign-in (Phase 3, slice 1): rules and words for the sign-in page, the confirm page
 * (/auth/verify) and the account button on the board. No DOM, so it is unit-tested
 * (test/account-pages.test.js).
 */

export const RESEND_COOLDOWN_SECONDS = 60;
// How long "go back to where you were" is remembered while the person fetches the email.
export const NEXT_TTL_MS = 30 * 60 * 1000;
export const NEXT_KEY = "bp-signin-next";
export const SIGNED_IN_NOTE_KEY = "bp-signed-in-note";
// Must equal the server's TURNSTILE_ACTION (worker/auth/routes.js); a test ties the two.
export const TURNSTILE_ACTION = "sign_in";

/**
 * What GET /api/me says: "in", "out" or "unknown". Signed out is 200 {user: null} (older
 * servers answered 401, which also counts). A 503, a network failure or anything else means we
 * can't tell, which is not the same as signed out.
 */
export function meState(result) {
  if (signedInUser(result)) return "in";
  if ((result?.ok && result.data?.user === null) || result?.status === 401) return "out";
  return "unknown";
}

/** The signed-in user from GET /api/me, or null. */
export function signedInUser(result) {
  const user = result?.ok ? result.data?.user : null;
  return user && typeof user.email === "string" ? user : null;
}

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

/** A light check before sending: one @, something on each side, a dot in the domain, no spaces. */
export function looksLikeEmail(value) {
  const text = typeof value === "string" ? value.trim() : "";
  return text.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text);
}

/**
 * Where to go after signing in: a same-site path only (starts with one "/", not "//" or "/\"),
 * never back to the sign-in or confirm pages. Anything else is the board.
 */
export function safeNext(value) {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return "/";
  if (/[\u0000-\u001f]/.test(value)) return "/";
  const path = value.split(/[?#]/, 1)[0];
  if (path === "/signin" || path.startsWith("/signin/") || path.startsWith("/signin.") || path.startsWith("/auth/")) return "/";
  return value;
}

/** The remembered destination, if it's fresh. `stored` is the JSON kept under NEXT_KEY. */
export function readNext(stored, now = Date.now()) {
  try {
    const value = JSON.parse(stored);
    if (value && typeof value.path === "string" && typeof value.at === "number" && now - value.at <= NEXT_TTL_MS && value.at <= now) return safeNext(value.path);
  } catch {
    // fall through
  }
  return "/";
}

export function storedNext(path, now = Date.now()) {
  return JSON.stringify({ path: safeNext(path), at: now });
}

/** The link's token from the URL fragment (`#t=…`), or null. */
export function tokenFromHash(hash) {
  const params = new URLSearchParams(String(hash ?? "").replace(/^#/, ""));
  const token = params.get("t");
  return token && /^[A-Za-z0-9_-]{16,200}$/.test(token) ? token : null;
}

/** "0:42" for the resend countdown. */
export function countdownText(seconds) {
  const s = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * What the sign-in page says when POST /api/auth/start fails.
 * @returns {{ field?: string, banner?: string, resetCheck?: boolean, unavailable?: boolean }}
 */
export function startFailure(result) {
  const code = result?.error?.code;
  if (code === "invalid_email") return { field: "Enter an email address like you@example.com." };
  if (code === "turnstile_failed") return { banner: "We couldn't check that you're human. Try again.", resetCheck: true };
  if (code === "rate_limited") return { banner: `Too many tries. Wait ${waitText(result.retryAfter)}, then try again.`, resetCheck: true };
  if (code === "email_unavailable") return { banner: "We can't send sign-in emails right now. Try again later. Nothing was sent.", resetCheck: true };
  if (code === "sign_in_unavailable") return { banner: "Sign-in isn't available right now. Try again later.", resetCheck: true, unavailable: true };
  if (result?.status === 0) return { banner: "We couldn't reach boardpost. Check your connection and try again.", resetCheck: true };
  return { banner: "Something went wrong. Try again.", resetCheck: true };
}

/**
 * What the confirm page says when POST /api/auth/verify fails.
 * @returns {{ title: string, text: string, retry: boolean, newLink: boolean }}
 */
export function verifyFailure(result) {
  const code = result?.error?.code;
  if (code === "invalid_link") return { title: "This link has expired", text: "Sign-in links work once, for 15 minutes. Request a new one.", retry: false, newLink: true };
  if (code === "account_disabled") return { title: "This account can't sign in", text: "Contact hello@boardpost.app if you think that's a mistake.", retry: false, newLink: false };
  if (code === "rate_limited") return { title: "Too many tries", text: `Wait ${waitText(result.retryAfter)}, then try again.`, retry: true, newLink: false };
  if (result?.status === 0) return { title: "We couldn't reach boardpost", text: "Check your connection and try again. The link still works until it runs out.", retry: true, newLink: false };
  return { title: "Sign-in isn't available right now", text: "Try again in a moment. The link still works until it runs out.", retry: true, newLink: false };
}

function waitText(seconds) {
  if (!seconds || seconds < 90) return "a minute";
  const minutes = Math.ceil(seconds / 60);
  return minutes >= 60 ? "an hour" : `${minutes} minutes`;
}

/**
 * The account button's label: the org name for a named org, "Account" otherwise (no org yet,
 * or a solo org, whose name is never shown). `me` is GET /api/me's body.
 */
export function accountLabel(me) {
  const org = me?.org;
  if (org && !org.solo && typeof org.name === "string" && org.name.trim()) return org.name.trim();
  return "Account";
}

/** The account panel under the button. Items link to pages that exist; more come with each slice. */
export function accountPanelHtml(me, { panelId = "account-panel" } = {}) {
  const org = me?.org && !me.org.solo && me.org.name ? me.org : null;
  const role = org?.role === "owner" ? "Owner" : org?.role === "staff" ? "Team member" : "";
  return `<div class="account-panel" id="${panelId}" hidden>
    <div class="account-who">
      <span class="account-small">Signed in as</span>
      <b class="account-email">${escapeHtml(me?.user?.email ?? "")}</b>
      ${org ? `<span class="account-org">${escapeHtml(org.name)}${role ? ` <span class="account-role">${role}</span>` : ""}</span>` : ""}
    </div>
    <ul class="account-items">
      <li><button type="button" class="account-item" data-account="sign-out">Sign out</button></li>
      <li><button type="button" class="account-item is-quiet" data-account="sign-out-all">Sign out on all devices</button></li>
    </ul>
  </div>`;
}

/** The footer's organizer line for a signed-out visitor; `next` is the page to come back to. */
export function organizerFooterHtml(next = "/") {
  const safe = safeNext(next);
  const q = safe !== "/" ? `?next=${encodeURIComponent(safe)}` : "";
  return `Organizers: <a href="/signin${q}">Sign in</a> · <a href="/signin${q}">Apply</a> · <a href="/privacy">Privacy notice</a>`;
}
