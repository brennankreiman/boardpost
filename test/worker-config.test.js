import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseJsonc } from "./helpers/jsonc.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

function listFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? listFiles(full) : [full];
  });
}

const config = parseJsonc(readFileSync(path.join(root, "wrangler.jsonc"), "utf8"));

const assetEnvs = Object.entries(config.env ?? {}).filter(([, env]) => env.assets);

describe("wrangler.jsonc legacy top level", () => {
  it("stays the live boardpost-submissions Worker", () => {
    assert.equal(config.name, "boardpost-submissions");
    assert.equal(config.main, "worker/index.js");
  });

  it("has no assets binding, which would 405 today's POST / form URL before the Worker runs", () => {
    assert.equal(config.assets, undefined);
  });

  it("keeps exactly today's allowed origins and never gains a boardpost.app origin or route", () => {
    assert.equal(
      config.vars.ALLOWED_ORIGINS,
      "http://localhost:3000,http://127.0.0.1:3000,https://brennankreiman.github.io"
    );
    assert.doesNotMatch(config.vars.ALLOWED_ORIGINS, /boardpost\.app/);
    assert.equal(config.routes, undefined);
    assert.equal(config.route, undefined);
  });
});

describe("wrangler.jsonc static assets", () => {
  it("has at least one env that serves the site", () => {
    assert.ok(assetEnvs.length >= 1);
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

    it(`${name}: never reuses the legacy Worker name`, () => {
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

