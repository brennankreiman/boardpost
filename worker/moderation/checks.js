/**
 * Moderation body rules (docs/api/openapi.yaml, D-3 items 4–6, 13, 20).
 *
 * bodyProblem: request-shape checks (step 2 of the fixed order). Returns
 *   { status: 400, code: "invalid_body" } or { status: 428, code: "revision_required" } or null.
 * evidenceProblem / exactSetProblem: the 422 checks (step 9).
 */

export const MAX_EVIDENCE_PAGES = 5;
export const MAX_EVIDENCE_PAGE_CHARS = 64000;
export const REJECT_REASON_CODES = Object.freeze([
  "spam",
  "off_topic",
  "profanity",
  "inappropriate",
  "duplicate",
  "other",
  "not_cycling",
]);
/** The codes a new caller should offer: everything but the deprecated `not_cycling` alias. */
export const CURRENT_REJECT_REASON_CODES = Object.freeze(REJECT_REASON_CODES.filter((code) => code !== "not_cycling"));
export const LIB_SHA = /^[0-9a-f]{7,40}$/;

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isText = (value, max) => typeof value === "string" && value.trim().length >= 1 && value.trim().length <= max;
const CHECK_RESULTS = new Set(["pass", "fail", "unknown"]);

function invalid(message) {
  return { status: 400, code: "invalid_body", message };
}

/** Step 2 after the size and key checks: malformed body, missing actor, then 428. */
export function bodyProblem(action, body) {
  if (!isObject(body)) return invalid("The body must be a JSON object.");
  if (!isObject(body.actor)) return invalid("actor is required.");
  if (typeof body.actor.version !== "string" || !body.actor.version.trim() || body.actor.version.length > 80) {
    return invalid("actor.version must be a string of 1 to 80 characters.");
  }
  if (body.expectedRevision === undefined || body.expectedRevision === null) {
    return { status: 428, code: "revision_required", message: "expectedRevision is required." };
  }
  if (!Number.isInteger(body.expectedRevision) || body.expectedRevision < 1) {
    return invalid("expectedRevision must be a positive integer.");
  }
  if (body.libSha !== undefined && (typeof body.libSha !== "string" || !LIB_SHA.test(body.libSha))) {
    return invalid("libSha must be a 7 to 40 character lowercase hex commit.");
  }
  // Fields an action does not take are extra fields and are ignored (contract section 4):
  // criteriaVersion on unpublish, reasons and evidence on flag and unpublish.
  const takesChecks = action === "publish" || action === "reject";
  if (action !== "unpublish" && body.criteriaVersion !== undefined && !isText(body.criteriaVersion, 80)) {
    return invalid("criteriaVersion must be a string of 1 to 80 characters.");
  }
  if (takesChecks && body.reasons !== undefined) {
    if (!Array.isArray(body.reasons)) return invalid("reasons must be an array.");
    for (const reason of body.reasons) {
      if (!isObject(reason) || typeof reason.code !== "string" || !reason.code || !CHECK_RESULTS.has(reason.result)) {
        return invalid("Each reason needs a code and a result of pass, fail, or unknown.");
      }
      if (reason.detail !== undefined && (typeof reason.detail !== "string" || reason.detail.length > 2000)) {
        return invalid("reason.detail must be a string of at most 2000 characters.");
      }
    }
  }
  if (takesChecks && body.evidence !== undefined) {
    const problem = evidenceShapeProblem(body.evidence);
    if (problem) return problem;
  }

  switch (action) {
    case "publish":
      if (body.decision !== "auto_post" && body.decision !== "approve") {
        return invalid("decision must be auto_post or approve.");
      }
      return null;
    case "reject": {
      const codes = body.reasonCodes;
      if (!Array.isArray(codes) || codes.length === 0 || codes.some((code) => !REJECT_REASON_CODES.includes(code))) {
        return invalid(`reasonCodes must be a non-empty list of: ${REJECT_REASON_CODES.join(", ")}.`);
      }
      if (new Set(codes).size !== codes.length) return invalid("reasonCodes must not repeat.");
      if (!isText(body.publicSummary, 280)) return invalid("publicSummary must be 1 to 280 characters.");
      return null;
    }
    case "flag":
      if (body.decision !== "human_review" && body.decision !== "would_auto_post") {
        return invalid("decision must be human_review or would_auto_post.");
      }
      if (!isText(body.criteriaVersion, 80)) return invalid("criteriaVersion is required.");
      if (!isObject(body.payload)) return invalid("payload must be an object.");
      if (body.payload.evidence !== undefined) return evidenceShapeProblem(body.payload.evidence);
      return null;
    case "unpublish":
      if (!isText(body.publicSummary, 280)) return invalid("publicSummary must be 1 to 280 characters.");
      return null;
    default:
      return invalid("Unknown action.");
  }
}

