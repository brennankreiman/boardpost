// Board improvements B2: share and search tags, JSON-LD, robots.txt and sitemap.xml.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../worker/index.js";
import { clip, escapeHtml, eventJsonLd, eventMeta, handleBoardPage, handleRobots, handleSitemap, jsonLdScript, rewriteBoardPage } from "../worker/meta.js";
import { normalizeName } from "../public/lib/duplicates.js";
import { createD1, hasSqlite } from "./fakes/d1.js";

const skip = !hasSqlite && "node:sqlite is not available";
const INDEX = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const ORIGIN = "https://boardpost.app";
const TITLE = "boardpost: upcoming events, posted in one place";
const DESCRIPTION = "Upcoming events with dates, registration deadlines, costs and signup links, all in one place.";

const event = (overrides = {}) => ({
  id: "evt-a1b2c3d4",
  sport: "cycling",
  name: "Spring Gravel",
  eventDate: "2027-04-03",
  registrationDeadline: "2027-03-20",
  cost: "$50",
  category: "Gravel",
  location: "Ukiah, CA",
  registrationUrl: "https://example.com/reg",
  description: "Bring lights.",
  source: "submission",
  ...overrides,
});

/** The value of each head tag, read back the way a link-preview crawler would. */
function headTags(html) {
  const head = html.slice(0, html.indexOf("</head>"));
  const unescape = (v) => v.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const tags = {};
  for (const [, tag] of head.matchAll(/(<(?:meta|link)\b[^>]*>)/g)) {
    const key = tag.match(/\b(?:property|name|rel)="([^"]+)"/)?.[1];
    const value = tag.match(/\b(?:content|href)="([^"]*)"/)?.[1];
    if (key && value !== undefined) tags[key] = unescape(value);
  }
  tags.title = unescape(head.match(/<title>([^<]*)<\/title>/)[1]);
  const ld = head.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  if (ld) tags.jsonLd = JSON.parse(ld[1]);
  return tags;
}

describe("static share tags in public/index.html (PO-approved text)", () => {
  const tags = headTags(INDEX);

  it("has the approved title and description everywhere they appear", () => {
    assert.equal(tags.title, TITLE);
    assert.equal(tags["og:title"], TITLE);
    for (const key of ["description", "og:description", "twitter:description"]) assert.equal(tags[key], DESCRIPTION, key);
  });

  it("has the canonical URL, the share image and the large-image card", () => {
    assert.equal(tags.canonical, "https://boardpost.app/");
    assert.equal(tags["og:url"], "https://boardpost.app/");
    assert.equal(tags["og:type"], "website");
    assert.equal(tags["og:site_name"], "boardpost");
    assert.equal(tags["og:image"], "https://boardpost.app/img/share.v1.png");
    assert.equal(tags["og:image:width"], "1200");
    assert.equal(tags["og:image:height"], "630");
    assert.equal(tags["og:image:alt"], "boardpost wordmark");
    assert.equal(tags["twitter:card"], "summary_large_image");
    assert.equal(tags["twitter:image:alt"], "boardpost wordmark");
    assert.equal(tags["apple-touch-icon"], "/img/apple-touch-icon.v1.png");
  });

  it("the image files are real PNG/ICO files of the stated sizes", () => {
    const png = (path) => {
      const b = readFileSync(new URL(`../public/${path}`, import.meta.url));
      assert.equal(b.subarray(1, 4).toString(), "PNG", path);
      return { width: b.readUInt32BE(16), height: b.readUInt32BE(20), bytes: b.length };
    };
    const share = png("img/share.v1.png");
    assert.deepEqual([share.width, share.height], [1200, 630]);
    assert.ok(share.bytes < 300 * 1024, "small enough for every link-preview crawler");
    assert.deepEqual(Object.values(png("img/apple-touch-icon.v1.png")).slice(0, 2), [180, 180]);
    const ico = readFileSync(new URL("../public/favicon.ico", import.meta.url));
    assert.deepEqual([ico.readUInt16LE(0), ico.readUInt16LE(2), ico.readUInt16LE(4)], [0, 1, 1], "ICO with one image");
  });
});

