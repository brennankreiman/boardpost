/**
 * The confirm page the emailed link opens (/auth/verify#t=<token>). Loading it uses nothing up:
 * the token is read from the fragment (on load, and again if a link is pasted into this tab), taken
 * out of the address bar, and POSTed only when the person presses Sign in.
 */

import { authApi } from "./auth-api.js";
import { NEXT_KEY, SIGNED_IN_NOTE_KEY, readNext, tokenFromHash, verifyFailure } from "./auth-view.js";

const $ = (id) => document.getElementById(id);
const title = $("verify-title");
const text = $("verify-text");
const banner = $("verify-banner");
const button = $("verify-submit");
const newLink = $("verify-new");
const fine = $("verify-fine");

const initial = { title: title.textContent, text: text.textContent, button: button.textContent };
let token = null;

// Read the token from the fragment and keep it out of the address bar, history and anything
// copied from the page. Runs on load and again if a link is pasted into this open tab (a
// same-page fragment change doesn't reload it).
function takeToken() {
  const fromHash = tokenFromHash(window.location.hash);
  if (window.location.hash) window.history.replaceState(null, "", window.location.pathname + window.location.search);
  if (fromHash) {
    token = fromHash;
    if (!button.hasAttribute("aria-busy")) showReady();
  } else if (!token) {
    showFailure({ title: "This link isn't complete", text: "Open the link straight from the email, or request a new one.", retry: false, newLink: true });
  }
}

function showReady() {
  title.textContent = initial.title;
  text.textContent = initial.text;
  button.textContent = initial.button;
  button.hidden = false;
  button.disabled = false;
  newLink.hidden = true;
  fine.hidden = false;
  setBanner("");
}

function showFailure({ title: heading, text: body, retry, newLink: offerNew }) {
  title.textContent = heading;
  text.textContent = body;
  button.hidden = !retry;
  button.disabled = false;
  button.textContent = "Try again";
  newLink.hidden = !offerNew;
  fine.hidden = true;
  setBanner("");
  title.focus();
}

function setBanner(value) {
  banner.textContent = value;
  banner.hidden = !value;
}

button.addEventListener("click", async () => {
  if (!token || button.disabled) return;
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  const result = await authApi.verify(token);
  button.removeAttribute("aria-busy");
  if (result.ok) {
    let next = "/";
    try {
      next = readNext(window.localStorage.getItem(NEXT_KEY));
      window.localStorage.removeItem(NEXT_KEY);
      window.sessionStorage.setItem(SIGNED_IN_NOTE_KEY, result.data?.user?.email ?? "");
    } catch {
      // storage off: go to the board without the note
    }
    title.textContent = "You're signed in";
    text.textContent = "Taking you back…";
    button.hidden = true;
    fine.hidden = true;
    window.location.replace(next);
    return;
  }
  showFailure(verifyFailure(result));
});

takeToken();
window.addEventListener("hashchange", takeToken);
