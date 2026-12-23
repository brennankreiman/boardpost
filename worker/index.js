import { handleEvents } from "./events.js";
import { handleModeration } from "./moderation/index.js";
import { routeRequest } from "./router.js";
import { handleSubmission, retryGithubIssues } from "./submissions.js";

export default {
  async fetch(request, env) {
    // With no ASSETS binding (the legacy top-level Worker), routeRequest sends every request to
    // the submission handler, exactly as before.
    return routeRequest(request, env, {
      submissions: (req, workerEnv) => handleRequest(req, workerEnv),
      events: (req, workerEnv) => handleEvents(req, workerEnv),
      moderation: (req, workerEnv) => handleModeration(req, workerEnv),
    });
  },

  // Nightly cron (wrangler.jsonc triggers): reopen review issues that GitHub refused at submit
  // time. P1-API-5 adds the R2 export and the idempotency prune to this same trigger.
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(retryGithubIssues(env));
  },
};

/** POST /api/submissions. `githubFetch` is injectable for tests. */
export async function handleRequest(request, env, githubFetch = fetch) {
  return handleSubmission(request, env, { githubFetch });
}