describe("per-event tags", () => {
  it("title, description and URL come from the event's name, date and place", () => {
    assert.deepEqual(eventMeta(event(), ORIGIN), {
      title: "Spring Gravel · boardpost",
      description: "Sat, Apr 3, 2027 · Ukiah, CA · $50 · Register by Mar 20. Bring lights.",
      url: "https://boardpost.app/?event=evt-a1b2c3d4",
    });
    assert.equal(eventMeta(event({ location: undefined, description: undefined }), ORIGIN).description, "Sat, Apr 3, 2027 · $50 · Register by Mar 20.");
  });

  it("keeps the description to one line of at most 200 characters", () => {
    const { description } = eventMeta(event({ description: `Line one.\n\nLine two ${"word ".repeat(80)}` }), ORIGIN);
    assert.ok(description.length <= 200, description.length);
    assert.doesNotMatch(description, /\n/);
    assert.match(description, /…$/);
  });

  it("rewrites the real index.html: every share tag, the title, and one JSON-LD block", () => {
    const html = rewriteBoardPage(INDEX, event(), ORIGIN);
    const tags = headTags(html);
    assert.equal(tags.title, "Spring Gravel · boardpost");
    assert.equal(tags["og:title"], "Spring Gravel · boardpost");
    for (const key of ["description", "og:description", "twitter:description"]) {
      assert.equal(tags[key], "Sat, Apr 3, 2027 · Ukiah, CA · $50 · Register by Mar 20. Bring lights.", key);
    }
    assert.equal(tags.canonical, "https://boardpost.app/?event=evt-a1b2c3d4");
    assert.equal(tags["og:url"], "https://boardpost.app/?event=evt-a1b2c3d4");
    // The site-wide image and card stay.
    assert.equal(tags["og:image"], "https://boardpost.app/img/share.v1.png");
    assert.equal(tags["twitter:card"], "summary_large_image");
    assert.equal(tags.jsonLd["@type"], "SportsEvent");
    // Only the head changes.
    assert.equal(html.slice(html.indexOf("<body>")), INDEX.slice(INDEX.indexOf("<body>")));
    assert.equal((html.match(/application\/ld\+json/g) ?? []).length, 1);
  });

  it("schema.org Event JSON-LD has the fields Google reads", () => {
    assert.deepEqual(eventJsonLd(event(), ORIGIN), {
      "@context": "https://schema.org",
      "@type": "SportsEvent",
      name: "Spring Gravel",
      startDate: "2027-04-03",
      endDate: "2027-04-03",
      eventStatus: "https://schema.org/EventScheduled",
      eventAttendanceMode: "https://schema.org/OfflineEventAttendanceMode",
      url: "https://boardpost.app/?event=evt-a1b2c3d4",
      image: ["https://boardpost.app/img/share.v1.png"],
      sport: "Cycling",
      description: "Bring lights.",
      location: { "@type": "Place", name: "Ukiah, CA", address: "Ukiah, CA" },
      offers: { "@type": "Offer", url: "https://example.com/reg", description: "$50", availabilityEnds: "2027-03-20" },
    });
    const bare = eventJsonLd(event({ location: undefined, description: undefined, registrationUrl: undefined }), ORIGIN);
    assert.equal(bare.location, undefined);
    assert.equal(bare.offers.url, "https://boardpost.app/?event=evt-a1b2c3d4");
  });
});

