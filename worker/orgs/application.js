/**
 * The organizer application form's rules (POST /api/org/apply). Pure: no D1, no fetch.
 *
 * kind "org" is a named organization: name and website are required. kind "solo" is "Just me":
 * no public name (a name sent anyway is ignored, as the form hides it) and the website is
 * optional. Lengths count characters (code points), as SQLite's length() does, and match
 * migrations/0006 and 0008.
 */

import { normalizeEmail } from "../auth/identity.js";

export const APPLICATION_LIMITS = Object.freeze({
  name: 120,
  website: 500,
  sanctioningBody: 120,
  sanctioningId: 80,
  note: 600,
});

export const APPLICATION_KINDS = Object.freeze(["org", "solo"]);

// One-line fields take no control characters at all; the note may have newlines and tabs.
const CONTROL = /[\u0000-\u001f\u007f]/;
const NOTE_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

const chars = (text) => [...text].length;

/**
 * @param {Record<string, unknown>} body the request's JSON object
 * @returns {{ value: {
 *   solo: boolean, name: string | null, website: string | null, contactEmail: string,
 *   sanctioningBody: string | null, sanctioningId: string | null, note: string | null,
 * } } | { fields: Record<string, string> }}
 */
export function readApplication(body) {
  const fields = {};
  const kind = body?.kind;
  if (!APPLICATION_KINDS.includes(kind)) fields.kind = "Choose an organization or Just me.";
  const solo = kind === "solo";

  const name = solo ? { value: null } : text(body?.name, "name", { required: true, message: "Enter the organization's name." });
  const website = websiteField(body?.website, { required: kind === "org" });
  const sanctioningBody = text(body?.sanctioningBody, "sanctioningBody");
  const sanctioningId = text(body?.sanctioningId, "sanctioningId");
  const note = text(body?.note, "note", { multiline: true });

  const contactEmail = emailField(body?.contactEmail);

  // In form order, so the first is the one the form focuses (and the error's message).
  for (const [key, result] of Object.entries({ name, website, contactEmail, sanctioningBody, sanctioningId, note })) {
    if (result.error) fields[key] = result.error;
  }
  if (Object.keys(fields).length) return { fields };
  return {
    value: {
      solo,
      name: name.value,
      website: website.value,
      contactEmail: contactEmail.value,
      sanctioningBody: sanctioningBody.value,
      sanctioningId: sanctioningId.value,
      note: note.value,
    },
  };
}

function emailField(raw) {
  if (raw === undefined || raw === null || (typeof raw === "string" && !raw.trim())) return { error: "Enter a contact email." };
  const value = normalizeEmail(raw);
  return value ? { value } : { error: "Enter a valid email address." };
}

/** A trimmed optional string; blank is null. */
function text(raw, key, { required = false, multiline = false, message = "This field is required." } = {}) {
  if (raw === undefined || raw === null) return required ? { error: message } : { value: null };
  if (typeof raw !== "string") return { error: "Enter text." };
  const value = multiline ? raw.replace(/\r\n?/g, "\n").trim() : raw.trim();
  if (!value) return required ? { error: message } : { value: null };
  if ((multiline ? NOTE_CONTROL : CONTROL).test(value)) return { error: "Remove the special characters." };
  const max = APPLICATION_LIMITS[key];
  if (chars(value) > max) return { error: `Use at most ${max} characters.` };
  return { value };
}

/**
 * An http(s) address with a dotted host name. "example.org/path" gets https:// in front.
 * Stored as the URL parser writes it (lowercase host, a path of at least "/").
 */
function websiteField(raw, { required }) {
  const result = text(raw, "website", { required, message: "Enter the website." });
  if (result.error || result.value === null) return result;
  const candidate = /^[a-z][a-z0-9+.-]*:/i.test(result.value) ? result.value : `https://${result.value}`;
  let url;
  try {
    url = new URL(candidate);
  } catch {
    return { error: "Enter a web address, like https://example.org." };
  }
  const host = url.hostname;
  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username ||
    url.password ||
    !host.includes(".") ||
    host.startsWith(".") ||
    host.endsWith(".") ||
    /\s/.test(result.value)
  ) {
    return { error: "Enter a web address, like https://example.org." };
  }
  if (chars(url.href) > APPLICATION_LIMITS.website) return { error: `Use at most ${APPLICATION_LIMITS.website} characters.` };
  return { value: url.href };
}
