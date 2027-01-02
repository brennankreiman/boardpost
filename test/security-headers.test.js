// Board improvements A3 + B8: security headers, long caching for fonts, and the edge cache.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import worker from "../worker/index.js";
import { CONTENT_SECURITY_POLICY, SECURITY_HEADERS, withSecurityHeaders } from "../worker/security-headers.js";
import { cacheKey, edgeCached } from "../worker/edge-cache.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const publicDir = path.join(root, "public");
const host = "https://board.example";

/** public/_headers as [{ pattern, headers: Map, detached: [] }], in file order. */
function parseHeadersFile() {
  const rules = [];
  for (const raw of readFileSync(path.join(publicDir, "_headers"), "utf8").split("\n")) {
    if (!raw.trim() || raw.trim().startsWith("#")) continue;
    if (!/^\s/.test(raw)) {
      rules.push({ pattern: raw.trim(), headers: new Map(), detached: [] });
      continue;
    }
    const line = raw.trim();
    const rule = rules.at(-1);
    if (line.startsWith("! ")) rule.detached.push(line.slice(2).trim());
    else {
      const colon = line.indexOf(":");
      rule.headers.set(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
    }
  }
  return rules;
}

const directives = (csp) => new Map(csp.split(";").map((d) => d.trim().split(/\s+/)).map(([name, ...values]) => [name, values]));

describe("security headers", () => {
  const rules = parseHeadersFile();
  const all = rules.find((rule) => rule.pattern === "/*");

  it("public/_headers gives every static asset exactly the Worker's set", () => {
    assert.deepEqual(Object.fromEntries(all.headers), SECURITY_HEADERS);
  });

  it("the CSP allows what the site loads, and no inline or eval script", () => {
    const csp = directives(CONTENT_SECURITY_POLICY);
    assert.deepEqual(csp.get("default-src"), ["'self'"]);
    assert.deepEqual(csp.get("script-src"), ["'self'", "https://static.cloudflareinsights.com"]);
    assert.deepEqual(csp.get("connect-src"), ["'self'", "https://cloudflareinsights.com"]);
    assert.deepEqual(csp.get("font-src"), ["'self'"]);
    assert.deepEqual(csp.get("img-src"), ["'self'", "data:"]);
    // Same-origin iframes (narrow-width QA) keep working; other sites can't frame the board.
    assert.deepEqual(csp.get("frame-ancestors"), ["'self'"]);
    assert.deepEqual(csp.get("object-src"), ["'none'"]);
    assert.doesNotMatch(CONTENT_SECURITY_POLICY, /unsafe-eval/);
    assert.doesNotMatch(csp.get("script-src").join(" "), /unsafe-inline/);
  });

  it("the pages need nothing the CSP blocks: no inline scripts, handlers, style attributes or other origins", () => {
    for (const file of ["index.html", "404.html", "signin.html", "auth/verify.html", "privacy.html"]) {
      const html = readFileSync(path.join(publicDir, file), "utf8");
      for (const tag of html.match(/<script\b[^>]*>/g) ?? []) assert.match(tag, /\bsrc=/, `${file}: inline <script>`);
      assert.doesNotMatch(html, /\son[a-z]+\s*=/i, `${file}: inline event handler`);
      assert.doesNotMatch(html, /\sstyle\s*=/i, `${file}: style attribute`);
      // Absolute URLs only for our own site (the canonical link); nothing loads from elsewhere.
      for (const url of html.match(/(?:src|href)="https?:\/\/[^"]+"/g) ?? []) {
        if (!/^(?:src|href)="https:\/\/boardpost\.app\//.test(url)) assert.fail(`${file}: loads ${url}`);
      }
    }
    const scripts = readdirSync(publicDir, { recursive: true }).filter((name) => name.endsWith(".js"));
    assert.ok(scripts.includes(path.join("account", "signin.js")));
    for (const file of scripts) {
      const js = readFileSync(path.join(publicDir, file), "utf8");
      assert.doesNotMatch(js, /\bstyle\s*=\s*\\?["']/, `${file}: style attribute in generated HTML`);
      assert.doesNotMatch(js, /\beval\(|new Function\(/, `${file}: eval`);
    }
  });

  it("only the theme preview page may load Google Fonts", () => {
    const preview = rules.find((rule) => rule.pattern === "/theme-preview*");
    assert.deepEqual(preview.detached, ["Content-Security-Policy"]);
    const csp = directives(preview.headers.get("Content-Security-Policy"));
    assert.ok(csp.get("style-src").includes("https://fonts.googleapis.com"));
    assert.ok(csp.get("font-src").includes("https://fonts.gstatic.com"));
    // Otherwise identical to the site CSP.
    const site = directives(CONTENT_SECURITY_POLICY);
    for (const [name, values] of csp) {
      if (name === "style-src" || name === "font-src") continue;
      assert.deepEqual(values, site.get(name), name);
    }
    assert.doesNotMatch(CONTENT_SECURITY_POLICY, /googleapis|gstatic/);
  });

  it("only the sign-in page may run Turnstile: its script and iframe from challenges.cloudflare.com", () => {
    const signin = rules.find((rule) => rule.pattern === "/signin*");
    assert.deepEqual(signin.detached, ["Content-Security-Policy"]);
    const csp = directives(signin.headers.get("Content-Security-Policy"));
    assert.deepEqual(csp.get("script-src"), [...directives(CONTENT_SECURITY_POLICY).get("script-src"), "https://challenges.cloudflare.com"]);
    assert.deepEqual(csp.get("frame-src"), ["https://challenges.cloudflare.com"]);
    // Otherwise identical to the site CSP.
    const site = directives(CONTENT_SECURITY_POLICY);
    for (const [name, values] of csp) {
      if (name === "script-src" || name === "frame-src") continue;
      assert.deepEqual(values, site.get(name), name);
    }
    assert.equal(csp.size, site.size + 1);
    assert.doesNotMatch(CONTENT_SECURITY_POLICY, /challenges\.cloudflare/);
    for (const rule of rules) {
      if (rule.pattern !== "/signin*") assert.doesNotMatch(rule.headers.get("Content-Security-Policy") ?? "", /challenges\.cloudflare/, rule.pattern);
    }
  });

  it("the Worker adds the set to everything it returns: API, assets forwarded for a miss, and errors", async () => {
    const assets = { fetch: async () => new Response("<!doctype html>", { status: 404, headers: { "Content-Type": "text/html" } }) };
    for (const [path, method] of [
      ["/api/nope", "GET"],
      ["/api/events?from=bad", "GET"],
      ["/api/submissions", "OPTIONS"],
      ["/missing/page", "GET"],
    ]) {
      const res = await worker.fetch(new Request(`${host}${path}`, { method }), { ASSETS: assets }, { waitUntil() {} });
      for (const [name, value] of Object.entries(SECURITY_HEADERS)) assert.equal(res.headers.get(name), value, `${path} ${name}`);
    }
  });

  it("the rewritten /?event=<id> page gets the set too", async () => {
    const index = readFileSync(path.join(publicDir, "index.html"), "utf8");
    const DB = {
      prepare: () => ({
        bind: () => ({
          first: async () => ({
            id: "evt-a1b2c3d4", sport: "cycling", name: "Spring Gravel", event_date: "2027-04-03", registration_deadline: "2027-03-20",
            cost_text: "$50", category: "Gravel", location: null, registration_url: null, more_info_url: null, description: null, source: "seed",
          }),
        }),
      }),
    };
    const ASSETS = { fetch: async () => new Response(index, { headers: { "Content-Type": "text/html" } }) };
    const res = await worker.fetch(new Request(`${host}/?event=evt-a1b2c3d4`), { DB, ASSETS }, { waitUntil() {} });
    assert.match(await res.text(), /<title>Spring Gravel · boardpost<\/title>/);
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) assert.equal(res.headers.get(name), value, name);
  });

  it("error responses from the top-level catch get the set too (JSON 500 and the error page)", async (t) => {
    t.mock.method(console, "error", () => {});
    const boom = () => {
      throw new Error("boom");
    };
    const api = await worker.fetch(new Request(`${host}/api/events`), { get DB() { return boom(); }, ASSETS: {} }, { waitUntil() {} });
    const page = await worker.fetch(new Request(`${host}/missing`), { ASSETS: { fetch: boom } }, { waitUntil() {} });
    for (const res of [api, page]) {
      assert.equal(res.status, 500);
      for (const [name, value] of Object.entries(SECURITY_HEADERS)) assert.equal(res.headers.get(name), value, name);
    }
  });

  it("withSecurityHeaders copies a response whose headers are immutable (as from caches.match or Response.redirect)", () => {
    const frozen = Response.redirect("https://board.example/", 302);
    const out = withSecurityHeaders(frozen);
    assert.notEqual(out, frozen);
    assert.equal(out.status, 302);
    assert.equal(out.headers.get("Location"), "https://board.example/");
    assert.equal(out.headers.get("X-Content-Type-Options"), "nosniff");
  });
});

describe("long caching for versioned files", () => {
  // /img/* is cached for a year as immutable, so every file there must be versioned
  // (name.vN.ext) and never change: a new version gets the next number, and whatever references
  // it points to it. Pin the hash of each file here when it is added.
  const PINNED = {
    "img/apple-touch-icon.v1.png": "aaa83dfe8bcf5521c0660548083a5e5ea5088baa289de567c0aee0c6b93e50fa",
    "img/wordmark-email.v1.png": "d8d0d42a302764d238cb8778393ec95ba503e133ccf40676fcbd66aca46fe9f2",
    "img/share.v1.png": "2233ceaf63a524d67056afc7be308e479d2fc2fbc923e67471c009568bda17a0",
    "fonts/inter-latin-ext.v1.woff2": "67278d9f80ca49fbd23c1be15a0e541eb8fd4480ef4b48a4594ee48cf181039b",
    "fonts/inter-latin.v1.woff2": "b7d69bafd0704aab5f420a560e89d7d1d9794670d298c0f9c643313cc15fbe38",
    "fonts/newsreader-latin-ext.v1.woff2": "3c45563c487fc4c48fe6b6898daadc85fd51cb0bba7901a3f33fe65970d5b9f9",
    "fonts/newsreader-latin.v1.woff2": "0558fa81c26468bcf374a3dc00c209cb9e07c658ce871ab6005da7a1c9998e3a",
    "fonts/syne-latin-ext.v1.woff2": "79bc839264c4a3c9b988de4acbc0dcf0d9ca4b41e2df523940f81b78e3d6fdb3",
    "fonts/syne-latin.v1.woff2": "cfff412005eed2f0152d1c110c78ac564642b943e64322fbd687083177d6fa70",
  };

  it("only /img/* and /fonts/*.woff2 are cached for a year as immutable, and every pattern has at most one splat", () => {
    const rules = parseHeadersFile();
    const cached = rules.filter((rule) => rule.headers.has("Cache-Control"));
    assert.deepEqual(cached.map((rule) => [rule.pattern, rule.headers.get("Cache-Control")]), [
      ["/img/*", "public, max-age=31536000, immutable"],
      ["/fonts/*.woff2", "public, max-age=31536000, immutable"],
    ]);
    // _headers allows a single splat per URL; a second one makes the rule never match.
    for (const rule of rules) assert.ok((rule.pattern.match(/\*/g) ?? []).length <= 1, rule.pattern);
  });

  it("every file under public/img is versioned, pinned, and unchanged", () => {
    const files = readdirSync(path.join(publicDir, "img")).map((name) => `img/${name}`);
    assert.ok(files.length >= 2);
    for (const name of files) {
      assert.match(name, /^img\/[a-z0-9-]+\.v\d+\.[a-z0-9]+$/, `${name}: files in /img/ must be versioned (name.vN.ext)`);
      const hash = createHash("sha256").update(readFileSync(path.join(publicDir, name))).digest("hex");
      assert.ok(name in PINNED, `pin the SHA-256 of ${name} (${hash}) in this test`);
      assert.equal(hash, PINNED[name], `${name} changed in place: ship it as the next version`);
    }
  });

  it("every font file under public/fonts is versioned, pinned, and unchanged, and fonts.css points at them", () => {
    const fontsDir = path.join(publicDir, "fonts");
    const files = readdirSync(fontsDir)
      .filter((name) => name.endsWith(".woff2"))
      .map((name) => `fonts/${name}`);
    assert.ok(files.length >= 1);
    for (const name of files) {
      assert.match(name, /^fonts\/[a-z0-9-]+\.v\d+\.woff2$/, `${name}: font files must be versioned (name.vN.woff2)`);
      const hash = createHash("sha256").update(readFileSync(path.join(publicDir, name))).digest("hex");
      assert.ok(name in PINNED, `pin the SHA-256 of ${name} (${hash}) in this test`);
      assert.equal(hash, PINNED[name], `${name} changed in place: ship it as the next version`);
    }
    // Every url() in fonts.css and every preload in index.html names an existing file.
    const css = readFileSync(path.join(fontsDir, "fonts.css"), "utf8");
    const html = readFileSync(path.join(publicDir, "index.html"), "utf8");
    const refs = [...css.matchAll(/url\("\/(fonts\/[^"]+)"\)/g), ...html.matchAll(/href="\/(fonts\/[^"]+\.woff2)"/g)].map((m) => m[1]);
    assert.ok(refs.length >= files.length);
    for (const ref of refs) assert.ok(files.includes(ref), `${ref} is referenced but not in public/fonts`);
  });
});

/** In-memory stand-in for caches.default. */
function memoryCache() {
  const store = new Map();
  return {
    store,
    async match(request) {
      const hit = store.get(request.url);
      return hit ? hit.clone() : undefined;
    },
    async put(request, response) {
      store.set(request.url, response);
    },
  };
}

describe("edge cache for GET /api/events", () => {
  const fresh = (body = "{}") =>
    new Response(body, { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=0, s-maxage=60" } });

  it("keys by the URL with sorted query parameters", () => {
    assert.equal(cacheKey(`${host}/api/events?to=2027-02-01&board=events&from=2027-01-01#x`), `${host}/api/events?board=events&from=2027-01-01&to=2027-02-01`);
    assert.equal(cacheKey(`${host}/api/events`), `${host}/api/events`);
  });

  it("serves the second identical request from the cache, whatever the parameter order", async () => {
    const cache = memoryCache();
    let reads = 0;
    const handler = async () => (reads++, fresh(`{"n":${reads}}`));
    const waits = [];
    const ctx = { waitUntil: (p) => waits.push(p) };
    const first = await edgeCached(new Request(`${host}/api/events?from=2027-01-01&board=events`), ctx, handler, { cache });
    await Promise.all(waits);
    const second = await edgeCached(new Request(`${host}/api/events?board=events&from=2027-01-01`), ctx, handler, { cache });
    assert.equal(await first.text(), '{"n":1}');
    assert.equal(await second.text(), '{"n":1}');
    assert.equal(reads, 1);
  });

  it("a hit carries the handler's Cache-Control even when the zone rewrites max-age (Browser Cache TTL)", async () => {
    // Like staging: what comes out of the cache has max-age rewritten to the zone's 4 h.
    const store = new Map();
    const rewriting = {
      async match(request) {
        const hit = store.get(request.url);
        if (!hit) return undefined;
        const out = new Response(hit.body, { status: hit.status, headers: hit.headers });
        out.headers.set("Cache-Control", "public, max-age=14400, s-maxage=60");
        out.headers.set("CF-Cache-Status", "HIT");
        return out;
      },
      async put(request, response) {
        store.set(request.url, { body: await response.text(), status: response.status, headers: new Headers(response.headers) });
      },
    };
    const handler = async () => fresh("{}");
    const waits = [];
    const ctx = { waitUntil: (p) => waits.push(p) };
    const miss = await edgeCached(new Request(`${host}/api/events/evt-a1b2c3d4`), ctx, handler, { cache: rewriting });
    await Promise.all(waits);
    const hit = await edgeCached(new Request(`${host}/api/events/evt-a1b2c3d4`), ctx, handler, { cache: rewriting });
    assert.equal(hit.headers.get("CF-Cache-Status"), "HIT", "served from the cache");
    assert.equal(hit.headers.get("Cache-Control"), miss.headers.get("Cache-Control"));
    assert.equal(hit.headers.get("Cache-Control"), "public, max-age=0, s-maxage=60");
    assert.equal(hit.headers.get("X-Boardpost-Cache-Control"), null, "the stored copy's note never reaches clients");
    assert.equal(miss.headers.get("X-Boardpost-Cache-Control"), null);
    assert.equal(await hit.text(), "{}");
  });

  it("through the Worker, a hit keeps the handler's Cache-Control and gets the security headers", async (t) => {
    const store = new Map();
    const zone = {
      async match(request) {
        const hit = store.get(request.url);
        if (!hit) return undefined;
        const out = new Response(hit.body, { headers: hit.headers });
        out.headers.set("Cache-Control", "public, max-age=14400, s-maxage=60");
        return out;
      },
      async put(request, response) {
        store.set(request.url, { body: await response.text(), headers: new Headers(response.headers) });
      },
    };
    const previous = Object.getOwnPropertyDescriptor(globalThis, "caches");
    Object.defineProperty(globalThis, "caches", { value: { default: zone }, configurable: true });
    t.after(() => (previous ? Object.defineProperty(globalThis, "caches", previous) : delete globalThis.caches));
    const DB = { prepare: () => ({ bind: () => ({ all: async () => ({ results: [] }) }) }) };
    const waits = [];
    const ctx = { waitUntil: (p) => waits.push(p) };
    const first = await worker.fetch(new Request(`${host}/api/events?from=2027-01-01`), { DB, ASSETS: {} }, ctx);
    await Promise.all(waits);
    const second = await worker.fetch(new Request(`${host}/api/events?from=2027-01-01`), { DB: { prepare: () => assert.fail("served from the cache") }, ASSETS: {} }, ctx);
    for (const res of [first, second]) {
      assert.equal(res.headers.get("Cache-Control"), "public, max-age=0, s-maxage=60");
      for (const [name, value] of Object.entries(SECURITY_HEADERS)) assert.equal(res.headers.get(name), value, name);
    }
  });

  it("a hit stored without the note (before this change) still never gives browsers a long max-age", async () => {
    const legacy = {
      async match() {
        return new Response("{}", { headers: { "Cache-Control": "public, max-age=14400, s-maxage=60" } });
      },
      async put() {},
    };
    const hit = await edgeCached(new Request(`${host}/api/events`), { waitUntil() {} }, async () => fresh(), { cache: legacy });
    assert.equal(hit.headers.get("Cache-Control"), "public, max-age=0, s-maxage=60");
  });

  it("never stores errors, no-store responses, or non-GET requests, and runs without a cache", async () => {
    const cache = memoryCache();
    const ctx = { waitUntil() {} };
    await edgeCached(new Request(`${host}/api/events?from=bad`), ctx, async () => new Response("{}", { status: 400, headers: { "Cache-Control": "no-store" } }), { cache });
    await edgeCached(new Request(`${host}/api/events`), ctx, async () => new Response("{}", { status: 503, headers: { "Cache-Control": "no-store" } }), { cache });
    await edgeCached(new Request(`${host}/api/events`, { method: "HEAD" }), ctx, async () => fresh(), { cache });
    assert.equal(cache.store.size, 0);
    const res = await edgeCached(new Request(`${host}/api/events`), ctx, async () => fresh("ok"), { cache: null });
    assert.equal(await res.text(), "ok");
  });

  it("a broken cache never breaks the API", async (t) => {
    t.mock.method(console, "error", () => {});
    const broken = { match: async () => { throw new Error("down"); }, put: async () => { throw new Error("down"); } };
    const res = await edgeCached(new Request(`${host}/api/events`), { waitUntil() {} }, async () => fresh("ok"), { cache: broken });
    assert.equal(res.status, 200);
    assert.equal(await res.text(), "ok");
  });
});
