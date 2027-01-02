/**
 * The sign-in page (/signin): email plus Cloudflare Turnstile, then "check your email".
 * POST /api/auth/start answers 202 whether or not the address can sign in, so this page never
 * says which addresses exist.
 */

import { authApi } from "./auth-api.js";
import {
  NEXT_KEY,
  RESEND_COOLDOWN_SECONDS,
  TURNSTILE_ACTION,
  countdownText,
  looksLikeEmail,
  meState,
  safeNext,
  signedInUser,
  startFailure,
  storedNext,
} from "./auth-view.js";

const TURNSTILE_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

const $ = (id) => document.getElementById(id);
const signinCard = $("signin-card");
const checkCard = $("check-card");
const form = $("signin-form");
const emailInput = $("signin-email");
const emailError = $("signin-email-error");
const banner = $("signin-banner");
const submit = $("signin-submit");
const resend = $("check-resend");
const checkBanner = $("check-banner");
const checkStatus = $("check-status");

let siteKey = null;
let widget = null; // { id, el, token }
let sentTo = "";
let cooldownTimer = null;
let cooldownEnds = 0;
let busy = false;

// Remember where to come back to (?next=/path, same site only) while the email is fetched.
const next = safeNext(new URLSearchParams(window.location.search).get("next") ?? "/");
try {
  window.localStorage.setItem(NEXT_KEY, storedNext(next));
} catch {
  // Private mode: the board is the fallback.
}

function show(card) {
  for (const el of [signinCard, checkCard, $("signed-in-card")]) el.hidden = el !== card;
  card.querySelector("h1")?.focus();
}

function setBanner(el, text) {
  el.textContent = text ?? "";
  el.hidden = !text;
}

function setFieldError(text) {
  emailError.textContent = text ?? "";
  emailError.hidden = !text;
  if (text) emailInput.setAttribute("aria-invalid", "true");
  else emailInput.removeAttribute("aria-invalid");
}

// ---------------------------------------------------------------------------------------------
// Turnstile

let turnstileReady = null;
function loadTurnstile() {
  if (!turnstileReady) {
    turnstileReady = new Promise((resolve, reject) => {
      if (window.turnstile) return resolve(window.turnstile);
      const script = document.createElement("script");
      script.src = TURNSTILE_SRC;
      script.async = true;
      script.addEventListener("load", () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("turnstile"))));
      script.addEventListener("error", () => reject(new Error("turnstile")));
      document.head.append(script);
    });
  }
  return turnstileReady;
}

/** Renders a fresh widget into `el` (removing any other); the token arrives in the callback. */
async function renderCheck(el, onToken) {
  const turnstile = await loadTurnstile();
  if (widget) {
    try {
      turnstile.remove(widget.id);
    } catch {
      // already gone
    }
  }
  el.hidden = false;
  widget = { el, token: null, id: null };
  const current = widget;
  current.id = turnstile.render(el, {
    sitekey: siteKey,
    action: TURNSTILE_ACTION,
    theme: "light",
    callback: (token) => {
      current.token = token;
      onToken?.();
    },
    "expired-callback": () => {
      current.token = null;
      onToken?.();
    },
    "error-callback": () => {
      current.token = null;
      onToken?.();
    },
  });
}

function resetCheck() {
  if (!widget || !window.turnstile) return;
  widget.token = null;
  try {
    window.turnstile.reset(widget.id);
  } catch {
    // re-rendered on the next attempt
  }
}

// ---------------------------------------------------------------------------------------------
// Start

async function start() {
  const me = await authApi.me();
  const user = signedInUser(me);
  if (user) {
    $("signed-in-email").textContent = user.email;
    show($("signed-in-card"));
    return;
  }
  if (meState(me) === "unknown" && me.error?.code === "sign_in_unavailable") return unavailable();
  const config = await authApi.config();
  if (!config.ok || !config.data?.turnstileSiteKey) return unavailable(startFailure(config).banner);
  siteKey = config.data.turnstileSiteKey;
  try {
    await renderCheck($("signin-check"));
  } catch {
    unavailable("The human check couldn't load. Turn off content blockers for this page, or try again later.");
  }
}

function unavailable(text) {
  setBanner(banner, text ?? "Sign-in isn't available right now. Try again later.");
  submit.disabled = true;
  $("signin-check").hidden = true;
}

async function send(email, { fromCheck = false } = {}) {
  if (busy) return;
  const token = widget?.token;
  const target = fromCheck ? checkBanner : banner;
  if (!token) {
    setBanner(target, "Wait for the human check to finish, then try again.");
    return;
  }
  busy = true;
  submit.disabled = true;
  resend.disabled = true;
  submit.setAttribute("aria-busy", "true");
  const result = await authApi.start(email, token);
  busy = false;
  submit.disabled = false;
  submit.removeAttribute("aria-busy");
  if (result.ok) {
    sentTo = email;
    setBanner(banner, "");
    setBanner(checkBanner, "");
    $("check-email").textContent = email;
    if (fromCheck) checkStatus.textContent = "Sent another link.";
    else show(checkCard);
    startCooldown();
    return;
  }
  const failure = startFailure(result);
  if (failure.resetCheck) resetCheck();
  if (failure.field && !fromCheck) {
    setFieldError(failure.field);
    emailInput.focus();
    return;
  }
  setBanner(target, failure.banner ?? failure.field);
  if (fromCheck) updateResend();
  if (failure.unavailable) submit.disabled = true;
}

// After a send, "Send another link" waits RESEND_COOLDOWN_SECONDS, then needs a fresh check.
function startCooldown() {
  cooldownEnds = Date.now() + RESEND_COOLDOWN_SECONDS * 1000;
  clearInterval(cooldownTimer);
  $("check-check").hidden = true;
  updateResend();
  cooldownTimer = setInterval(() => {
    if (Date.now() >= cooldownEnds) {
      clearInterval(cooldownTimer);
      renderCheck($("check-check"), updateResend).catch(() => setBanner(checkBanner, "The human check couldn't load. Try again later."));
    }
    updateResend();
  }, 1000);
}

function updateResend() {
  const left = (cooldownEnds - Date.now()) / 1000;
  if (left > 0) {
    resend.disabled = true;
    resend.textContent = `Send another link (${countdownText(left)})`;
    return;
  }
  resend.textContent = "Send another link";
  resend.disabled = busy || !(widget && widget.el === $("check-check") && widget.token);
}

// ---------------------------------------------------------------------------------------------
// Events

form.addEventListener("submit", (e) => {
  e.preventDefault();
  setBanner(banner, "");
  const email = emailInput.value.trim();
  if (!looksLikeEmail(email)) {
    setFieldError("Enter an email address like you@example.com.");
    emailInput.focus();
    return;
  }
  setFieldError("");
  send(email);
});

emailInput.addEventListener("input", () => {
  if (emailInput.getAttribute("aria-invalid") === "true" && looksLikeEmail(emailInput.value)) setFieldError("");
});

resend.addEventListener("click", () => {
  checkStatus.textContent = "";
  send(sentTo, { fromCheck: true });
});

$("check-change").addEventListener("click", () => {
  clearInterval(cooldownTimer);
  setBanner(checkBanner, "");
  checkStatus.textContent = "";
  $("check-check").hidden = true;
  show(signinCard);
  emailInput.select();
  renderCheck($("signin-check")).catch(() => unavailable());
});

start();
