/**
 * The board's account button (Phase 3, slice 1). On load it asks GET /api/me. Signed in: an
 * "Account ▾" button (the org name for a named org) joins "Submit an event", with a small panel
 * holding Sign out and Sign out on all devices. Signed out: the footer keeps
 * "Organizers: Sign in · Apply · Privacy notice". A visitor with no session cookie costs the
 * server no database read.
 *
 * The panel is a disclosure (a button with aria-expanded controlling a region), not an ARIA
 * menu: Tab moves through it, Escape closes it and returns focus to the button.
 */

import { authApi } from "./auth-api.js";
import { SIGNED_IN_NOTE_KEY, accountLabel, accountPanelHtml, escapeHtml, meState, organizerFooterHtml } from "./auth-view.js";

const actions = document.querySelector(".header-actions");
const footerLine = document.getElementById("organizer-footer");
const note = document.getElementById("account-note");

let button = null;
let panel = null;

function currentPath() {
  return `${window.location.pathname}${window.location.search}`;
}

function showSignedOut() {
  button?.remove();
  panel?.remove();
  button = null;
  panel = null;
  if (footerLine) {
    footerLine.innerHTML = organizerFooterHtml(currentPath());
    footerLine.hidden = false;
  }
}

function showSignedIn(me) {
  if (!actions) return;
  if (footerLine) footerLine.hidden = true;
  button?.remove();
  panel?.remove();
  const wrap = document.createElement("div");
  wrap.className = "account";
  wrap.innerHTML = `<button type="button" class="btn account-btn" aria-expanded="false" aria-controls="account-panel"><span class="account-label">${escapeHtml(accountLabel(me))}</span><span class="account-caret" aria-hidden="true"></span></button>${accountPanelHtml(me)}`;
  actions.append(wrap);
  button = wrap.querySelector(".account-btn");
  panel = wrap.querySelector(".account-panel");
  button.addEventListener("click", () => setOpen(button.getAttribute("aria-expanded") !== "true"));
  panel.addEventListener("click", onPanelClick);
  wrap.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && isOpen()) {
      setOpen(false);
      button.focus();
    }
  });
  wrap.addEventListener("focusout", (e) => {
    if (isOpen() && !wrap.contains(e.relatedTarget)) setOpen(false);
  });
}

const isOpen = () => button?.getAttribute("aria-expanded") === "true";

function setOpen(open) {
  if (!button) return;
  button.setAttribute("aria-expanded", String(open));
  panel.hidden = !open;
}

document.addEventListener("click", (e) => {
  if (isOpen() && !e.target.closest(".account")) setOpen(false);
});

async function onPanelClick(e) {
  const item = e.target.closest("[data-account]");
  if (!item || item.disabled) return;
  const everywhere = item.dataset.account === "sign-out-all";
  for (const el of panel.querySelectorAll("[data-account]")) el.disabled = true;
  item.setAttribute("aria-busy", "true");
  const result = everywhere ? await authApi.logoutAll() : await authApi.logout();
  if (result.ok || result.status === 401) {
    showSignedOut();
    say(everywhere ? "You're signed out on all devices." : "You're signed out.");
    document.getElementById("open-form")?.focus();
    return;
  }
  item.removeAttribute("aria-busy");
  for (const el of panel.querySelectorAll("[data-account]")) el.disabled = false;
  say("Couldn't sign out. Try again.", { error: true });
}

/** A short status line under the header ("You're signed in", "You're signed out"). */
function say(text, { error = false } = {}) {
  if (!note) return;
  note.dataset.kind = error ? "error" : "ok";
  note.innerHTML = `<span>${escapeHtml(text)}</span><button type="button" class="account-note-close" aria-label="Dismiss">×</button>`;
  note.hidden = false;
}

note?.addEventListener("click", (e) => {
  if (e.target.closest(".account-note-close")) {
    note.hidden = true;
    note.textContent = "";
  }
});

async function start() {
  const me = await authApi.me();
  const state = meState(me);
  // Can't tell (503, offline): leave the page as served, with the plain footer links.
  if (state === "unknown") return;
  if (state === "out") return showSignedOut();
  showSignedIn(me.data);
  let justSignedIn = null;
  try {
    justSignedIn = window.sessionStorage.getItem(SIGNED_IN_NOTE_KEY);
    window.sessionStorage.removeItem(SIGNED_IN_NOTE_KEY);
  } catch {
    justSignedIn = null;
  }
  if (justSignedIn !== null) say(`You're signed in as ${me.data.user.email}.`);
}

start();
