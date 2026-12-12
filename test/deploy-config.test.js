import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseJsonc } from "./helpers/jsonc.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

const config = parseJsonc(readFileSync(path.join(root, "wrangler.jsonc"), "utf8"));
const workflow = readFileSync(path.join(root, ".github", "workflows", "deploy.yml"), "utf8");

describe("wrangler.jsonc environments", () => {
  for (const name of ["staging", "production"]) {
    it(`${name} repeats every non-inherited setting it needs`, () => {
      const env = config.env?.[name];
      assert.ok(env, `env.${name} exists`);
      assert.ok(env.name && env.name !== config.name, "never deploys over the legacy Worker name");
      assert.ok(String(env.vars?.ALLOWED_ORIGINS ?? "").trim(), `${name}.vars.ALLOWED_ORIGINS`);
      assert.equal(env.assets?.directory, "./public", "serves the site");
      for (const origin of env.vars.ALLOWED_ORIGINS.split(",")) {
        assert.match(origin.trim(), /^https:\/\/[^/]+$/, "https origins only, no localhost, no path");
      }
    });
  }

  it("production has the GitHub repo vars it needs to open review issues", () => {
    assert.equal(config.env.production.vars.GITHUB_OWNER, "brennankreiman");
    assert.equal(config.env.production.vars.GITHUB_REPO, "boardpost");
  });

  it("production requires GITHUB_TOKEN; staging does not (submissions 503 until Phase 1)", () => {
    assert.ok(config.env.production.secrets?.required?.includes("GITHUB_TOKEN"));
    assert.equal(config.env.staging.secrets?.required?.includes("GITHUB_TOKEN") ?? false, false);
  });

  it("staging never opens issues in the production repo the review bots watch", () => {
    // Empty repo vars: even with a token set by mistake, issue creation fails closed.
    assert.equal(config.env.staging.vars.GITHUB_OWNER, "");
    assert.equal(config.env.staging.vars.GITHUB_REPO, "");
  });
});

describe("deploy workflow", () => {
  it("only deploys named envs, never the top-level legacy Worker", () => {
    const deploys = workflow.split("\n").filter((line) => /wrangler deploy/.test(line) && !/^\s*#/.test(line));
    assert.ok(deploys.length >= 2);
    for (const line of deploys) {
      assert.match(line, /wrangler deploy --env (staging|production)\s*$/, line);
    }
  });

  it("is off until the product owner enables it", () => {
    for (const job of ["test", "staging", "production"]) {
      const block = workflow.split(new RegExp(`^  ${job}:$`, "m"))[1]?.split(/^  \w+:$/m)[0] ?? "";
      assert.match(block, /vars\.DEPLOY_ENABLED == 'true'/, job);
    }
  });

  it("promotes production only by manual dispatch behind the production environment", () => {
    const production = workflow.split(/^  production:$/m)[1] ?? "";
    assert.match(production, /github\.event_name == 'workflow_dispatch'/);
    assert.match(production, /environment:\s*\n\s*name: production/);
    assert.match(production, /needs: test/);
  });
});