describe("escaping: event text can never become markup", () => {
  const hostile = event({
    name: `"><script>alert(1)</script><!-- 'x' & y`,
    location: `</title><img src=x onerror=alert(1)>`,
    cost: `$5 "cash" & card`,
    description: `</script><script>alert(2)</script> \u2028 <!-- done`,
  });

  it("attribute and title values are entity-escaped, and read back to the exact text", () => {
    assert.equal(escapeHtml(`&<>"'`), "&amp;&lt;&gt;&quot;&#39;");
    const html = rewriteBoardPage(INDEX, hostile, ORIGIN);
    const head = html.slice(0, html.indexOf("</head>"));
    assert.doesNotMatch(head, /<script>alert|<img src=x|<\/title><img/);
    assert.equal((head.match(/<title>/g) ?? []).length, 1);
    assert.equal((head.match(/<script\b/g) ?? []).length, 1, "only the JSON-LD block");
    const tags = headTags(html);
    assert.equal(tags.title, `${hostile.name} · boardpost`);
    assert.ok(tags.description.includes(hostile.location));
    assert.ok(tags.description.includes(hostile.cost));
  });

  it("the JSON-LD block can't be closed or commented out by event text, and still parses to the same data", () => {
    const script = jsonLdScript(eventJsonLd(hostile, ORIGIN));
    const body = script.slice('<script type="application/ld+json">'.length, -"</script>".length);
    assert.doesNotMatch(body, /[<>&\u2028\u2029]/);
    assert.deepEqual(JSON.parse(body), eventJsonLd(hostile, ORIGIN));
    const tags = headTags(rewriteBoardPage(INDEX, hostile, ORIGIN));
    assert.equal(tags.jsonLd.name, hostile.name);
    assert.equal(tags.jsonLd.description, hostile.description);
  });

  it("bp-qa's B2 case: quotes, tags, <b>, a newline, a tab and ]]>, with no double encoding", () => {
    const qa = event({ name: `Ride "One" </title><script>alert(1)</script> & Co`, description: `<b>Bold</b> 'single' "double"\nnext\tline ]]> & more` });
    const html = rewriteBoardPage(INDEX, qa, ORIGIN);
    const head = html.slice(0, html.indexOf("</head>"));
    assert.doesNotMatch(head, /<script>alert|<\/title><script|<b>/);
    assert.doesNotMatch(head, /&amp;amp;|&amp;lt;|&amp;quot;/);
    const tags = headTags(html);
    assert.equal(tags.title, `${qa.name} · boardpost`);
    assert.equal(tags.jsonLd.name, qa.name);
    assert.equal(tags.jsonLd.description, qa.description);
    assert.match(tags.description, /<b>Bold<\/b> 'single' "double" next line \]\]> & more$/);
    const ld = head.match(/application\/ld\+json">([^<]*)</)[1];
    assert.match(ld, /\\u0026 Co/, "& is \\u0026 in JSON, not an entity");
  });

  it("the description cut never splits an emoji or leaves half an entity", () => {
    const emoji = "🚴".repeat(250);
    const cut = clip(emoji, 200);
    assert.equal(Array.from(cut).length, 200);
    assert.ok(cut.endsWith("🚴…"));
    assert.doesNotMatch(cut, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/, "no lone high surrogate");
    const amps = clip(`${"a&b ".repeat(80)}`, 200);
    const escaped = escapeHtml(amps);
    assert.doesNotMatch(escaped.replace(/&(amp|lt|gt|quot|#39);/g, ""), /&/, "every & is a whole entity");
  });

  it("a page whose head lost a tag is never half-rewritten", () => {
    const missing = INDEX.replace(/<meta property="og:url"[^>]*>/, "");
    assert.throws(() => rewriteBoardPage(missing, event(), ORIGIN), /0 data-meta="og:url"/);
    const doubled = INDEX.replace("</head>", '<meta name="description" content="x" data-meta="description" /></head>');
    assert.throws(() => rewriteBoardPage(doubled, event(), ORIGIN), /2 data-meta="description"/);
  });
});

function insert(db, overrides = {}) {
  const row = {
    id: "evt-a1b2c3d4",
    name: "Spring Gravel",
    event_date: "2027-04-03",
    registration_deadline: "2027-03-20",
    cost_text: "$50",
    category: "Gravel",
    location: "Ukiah, CA",
    source: "submission",
    status: "published",
    published_by: "admin:owner",
    published_at: "2027-01-01T00:00:00.000Z",
    updated_at: "2027-01-02T03:04:05.000Z",
    ...overrides,
  };
  if (row.status !== "published" && !("published_at" in overrides)) {
    row.published_at = null;
    row.published_by = null;
  }
  row.name_key = normalizeName(row.name);
  const keys = Object.keys(row);
  db.sqlite.prepare(`INSERT INTO events (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`).run(...keys.map((k) => row[k]));
}

const assets = () => ({
  calls: [],
  async fetch(request) {
    this.calls.push(new URL(request.url).pathname + new URL(request.url).search);
    return new Response(INDEX, { headers: { "Content-Type": "text/html", ETag: '"abc"', "Cache-Control": "public, max-age=0, must-revalidate" } });
  },
});

describe("GET / through the Worker", { skip }, () => {
  it("serves the event's tags for /?event=<id> of a published event", async () => {
    const db = createD1({ through: "0001" });
    insert(db);
    const env = { DB: db, ASSETS: assets() };
    const res = await worker.fetch(new Request(`${ORIGIN}/?event=evt-a1b2c3d4`), env, { waitUntil() {} });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("Content-Type"), "text/html; charset=utf-8");
    assert.equal(res.headers.get("Cache-Control"), "public, max-age=60");
    assert.equal(res.headers.get("ETag"), null, "the static page's ETag no longer matches");
    const tags = headTags(await res.text());
    assert.equal(tags.title, "Spring Gravel · boardpost");
    assert.equal(tags.jsonLd.location.name, "Ukiah, CA");
  });

  it("serves the static page unchanged for no id, a malformed, unknown or unpublished id, a non-GET, or D1 down", async (t) => {
    t.mock.method(console, "error", () => {});
    const db = createD1({ through: "0001" });
    insert(db, { id: "evt-pending1", name: "Pending Ride", status: "pending" });
    insert(db, { id: "evt-cancel01", name: "Gone Ride", status: "cancelled", published_at: "2027-01-01T00:00:00.000Z" });
    const broken = { prepare: () => ({ bind: () => ({ first: async () => { throw new Error("down"); } }) }) };
    for (const [path, env, method] of [
      ["/", { DB: db }],
      ["/?event=", { DB: db }],
      ["/?event=EVT-1", { DB: db }],
      ["/?event=evt-ffffffff", { DB: db }],
      ["/?event=evt-pending1", { DB: db }],
      ["/?event=evt-cancel01", { DB: db }],
      ["/?event=evt-a1b2c3d4", { DB: broken }],
      ["/?event=evt-a1b2c3d4", {}],
      ["/?event=evt-a1b2c3d4", { DB: db }, "HEAD"],
    ]) {
      const env2 = { ...env, ASSETS: assets() };
      const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { method }), env2, { waitUntil() {} });
      assert.equal(res.status, 200, path);
      if (method !== "HEAD") assert.equal(headTags(await res.text()).title, TITLE, path);
      assert.equal(res.headers.get("ETag"), '"abc"', `${path}: the asset response as is`);
    }
  });

  it("canonical and og:url are always https://boardpost.app/?event=<id>: first event param only, extra params dropped, Host never echoed", async () => {
    const db = createD1({ through: "0001" });
    insert(db);
    for (const url of [
      "https://boardpost.app/?event=evt-a1b2c3d4&event=evt-other000&utm_source=x",
      "https://boardpost.app/?utm_campaign=y&event=evt-a1b2c3d4",
      "https://staging.boardpost.app/?event=evt-a1b2c3d4",
      "https://boardpost-production.example.workers.dev/?event=evt-a1b2c3d4",
    ]) {
      const res = await worker.fetch(new Request(url), { DB: db, ASSETS: assets() }, { waitUntil() {} });
      const tags = headTags(await res.text());
      assert.equal(tags.canonical, "https://boardpost.app/?event=evt-a1b2c3d4", url);
      assert.equal(tags["og:url"], "https://boardpost.app/?event=evt-a1b2c3d4", url);
      assert.equal(tags.jsonLd.url, "https://boardpost.app/?event=evt-a1b2c3d4", url);
    }
  });

  it("only GET and HEAD for / reach the page handler; other paths still go to the assets", async () => {
    const env = { ASSETS: assets() };
    await worker.fetch(new Request(`${ORIGIN}/`, { method: "POST", body: "x" }), env, { waitUntil() {} });
    await worker.fetch(new Request(`${ORIGIN}/styles.css?event=evt-a1b2c3d4`), env, { waitUntil() {} });
    assert.deepEqual(env.ASSETS.calls, ["/", "/styles.css?event=evt-a1b2c3d4"]);
  });
});

