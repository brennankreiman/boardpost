import { handleAdmin } from "./admin/index.js";
import { edgeCached } from "./edge-cache.js";
import { internalErrorResponse } from "./errors.js";
import { handleEvents } from "./events.js";
import { handleBoardPage, handleRobots, handleSitemap } from "./meta.js";
import { handleModeration } from "./moderation/index.js";
import { routeRequest } from "./router.js";
import { withSecurityHeaders } from "./security-headers.js";
import { exportToR2, pruneIdempotencyKeys } from "./nightly.js";
import { pruneAuth } from "./auth/prune.js";
import { handleAuth } from "./auth/routes.js";
import { handleSubmission, retryGithubIssues } from "./submissions.js";

export default {
  async fetch(request, env, ctx) {
    let response;
    try {
      response = await routeRequest(request, env, {
        submissions: (req, workerEnv) => handleRequest(req, workerEnv),
        // Public reads are edge-cached for their s-maxage (worker/edge-cache.js).
        events: (req, workerEnv) => edgeCached(req, ctx, () => handleEvents(req, workerEnv)),
        moderation: (req, workerEnv) => handleModeration(req, workerEnv),
        // Cloudflare Access; never edge-cached, always no-store (worker/admin/index.js).
        admin: (req, workerEnv) => handleAdmin(req, workerEnv),
        // Organizer sign-in; never edge-cached, always no-store (worker/auth/routes.js).
        auth: (req, workerEnv) => handleAuth(req, workerEnv),
        page: (req, workerEnv) => handleBoardPage(req, workerEnv),
        robots: (req) => handleRobots(req),
        sitemap: (req, workerEnv) => handleSitemap(req, workerEnv),
      });
    } catch (err) {
      // Never Cloudflare's 1101 page: JSON 500 on /api, the site's error page elsewhere.
      response = internalErrorResponse(request, err);
    }
    // public/_headers covers static assets only; everything the Worker returns, error responses
    // included, gets the same set.
    return withSecurityHeaders(response);
  },

  // Nightly cron (wrangler.jsonc triggers): reopen review issues GitHub refused at submit time,
  // back the published events up to R2, and prune old idempotency and sign-in records.
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(runNightly(env));
  },
};

/** POST /api/submissions. `githubFetch` is injectable for tests. */
export async function handleRequest(request, env, githubFetch = fetch) {
  return handleSubmission(request, env, { githubFetch });
}

/**
 * The nightly jobs. Each runs on its own, so one failing never stops the others; a failure is
 * logged, and the run rejects at the end so the cron invocation shows as failed.
 */
export async function runNightly(env, { now = new Date(), githubFetch = fetch } = {}) {
  const jobs = {
    githubIssueRetry: () => retryGithubIssues(env, { now, githubFetch }),
    r2Export: () => exportToR2(env, { now }),
    idempotencyPrune: () => pruneIdempotencyKeys(env, { now }),
    authPrune: () => pruneAuth(env, { now }),
  };
  const names = Object.keys(jobs);
  const settled = await Promise.allSettled(names.map((name) => jobs[name]()));
  const report = {};
  const failed = [];
  settled.forEach((outcome, i) => {
    if (outcome.status === "fulfilled") {
      report[names[i]] = outcome.value;
    } else {
      failed.push(names[i]);
      report[names[i]] = { error: outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason) };
    }
  });
  console.log(JSON.stringify({ message: "nightly jobs", ...report }));
  if (failed.length) throw new Error(`nightly jobs failed: ${failed.join(", ")}`);
  return report;
}
