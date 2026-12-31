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
    for (const file of ["index.html", "404.html"]) {
      const html = readFileSync(path.join(publicDir, file), "utf8");
      for (const tag of html.match(/<script\b[^>]*>/g) ?? []) assert.match(tag, /\bsrc=/, `${file}: inline <script>`);
      assert.doesNotMatch(html, /\son[a-z]+\s*=/i, `${file}: inline event handler`);
      assert.doesNotMatch(html, /\sstyle\s*=/i, `${file}: style attribute`);
      // Absolute URLs only for our own site (the canonical link); nothing loads from elsewhere.
      for (const url of html.match(/(?:src|href)="https?:\/\/[^"]+"/g) ?? []) {
        if (!/^(?:src|href)="https:\/\/boardpost\.app\//.test(url)) assert.fail(`${file}: loads ${url}`);
      }
    }
    for (const file of readdirSync(publicDir).filter((name) => name.endsWith(".js"))) {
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

describe("long caching for versioned files (fonts and images)", () => {
  // Only versioned files (name.vN.ext) are cached for a year as immutable. A versioned file never
  // changes: a new version gets the next number (and whatever references it points to it). Pin
  // the hash of each versioned file here when it is added.
  const PINNED = {
    "img/apple-touch-icon.v1.png": "aaa83dfe8bcf5521c0660548083a5e5ea5088baa289de567c0aee0c6b93e50fa",
    "img/share.v1.png": "2233ceaf63a524d67056afc7be308e479d2fc2fbc923e67471c009568bda17a0",
  };

  it("/fonts/*.v*.woff2 and /img/*.v*.png are cached for a year as immutable; nothing else is", () => {
    const rules = parseHeadersFile();
    const cached = rules.filter((rule) => rule.headers.has("Cache-Control"));
    assert.deepEqual(cached.map((rule) => [rule.pattern, rule.headers.get("Cache-Control")]), [
      ["/fonts/*.v*.woff2", "public, max-age=31536000, immutable"],
      ["/img/*.v*.png", "public, max-age=31536000, immutable"],
    ]);
  });

  it("no versioned file changed in place, and each one is pinned", () => {
    const versioned = [
      ...readdirSync(path.join(publicDir, "fonts")).filter((name) => /\.v\d+\.woff2$/.test(name)).map((name) => `fonts/${name}`),
      ...readdirSync(path.join(publicDir, "img")).filter((name) => /\.v\d+\.png$/.test(name)).map((name) => `img/${name}`),
    ];
    assert.ok(versioned.length >= 2);
    for (const name of versioned) {
      const hash = createHash("sha256").update(readFileSync(path.join(publicDir, name))).digest("hex");
      assert.ok(name in PINNED, `pin the SHA-256 of ${name} (${hash}) in this test`);
      assert.equal(hash, PINNED[name], `${name} changed in place: ship it as the next version`);
    }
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