describe("robots.txt and sitemap.xml", { skip }, () => {
  it("robots.txt: production is crawlable and points at its sitemap; staging and local are not crawlable", async () => {
    const prod = await handleRobots(new Request("https://boardpost.app/robots.txt"));
    assert.equal(await prod.text(), "User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /api/admin/\n\nSitemap: https://boardpost.app/sitemap.xml\n");
    assert.equal(prod.headers.get("Content-Type"), "text/plain; charset=utf-8");
    for (const host of ["https://staging.boardpost.app", "http://localhost:8787"]) {
      assert.equal(await (await handleRobots(new Request(`${host}/robots.txt`))).text(), "User-agent: *\nDisallow: /\n", host);
    }
  });

  it("sitemap.xml lists the board and every upcoming published event, soonest first", async () => {
    const db = createD1({ through: "0001" });
    insert(db, { id: "evt-later001", name: "Later", event_date: "2027-06-01" });
    insert(db, { id: "evt-sooner01", name: "Sooner", event_date: "2027-03-11", updated_at: "2027-02-28T00:00:00.000Z" });
    insert(db, { id: "evt-past0001", name: "Over", event_date: "2027-03-08" });
    insert(db, { id: "evt-pending1", name: "Pending", event_date: "2027-05-01", status: "pending" });
    insert(db, { id: "evt-local001", name: "Local", event_date: "2027-05-01", board: "local" });
    // Absolute production URLs whatever host asked.
    const res = await handleSitemap(new Request("https://staging.boardpost.app/sitemap.xml"), { DB: db }, { now: new Date("2027-03-10T18:00:00Z") });
    assert.equal(res.headers.get("Content-Type"), "application/xml; charset=utf-8");
    assert.equal(
      await res.text(),
      `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://boardpost.app/</loc></url>
  <url><loc>https://boardpost.app/?event=evt-sooner01</loc><lastmod>2027-02-28</lastmod></url>
  <url><loc>https://boardpost.app/?event=evt-later001</loc><lastmod>2027-01-02</lastmod></url>
</urlset>
`
    );
  });

  it("sitemap.xml answers 503 when D1 fails, and both are routed by the Worker", async (t) => {
    t.mock.method(console, "error", () => {});
    const broken = { prepare: () => ({ bind: () => ({ all: async () => { throw new Error("down"); } }) }) };
    assert.equal((await handleSitemap(new Request("https://boardpost.app/sitemap.xml"), { DB: broken })).status, 503);
    const env = { DB: createD1({ through: "0001" }), ASSETS: { fetch: () => assert.fail("not an asset") } };
    assert.equal((await worker.fetch(new Request("https://boardpost.app/robots.txt"), env, { waitUntil() {} })).status, 200);
    assert.equal((await worker.fetch(new Request("https://boardpost.app/sitemap.xml"), env, { waitUntil() {} })).status, 200);
  });
});
