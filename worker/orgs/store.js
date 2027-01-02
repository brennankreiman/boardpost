/**
 * Organizations in D1 (migrations/0006 and 0008): a user's org, and applying.
 *
 * One live membership per user for now, enforced here rather than by a UNIQUE constraint, so
 * several memberships stay possible later (GET /api/me would then need an org list). "Live"
 * means removed_at IS NULL.
 */

import { newId } from "../auth/tokens.js";

/** Every action org_log may record. The table has no CHECK on it (see 0008), so this is the list. */
export const ORG_LOG_ACTIONS = Object.freeze(["applied", "reapplied"]);

const MEMBERSHIP_SELECT =
  "SELECT o.id, o.name, o.solo, o.website, o.contact_email, o.sanctioning_body, o.sanctioning_id, " +
  "o.application_note, o.status, o.status_reason, o.reviewed_at, o.applied_at, o.created_at, o.revision, m.role " +
  "FROM organization_members m JOIN organizations o ON o.id = m.org_id " +
  "WHERE m.user_id = ? AND m.removed_at IS NULL ORDER BY m.invited_at, o.id LIMIT 1";

/** The user's live membership and its org, or null. */
export async function findUserOrg(db, userId) {
  return (await db.prepare(MEMBERSHIP_SELECT).bind(userId).first()) ?? null;
}

/** GET /api/me's org: just enough for the header and menu. */
export function orgSummary(row) {
  if (!row) return null;
  return { id: row.id, name: row.name, solo: row.solo === 1, role: row.role, status: row.status };
}

/**
 * GET /api/org's org: the application as sent, and where it stands. statusReason is the admin's
 * reason, shown for rejected and suspended orgs only.
 */
export function orgView(row) {
  if (!row) return null;
  const reasoned = row.status === "rejected" || row.status === "suspended";
  return {
    id: row.id,
    kind: row.solo === 1 ? "solo" : "org",
    name: row.name,
    solo: row.solo === 1,
    website: row.website,
    contactEmail: row.contact_email,
    sanctioningBody: row.sanctioning_body,
    sanctioningId: row.sanctioning_id,
    note: row.application_note,
    status: row.status,
    statusReason: reasoned ? row.status_reason ?? null : null,
    role: row.role,
    appliedAt: row.applied_at,
    reviewedAt: row.reviewed_at,
  };
}

/**
 * Applies for an org, or re-applies after a rejection (the same row goes back to "applied").
 *   { outcome: "applied" | "reapplied", org }   org is the findUserOrg row after the write
 *   { error: "already_member", org }           pending, approved or suspended: nothing to apply for
 *   { error: "not_owner", org }                only the owner re-applies for an org
 *   { error: "conflict" }                      the org changed while this ran; read it again
 * @param {object} application readApplication's value
 */
export async function applyForOrg(db, userId, application, { now }) {
  const current = await findUserOrg(db, userId);
  if (!current) return createOrg(db, userId, application, { now });
  if (current.status !== "rejected") return { error: "already_member", org: current };
  if (current.role !== "owner") return { error: "not_owner", org: current };
  return reapply(db, userId, current, application, { now });
}

async function createOrg(db, userId, a, { now }) {
  const stamp = now.toISOString();
  const orgId = newId("org");
  // Three statements, one transaction. The org is written only while the user has no live
  // membership, so two applies at once make one org; the later rows follow only if it was.
  const [org] = await db.batch([
    db
      .prepare(
        "INSERT INTO organizations (id, name, solo, website, contact_email, sanctioning_body, sanctioning_id, " +
          "application_note, status, applied_at, created_at, updated_at) " +
          "SELECT ?, ?, ?, ?, ?, ?, ?, ?, 'applied', ?, ?, ? " +
          "WHERE NOT EXISTS (SELECT 1 FROM organization_members WHERE user_id = ? AND removed_at IS NULL)"
      )
      .bind(orgId, a.name, a.solo ? 1 : 0, a.website, a.contactEmail, a.sanctioningBody, a.sanctioningId, a.note, stamp, stamp, stamp, userId),
    db
      .prepare(
        "INSERT INTO organization_members (org_id, user_id, role, invited_by, invited_at, accepted_at) " +
          "SELECT ?, ?, 'owner', NULL, ?, ? WHERE changes() = 1"
      )
      .bind(orgId, userId, stamp, stamp),
    logStatement(db, orgId, `user:${userId}`, "applied", snapshot(a), stamp, { guarded: true }),
  ]);
  if ((org?.meta?.changes ?? 0) !== 1) {
    const existing = await findUserOrg(db, userId);
    return existing ? { error: "already_member", org: existing } : { error: "conflict" };
  }
  return { outcome: "applied", org: await findUserOrg(db, userId) };
}

async function reapply(db, userId, current, a, { now }) {
  const stamp = now.toISOString();
  const [org] = await db.batch([
    db
      .prepare(
        "UPDATE organizations SET name = ?, solo = ?, website = ?, contact_email = ?, sanctioning_body = ?, " +
          "sanctioning_id = ?, application_note = ?, status = 'applied', status_reason = NULL, reviewed_by = NULL, " +
          "reviewed_at = NULL, applied_at = ?, updated_at = ?, revision = revision + 1 " +
          "WHERE id = ? AND status = 'rejected' AND revision = ? AND EXISTS (SELECT 1 FROM organization_members " +
          "WHERE org_id = organizations.id AND user_id = ? AND role = 'owner' AND removed_at IS NULL)"
      )
      .bind(a.name, a.solo ? 1 : 0, a.website, a.contactEmail, a.sanctioningBody, a.sanctioningId, a.note, stamp, stamp, current.id, current.revision, userId),
    logStatement(db, current.id, `user:${userId}`, "reapplied", snapshot(a), stamp, { guarded: true }),
  ]);
  if ((org?.meta?.changes ?? 0) !== 1) return { error: "conflict" };
  return { outcome: "reapplied", org: await findUserOrg(db, userId) };
}

/** An org_log insert. guarded: only when the batch's previous statement changed one row. */
export function logStatement(db, orgId, actor, action, detail, stamp, { guarded = false } = {}) {
  if (!ORG_LOG_ACTIONS.includes(action)) throw new Error(`Unknown org_log action: ${action}`);
  const sql =
    "INSERT INTO org_log (org_id, actor, action, detail_json, created_at) " +
    (guarded ? "SELECT ?, ?, ?, ?, ? WHERE changes() = 1" : "VALUES (?, ?, ?, ?, ?)");
  return db.prepare(sql).bind(orgId, actor, action, detail == null ? null : JSON.stringify(detail), stamp);
}

/** What was sent, as org_log keeps it (a re-application overwrites the org row). */
function snapshot(a) {
  return {
    kind: a.solo ? "solo" : "org",
    name: a.name,
    website: a.website,
    contactEmail: a.contactEmail,
    sanctioningBody: a.sanctioningBody,
    sanctioningId: a.sanctioningId,
    note: a.note,
  };
}
