/**
 * Sending email from the Worker (Phase 3, slice 1): sign-in links now, invites later.
 *
 * Config (wrangler.jsonc vars, plus one secret):
 *   EMAIL_MODE      Required, and set explicitly in every wrangler.jsonc scope (local dev
 *                   included). capture (dev and staging): the message is written to D1
 *                   email_outbox instead of sent. Unset or blank fails with email_unconfigured:
 *                   there is no default, so no env can fall into a mode by accident. send (production only): sent through the
 *                   provider. off: nothing is sent or written (a kill switch; sends fail with
 *                   email_off). Any other value fails with email_unconfigured.
 *   EMAIL_PROVIDER  resend (default) or postmark. One adapter module each (./providers.js).
 *   EMAIL_FROM      optional override of the sender, DEFAULT_EMAIL_FROM (kept in code: wrangler.jsonc
 *                   vars hold no email addresses).
 *   EMAIL_API_KEY   Worker secret, the provider's key. Needed only in send mode.
 *
 * Fails closed: sendEmail throws EmailError, never sends half-configured. Codes:
 *   email_unconfigured  mode, provider, sender or key missing or wrong (or the provider refused the key)
 *   email_off           EMAIL_MODE=off
 *   email_invalid       the message itself is malformed (a bug in the caller)
 *   email_rejected      the provider refused the message (e.g. an unverified sender domain)
 *   email_unavailable   timeout, network error, rate limit or daily quota (Resend's free plan
 *                       allows 100 a day), or a provider 5xx: try again later
 * Logs carry the tag, mode, provider and message id, never the recipient, subject or body.
 */

import { normalizeEmail } from "../auth/identity.js";
import { PROVIDERS } from "./providers.js";

export const EMAIL_MODES = Object.freeze(["capture", "send", "off"]);
export const DEFAULT_EMAIL_PROVIDER = "resend";
export const DEFAULT_EMAIL_FROM = "boardpost <login@boardpost.app>";
export const EMAIL_TIMEOUT_MS = 5000;
export const MAX_SUBJECT_CHARS = 200;
const TAG = /^[a-z][a-z0-9_]{0,39}$/;
// "name <local@domain>" or "<local@domain>"; the name can't hold <, >, quotes or line breaks.
const FROM = /^(?:([^<>"\r\n]{1,80}) )?<([^<>\s]+)>$/;

export class EmailError extends Error {
  /** @param {string} code  @param {string} message  @param {{ status?: number }} [detail] */
  constructor(code, message, { status } = {}) {
    super(message);
    this.name = "EmailError";
    this.code = code;
    if (status !== undefined) this.status = status;
  }
}

/** The env's EMAIL_MODE, trimmed ("" when unset). sendEmail refuses "" and unknown values. */
export function emailMode(env) {
  return String(env?.EMAIL_MODE ?? "").trim();
}

/**
 * Sends (or captures) one message to one recipient. The recipient is a structured field, never
 * part of a header string.
 * @param {object} env
 * @param {{ to: string, subject: string, text: string, html?: string, tag: string }} message
 * @param {{ fetch?: typeof fetch, now?: Date }} [options]
 * @returns {Promise<{ mode: "capture" | "send", id: string }>}
 */
export async function sendEmail(env, message, { fetch = globalThis.fetch, now = new Date() } = {}) {
  const clean = checkMessage(message);
  const mode = emailMode(env);
  if (!mode) throw new EmailError("email_unconfigured", "EMAIL_MODE is not set.");
  if (!EMAIL_MODES.includes(mode)) throw new EmailError("email_unconfigured", `EMAIL_MODE must be one of: ${EMAIL_MODES.join(", ")}.`);
  if (mode === "off") throw new EmailError("email_off", "Email is turned off (EMAIL_MODE=off).");

  if (mode === "capture") {
    if (!env?.DB) throw new EmailError("email_unconfigured", "Capture mode needs the DB binding.");
    const row = await env.DB
      .prepare("INSERT INTO email_outbox (to_email, subject, text_body, html_body, tag, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id")
      .bind(clean.to, clean.subject, clean.text, clean.html ?? null, clean.tag, now.toISOString())
      .first();
    const id = `outbox:${row.id}`;
    log({ mode, tag: clean.tag, id });
    return { mode, id };
  }

  const providerName = String(env?.EMAIL_PROVIDER ?? "").trim() || DEFAULT_EMAIL_PROVIDER;
  const provider = Object.hasOwn(PROVIDERS, providerName) ? PROVIDERS[providerName] : null;
  if (!provider) throw new EmailError("email_unconfigured", `EMAIL_PROVIDER must be one of: ${Object.keys(PROVIDERS).join(", ")}.`);
  const from = String(env?.EMAIL_FROM ?? "").trim() || DEFAULT_EMAIL_FROM;
  if (!FROM.test(from)) throw new EmailError("email_unconfigured", 'EMAIL_FROM must look like "name <address>".');
  const apiKey = String(env?.EMAIL_API_KEY ?? "").trim();
  if (!apiKey) throw new EmailError("email_unconfigured", "EMAIL_API_KEY is not set.");

  let response;
  try {
    response = await fetch(provider.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", ...provider.headers(apiKey) },
      body: JSON.stringify(provider.body({ ...clean, from })),
      signal: AbortSignal.timeout(EMAIL_TIMEOUT_MS),
    });
  } catch (err) {
    const timedOut = err?.name === "TimeoutError" || err?.name === "AbortError";
    log({ mode, provider: providerName, tag: clean.tag, outcome: timedOut ? "timeout" : "network_error" }, "error");
    throw new EmailError("email_unavailable", timedOut ? "The email provider didn't answer in time." : "The email provider couldn't be reached.");
  }

  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const code = failureCode(response.status);
    log({ mode, provider: providerName, tag: clean.tag, outcome: code, status: response.status }, "error");
    throw new EmailError(code, `The email provider answered ${response.status}.`, { status: response.status });
  }
  const id = provider.messageId(payload);
  if (typeof id !== "string" || !id) {
    log({ mode, provider: providerName, tag: clean.tag, outcome: "no_message_id" }, "error");
    throw new EmailError("email_unavailable", "The email provider's answer had no message id.");
  }
  log({ mode, provider: providerName, tag: clean.tag, id });
  return { mode, id };
}

function failureCode(status) {
  if (status === 401 || status === 403) return "email_unconfigured"; // the key is wrong or revoked
  if (status === 429 || status >= 500) return "email_unavailable"; // rate limit, daily quota, outage
  return "email_rejected";
}

function checkMessage(message) {
  const to = normalizeEmail(message?.to);
  if (!to) throw new EmailError("email_invalid", "to must be one plain email address.");
  const subject = typeof message.subject === "string" ? message.subject.trim() : "";
  if (!subject || subject.length > MAX_SUBJECT_CHARS || /[\r\n]/.test(subject)) {
    throw new EmailError("email_invalid", `subject must be 1 to ${MAX_SUBJECT_CHARS} characters on one line.`);
  }
  if (typeof message.text !== "string" || !message.text.trim()) throw new EmailError("email_invalid", "text is required.");
  if (message.html !== undefined && typeof message.html !== "string") throw new EmailError("email_invalid", "html must be a string.");
  if (typeof message.tag !== "string" || !TAG.test(message.tag)) throw new EmailError("email_invalid", "tag must be a short lowercase name.");
  return { to, subject, text: message.text, html: message.html, tag: message.tag };
}

function log(fields, level = "log") {
  console[level](JSON.stringify({ message: "email", ...fields }));
}
