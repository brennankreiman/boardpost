/**
 * The confirm page the emailed link opens (/auth/verify#t=<token>). Loading it uses nothing up:
 * the token is read from the fragment, taken out of the address bar, and POSTed only when the
 * person presses Sign in.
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

const token = tokenFromHash(window.location.hash);
// Keep the token out of the address bar, history and anything copied from the page.
if (window.location.hash) window.history.replaceState(null, "", window.location.pathname + window.location.search);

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

if (!token) {
  showFailure({ title: "This link isn't complete", text: "Open the link straight from the email, or request a new one.", retry: false, newLink: true });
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
