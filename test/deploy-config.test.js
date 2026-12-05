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
      for (const key of ["GITHUB_OWNER", "GITHUB_REPO", "ALLOWED_ORIGINS"]) {
        assert.ok(String(env.vars?.[key] ?? "").trim(), `${name}.vars.${key}`);
      }
      assert.equal(env.assets?.directory, "./public", "serves the site");
      for (const origin of env.vars.ALLOWED_ORIGINS.split(",")) {
        assert.match(origin.trim(), /^https:\/\/[^/]+$/, "https origins only, no localhost, no path");
      }
    });
  }

  it("production requires GITHUB_TOKEN; staging does not under D20(b)", () => {
    assert.ok(config.env.production.secrets?.required?.includes("GITHUB_TOKEN"));
    assert.equal(config.env.staging.secrets?.required?.includes("GITHUB_TOKEN") ?? false, false);
  });

  it("staging never opens issues in the production repo the review bots watch", () => {
    const staging = config.env.staging.vars;
    const production = config.env.production.vars;
    assert.notEqual(
      `${staging.GITHUB_OWNER}/${staging.GITHUB_REPO}`,
      `${production.GITHUB_OWNER}/${production.GITHUB_REPO}`
    );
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
