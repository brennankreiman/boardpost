import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { unstable_readConfig, unstable_defaultWranglerConfig } from "wrangler";
import { parseJsonc } from "./helpers/jsonc.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

function listFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? listFiles(full) : [full];
  });
}

const config = parseJsonc(readFileSync(path.join(root, "wrangler.jsonc"), "utf8"));

// The top level is the local dev config; the named envs are what CI deploys. Every one serves the
// site: the router relies on ASSETS being bound everywhere (worker/router.js).
const assetEnvs = [["top level (dev)", config], ...Object.entries(config.env ?? {})];

describe("wrangler.jsonc top level (local dev, never deployed)", () => {
  it("is the boardpost-dev Worker with no named dev env", () => {
    assert.equal(config.name, "boardpost-dev");
    assert.equal(config.main, "worker/index.js");
    assert.deepEqual(Object.keys(config.env).sort(), ["production", "staging"]);
  });

  it("has no public host: no routes, no workers.dev, no preview URLs", () => {
    assert.equal(config.routes, undefined);
    assert.equal(config.route, undefined);
    assert.equal(config.workers_dev, false);
    assert.equal(config.preview_urls, false);
  });

  it("allows only the local wrangler dev origins", () => {
    assert.equal(config.vars.ALLOWED_ORIGINS, "http://localhost:8787,http://127.0.0.1:8787");
  });
});

// What CI deploys, as wrangler itself resolves it (top-level inheritance included). C1 moved the
// local dev config to the top level; this pins that staging and production did not change. Any
// intended change to a deployed env updates the pin here in the same PR.
describe("wrangler.jsonc deployed envs (resolved by wrangler)", () => {
  const shared = {
    main: "worker/index.js",
    compatibility_date: "2026-11-23",
    compatibility_flags: ["nodejs_compat"],
    workers_dev: false,
    preview_urls: false,
    observability: {
      enabled: true,
      logs: { enabled: true, head_sampling_rate: 1 },
      traces: { enabled: true, head_sampling_rate: 0.01 },
    },
    triggers: { crons: ["17 3 * * *"] },
    assets: {
      directory: "./public",
      binding: "ASSETS",
      // "/": share tags for /?event=<id>; robots.txt and sitemap.xml are generated (worker/meta.js).
      run_worker_first: ["/", "/robots.txt", "/sitemap.xml", "/api", "/api/*", "/admin*"],
      html_handling: "auto-trailing-slash",
      not_found_handling: "404-page",
    },
  };
  const limiter = (namespace_id, authNamespace) => [
    { name: "MODERATION_RATE_LIMITER", namespace_id, simple: { limit: 120, period: 60 } },
    { name: "AUTH_RATE_LIMITER", namespace_id: authNamespace, simple: { limit: 10, period: 60 } },
  ];
  const expected = {
    staging: {
      ...shared,
      name: "boardpost-staging",
      routes: [{ pattern: "staging.boardpost.app", custom_domain: true }],
      vars: {
        GITHUB_OWNER: "",
        GITHUB_REPO: "",
        ALLOWED_ORIGINS: "https://staging.boardpost.app",
        BOT_PUBLISH_ENABLED: "false",
        // Placeholders until the PO supplies the Access team domain and audience tag.
        ACCESS_TEAM_DOMAIN: "",
        ACCESS_AUD: "",
        // Staging captures sign-in emails to D1 and never sends.
        EMAIL_MODE: "capture",
        EMAIL_PROVIDER: "resend",
        // Staging: Cloudflare's always-pass Turnstile test keys (worker/auth/config.js).
        DEPLOY_ENV: "staging",
      },
      secrets: { required: [] },
      d1_databases: [
        {
          binding: "DB",
          database_name: "boardpost-staging",
          database_id: "24ea8dca-fae4-475b-8bd7-34ce7d8b3b80",
          migrations_dir: "migrations",
        },
      ],
      ratelimits: limiter("1002", "1012"),
      r2_buckets: [{ binding: "BACKUPS", bucket_name: "boardpost-backups-staging" }],
    },
    production: {
      ...shared,
      name: "boardpost-production",
      routes: [{ pattern: "boardpost.app", custom_domain: true }],
      vars: {
        GITHUB_OWNER: "brennankreiman",
        GITHUB_REPO: "boardpost",
        ALLOWED_ORIGINS: "https://boardpost.app",
        BOT_PUBLISH_ENABLED: "false",
        // Placeholders until the PO supplies the Access team domain and audience tag.
        ACCESS_TEAM_DOMAIN: "",
        ACCESS_AUD: "",
        // Only production sends. EMAIL_API_KEY and TURNSTILE_SECRET are secrets the PO sets,
        // not required, so sign-in fails closed until then.
        EMAIL_MODE: "send",
        EMAIL_PROVIDER: "resend",
        // Production refuses Turnstile test keys; the real site key goes here when the PO makes it.
        DEPLOY_ENV: "production",
        TURNSTILE_SITE_KEY: "",
      },
      secrets: { required: ["GITHUB_TOKEN"] },
      d1_databases: [
        {
          binding: "DB",
          database_name: "boardpost-production",
          database_id: "cd50a7da-1619-43eb-9847-6233bf471f85",
          migrations_dir: "migrations",
        },
      ],
      ratelimits: limiter("1003", "1013"),
      r2_buckets: [{ binding: "BACKUPS", bucket_name: "boardpost-backups-production" }],
    },
  };
  // Bookkeeping fields that describe the file, not the deployed Worker.
  const meta = new Set(["configPath", "userConfigPath", "topLevelName", "definedEnvironments", "targetEnvironment"]);

  for (const [name, want] of Object.entries(expected)) {
    it(`${name}: deploys exactly the pinned settings and nothing else`, () => {
      const resolved = unstable_readConfig({ config: path.join(root, "wrangler.jsonc"), env: name }, { hideWarnings: true });
      const got = {};
      for (const [key, value] of Object.entries(resolved)) {
        if (meta.has(key) || isDeepStrictEqual(value, unstable_defaultWranglerConfig[key])) continue;
        got[key] = key === "main" ? path.relative(root, value) : value;
      }
      assert.deepEqual(got, want);
    });
  }
});

