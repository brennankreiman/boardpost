/**
 * Email text. Lowercase brand ("boardpost"). Plain text first; the HTML is the same words with a
 * button, and every value in it is escaped.
 */

import { MAGIC_LINK_TTL_MS } from "../auth/magic-link.js";

const escapeHtml = (value) =>
  String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");

/**
 * The sign-in email for `link` (the https URL of the confirm page, token in the fragment; plain
 * http only for local dev on localhost).
 * @returns {{ subject: string, text: string, html: string, tag: "sign_in" }}
 */
export function signInEmail({ link }) {
  if (typeof link !== "string" || !/^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/)/.test(link)) {
    throw new Error("signInEmail needs an https link (http only for localhost)");
  }
  const minutes = Math.round(MAGIC_LINK_TTL_MS / 60000);
  const subject = "Your boardpost sign-in link";
  const text = [
    "Sign in to boardpost with this link:",
    "",
    link,
    "",
    `It works once and runs out in ${minutes} minutes.`,
    "If you didn't ask to sign in, you can ignore this email.",
    "",
    "boardpost",
  ].join("\n");
  const html = [
    "<!doctype html>",
    '<html lang="en"><body style="font-family: system-ui, sans-serif; color: #1b1b1b; line-height: 1.5;">',
    "<p>Sign in to boardpost with this link:</p>",
    `<p><a href="${escapeHtml(link)}" style="display: inline-block; padding: 10px 16px; background: #1b1b1b; color: #ffffff; text-decoration: none; border-radius: 6px;">Sign in</a></p>`,
    `<p style="font-size: 14px;">Or paste this into your browser:<br>${escapeHtml(link)}</p>`,
    `<p style="font-size: 14px;">It works once and runs out in ${minutes} minutes. If you didn't ask to sign in, you can ignore this email.</p>`,
    "<p>boardpost</p>",
    "</body></html>",
  ].join("\n");
  return { subject, text, html, tag: "sign_in" };
}
