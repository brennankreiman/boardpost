/**
 * Email text. Lowercase brand ("boardpost"). Plain text first; the HTML is the same words with the
 * wordmark and a button, and every value in it is escaped.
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
  const origin = new URL(link).origin;
  // The wordmark is a versioned, never-changing PNG (public/img), so mail clients may cache it.
  // With images off, the alt text still reads "boardpost".
  const wordmark = `${origin}/img/wordmark-email.v1.png`;
  const subject = "Your boardpost sign-in link";
  const text = [
    "Sign in to boardpost",
    "",
    `Open this link to sign in. It works once, for the next ${minutes} minutes:`,
    link,
    "",
    "Didn't ask for this? Ignore this email; nobody can sign in without the link.",
    "",
    `boardpost · ${new URL(link).host}`,
  ].join("\n");
  const small = "margin: 0 0 14px; font-size: 13px; color: #6b655a;";
  const html = [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Sign in to boardpost</title></head>',
    '<body style="margin: 0; padding: 24px 16px; background: #f4f1ea; font-family: -apple-system, BlinkMacSystemFont, \'Segoe UI\', Roboto, Helvetica, Arial, sans-serif; color: #1c1a16; line-height: 1.5;">',
    '<div style="max-width: 520px; margin: 0 auto; padding: 28px; background: #ffffff; border: 1px solid #e3ddd0; border-radius: 12px;">',
    `<p style="margin: 0 0 20px;"><img src="${escapeHtml(wordmark)}" width="150" height="24" alt="boardpost" style="display: block; border: 0; width: 150px; height: 24px;"></p>`,
    `<p style="margin: 0 0 14px; font-size: 15px;">Tap the button to sign in. The link works once, for the next ${minutes} minutes.</p>`,
    `<p style="margin: 0 0 14px;"><a href="${escapeHtml(link)}" style="display: inline-block; padding: 12px 22px; background: #1f2a18; color: #ffffff; font-weight: 700; font-size: 15px; text-decoration: none; border-radius: 999px;">Sign in</a></p>`,
    `<p style="${small} word-break: break-all;">Or paste this into your browser:<br>${escapeHtml(link)}</p>`,
    `<p style="${small}">Didn't ask for this? Ignore this email; nobody can sign in without the link.</p>`,
    "</div>",
    "</body></html>",
  ].join("\n");
  return { subject, text, html, tag: "sign_in" };
}