describe("wrangler.jsonc static assets", () => {
  it("every config (top level, staging, production) binds ASSETS", () => {
    assert.deepEqual(assetEnvs.map(([name]) => name), ["top level (dev)", "staging", "production"]);
    for (const [name, env] of assetEnvs) assert.ok(env.assets, name);
  });

  for (const [name, env] of assetEnvs) {
    it(`${name}: serves public/ through the ASSETS binding`, () => {
      assert.equal(env.assets.directory, "./public");
      assert.equal(env.assets.binding, "ASSETS");
    });

    it(`${name}: runs the Worker first for /api/* so assets never shadow the API`, () => {
      assert.ok(Array.isArray(env.assets.run_worker_first));
      assert.ok(env.assets.run_worker_first.includes("/api/*"));
    });

    it(`${name}: serves public/404.html for asset misses outside /api`, () => {
      assert.equal(env.assets.not_found_handling, "404-page");
    });

    it(`${name}: runs the Worker for bare /api too, so it gets the JSON 404`, () => {
      assert.ok(env.assets.run_worker_first.includes("/api"));
    });

  }

  for (const [name, env] of Object.entries(config.env)) {
    it(`${name}: never reuses the local dev Worker name`, () => {
      assert.ok(env.name && env.name !== config.name);
    });
  }

  it("has no public/api folder that the Worker-first rule would hide", () => {
    assert.equal(existsSync(path.join(root, "public", "api")), false);
  });

  it("keeps public/ within the Workers static-assets limits (20,000 files, 25 MiB each)", () => {
    const files = listFiles(path.join(root, "public"));
    assert.ok(files.length < 20000, `${files.length} files`);
    for (const file of files) {
      assert.ok(statSync(file).size <= 25 * 1024 * 1024, file);
    }
  });

  it("ignores OS junk in the asset upload", () => {
    const ignore = readFileSync(path.join(root, "public", ".assetsignore"), "utf8");
    assert.match(ignore, /^\.DS_Store$/m);
  });
});

describe("wrangler.jsonc custom domains", () => {
  const expected = {
    staging: { host: "staging.boardpost.app", origin: "https://staging.boardpost.app" },
    production: { host: "boardpost.app", origin: "https://boardpost.app" },
  };

  for (const [name, { host, origin }] of Object.entries(expected)) {
    it(`${name} serves only ${host} as a custom domain`, () => {
      const env = config.env[name];
      assert.deepEqual(env.routes, [{ pattern: host, custom_domain: true }]);
      assert.equal(env.workers_dev, false, "no second public workers.dev host");
    });

    it(`${name} allows only its own origin, ${origin}`, () => {
      assert.equal(config.env[name].vars.ALLOWED_ORIGINS, origin);
    });
  }
});