function evidenceShapeProblem(evidence) {
  if (!isObject(evidence)) return invalid("evidence must be an object.");
  if (evidence.pages !== undefined) {
    if (!Array.isArray(evidence.pages)) return invalid("evidence.pages must be an array.");
    for (const page of evidence.pages) {
      if (!isObject(page)) return invalid("Each evidence page must be an object.");
      if (page.text !== undefined && typeof page.text !== "string") return invalid("evidence page text must be a string.");
    }
  }
  return null;
}

/** 422 evidence_too_large: more than 5 pages, or a page over 64,000 characters. */
export function evidenceProblem(action, body) {
  const evidence = action === "flag" ? body.payload?.evidence : action === "publish" || action === "reject" ? body.evidence : undefined;
  const pages = evidence?.pages;
  if (!Array.isArray(pages)) return null;
  if (pages.length > MAX_EVIDENCE_PAGES) {
    return { code: "evidence_too_large", message: `At most ${MAX_EVIDENCE_PAGES} evidence pages.` };
  }
  if (pages.some((page) => typeof page?.text === "string" && page.text.length > MAX_EVIDENCE_PAGE_CHARS)) {
    return { code: "evidence_too_large", message: `Evidence page text must be at most ${MAX_EVIDENCE_PAGE_CHARS} characters.` };
  }
  return null;
}

/**
 * The exact-set rule for a bot publish (D-3 item 4). `registry` maps criteriaVersion to the
 * required check codes. Returns { code, message, detail? } or null when every check passes.
 */
export function exactSetProblem(body, registry) {
  const reasons = Array.isArray(body.reasons) ? body.reasons : [];
  if (reasons.length === 0) return { code: "checks_empty", message: "reasons must list every required check." };

  const version = body.criteriaVersion;
  const required = typeof version === "string" && Object.hasOwn(registry, version) ? registry[version] : null;
  if (!Array.isArray(required)) return { code: "criteria_unknown", message: "criteriaVersion is not in the registry." };

  const codes = reasons.map((reason) => reason.code);
  const duplicated = codes.filter((code, index) => codes.indexOf(code) !== index);
  if (duplicated.length) {
    return { code: "checks_duplicate", message: "A check code is listed more than once.", detail: { codes: [...new Set(duplicated)] } };
  }
  const unknown = codes.filter((code) => !required.includes(code));
  if (unknown.length) return { code: "checks_unknown_code", message: "A check code is not in this criteria version.", detail: { codes: unknown } };
  const missing = required.filter((code) => !codes.includes(code));
  if (missing.length) return { code: "checks_missing", message: "A required check is missing.", detail: { codes: missing } };
  const failed = reasons.filter((reason) => reason.result !== "pass").map((reason) => reason.code);
  if (failed.length) return { code: "checks_failed", message: "Every check must pass.", detail: { codes: failed } };
  return null;
}

/** Reject reason codes as stored: `not_cycling` becomes `off_topic` (decision D), without repeats. */
export function storedReasonCodes(codes) {
  return [...new Set(codes.map((code) => (code === "not_cycling" ? "off_topic" : code)))];
}
