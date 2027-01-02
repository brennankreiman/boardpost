/**
 * Share and search tags (board improvements B2), built once so Phase 3's /e/:slug pages reuse
 * them (eventMeta, eventJsonLd, jsonLdScript, escapeHtml):
 *
 * - /?event=<id>: the board page with its title, description, canonical, og:* and twitter:*
 *   tags set to that event (name, date, place), plus schema.org Event JSON-LD. Any other request
 *   for / is the static page unchanged.
 * - /robots.txt: crawl the production site and find its sitemap; nothing else is crawled
 *   (staging, local).
 * - /sitemap.xml: the board plus a link for every upcoming published event.
 */

import { lastEventDay } from "../public/lib/end-date.js";
import { earliestToday } from "../public/lib/validate-submission.js";
import { findPublishedEvent, isEventId } from "./events.js";

export const PRODUCTION_HOST = "boardpost.app";
// Canonical, og:url, JSON-LD and sitemap URLs always name the production site, whatever host
// served the request (staging, a workers.dev or preview URL): the Host header is never echoed.
export const SITE_ORIGIN = `https://${PRODUCTION_HOST}`;
export const SITE_NAME = "boardpost";
export const SHARE_IMAGE_PATH = "/img/share.v1.png";
const PAGE_CACHE_CONTROL = "public, max-age=60";
const MAX_DESCRIPTION = 200;

const longDate = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const shortDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const asUtc = (iso) => new Date(`${iso}T00:00:00Z`);

/** Text safe inside HTML text and double- or single-quoted attributes. */
export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

/**
 * One line, collapsed whitespace, at most `max` characters (code points, so an emoji is never
 * split), cut at a word boundary with an ellipsis. Plain text: callers escape after cutting, so
 * a cut can never leave half an entity.
 */
export function clip(text, max) {
  const chars = Array.from(String(text).replace(/\s+/g, " ").trim());
  if (chars.length <= max) return chars.join("");
  const cut = chars.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${cut.slice(0, space >= max / 2 ? space : cut.length).join("").trimEnd()}…`;
}

/** The page URL for an event on the board (the same link the board's Share button makes). */
export function eventUrl(origin, id) {
  return `${origin}/?${new URLSearchParams({ event: id })}`;
}

/**
 * Tag values for one event (the public event shape from /api/events). Plain text: callers
 * escape for their context.
 */
export function eventMeta(event, origin) {
  const last = lastEventDay(event);
  // Multi-day: "Sat, Apr 18, 2027 – Sun, Apr 20, 2027" (formatRange shares the year when it can).
  const when = last === event.eventDate ? longDate.format(asUtc(event.eventDate)) : longDate.formatRange(asUtc(event.eventDate), asUtc(last));
  const parts = [when];
  if (event.location) parts.push(event.location);
  parts.push(event.cost, `Register by ${shortDate.format(asUtc(event.registrationDeadline))}`);
  let description = `${parts.join(" · ")}.`;
  if (event.description) description += ` ${event.description}`;
  return {
    title: `${clip(event.name, 120)} · ${SITE_NAME}`,
    description: clip(description, MAX_DESCRIPTION),
    url: eventUrl(origin, event.id),
  };
}

/** schema.org SportsEvent for one event. Only fields we hold; free-text location is a Place name. */
export function eventJsonLd(event, origin) {
  const url = eventUrl(origin, event.id);
  const data = {
    "@context": "https://schema.org",
    "@type": "SportsEvent",
    name: event.name,
    startDate: event.eventDate,
    endDate: lastEventDay(event),
    eventStatus: "https://schema.org/EventScheduled",
    eventAttendanceMode: "https://schema.org/OfflineEventAttendanceMode",
    url,
    image: [`${origin}${SHARE_IMAGE_PATH}`],
  };
  if (event.sport) data.sport = event.sport.charAt(0).toUpperCase() + event.sport.slice(1);
  if (event.description) data.description = event.description;
  if (event.location) data.location = { "@type": "Place", name: event.location, address: event.location };
  data.offers = {
    "@type": "Offer",
    url: event.registrationUrl || url,
    description: event.cost,
    availabilityEnds: event.registrationDeadline,
  };
  return data;
}

/**
 * A JSON-LD <script> block. JSON.stringify alone is not enough inside HTML: "</script>", "<!--"
 * and U+2028/2029 are escaped, so no event text can end the block or start markup.
 */
export function jsonLdScript(data) {
  const json = JSON.stringify(data).replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  return `<script type="application/ld+json">${json}</script>`;
}

// public/index.html tags that carry data-meta="<key>", and the attribute that holds the value.
const META_TAGS = {
  description: "content",
  canonical: "href",
  "og:title": "content",
  "og:description": "content",
  "og:url": "content",
  "twitter:description": "content",
};

/**
 * public/index.html rewritten for one event. Throws when the page doesn't have exactly one of
 * each expected tag, so a markup change can never ship a half-rewritten head (the caller then
 * serves the page unchanged).
 */
export function rewriteBoardPage(html, event, origin) {
  const meta = eventMeta(event, origin);
  const values = {
    description: meta.description,
    canonical: meta.url,
    "og:title": meta.title,
    "og:description": meta.description,
    "og:url": meta.url,
    "twitter:description": meta.description,
  };
  let out = html;
  for (const [key, attr] of Object.entries(META_TAGS)) {
    const tag = new RegExp(`<(?:meta|link)\\b[^>]*\\bdata-meta="${key.replace(/[.:]/g, "\\$&")}"[^>]*>`, "g");
    const found = out.match(tag) ?? [];
    if (found.length !== 1) throw new Error(`index.html has ${found.length} data-meta="${key}" tags`);
    const valueAttr = new RegExp(`\\s${attr}="[^"]*"`);
    if (!valueAttr.test(found[0])) throw new Error(`data-meta="${key}" has no ${attr} attribute`);
    const replaced = found[0].replace(valueAttr, () => ` ${attr}="${escapeHtml(values[key])}"`);
    out = out.replace(found[0], () => replaced);
  }
  const titles = out.match(/<title>[^<]*<\/title>/g) ?? [];
  if (titles.length !== 1) throw new Error(`index.html has ${titles.length} <title> tags`);
  out = out.replace(titles[0], () => `<title>${escapeHtml(meta.title)}</title>`);
  if (!out.includes("</head>")) throw new Error("index.html has no </head>");
  out = out.replace("</head>", () => `    ${jsonLdScript(eventJsonLd(event, origin))}\n  </head>`);
  return out;
}

/**
 * GET / (run_worker_first): the static board page, with the event's tags when the URL is
 * /?event=<id> for a published event. Anything else (no or unknown id, D1 down, a markup
 * problem) is the static page as is: the board still works and shows its own "missing" state.
 */
export async function handleBoardPage(request, env) {
  const page = await env.ASSETS.fetch(request);
  const url = new URL(request.url);
  const id = url.searchParams.get("event");
  if (request.method !== "GET" || !page.ok || !isEventId(id) || !env.DB) return page;

  let event;
  try {
    event = await findPublishedEvent(env.DB, id);
  } catch (err) {
    console.error(JSON.stringify({ message: "share tags: failed to read event", id, error: err instanceof Error ? err.message : String(err) }));
    return page;
  }
  if (!event) return page;

  const html = await page.clone().text();
  let rewritten;
  try {
    rewritten = rewriteBoardPage(html, event, SITE_ORIGIN);
  } catch (err) {
    console.error(JSON.stringify({ message: "share tags: could not rewrite index.html", error: err instanceof Error ? err.message : String(err) }));
    return page;
  }
  const headers = new Headers(page.headers);
  headers.delete("Content-Length");
  headers.delete("ETag");
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", PAGE_CACHE_CONTROL);
  return new Response(rewritten, { status: 200, headers });
}

/** GET /robots.txt: the production host is crawlable and lists its sitemap; others are not.
 * The admin area is not listed (that would advertise it): its responses are X-Robots-Tag: noindex. */
export function handleRobots(request) {
  const url = new URL(request.url);
  const body =
    url.hostname === PRODUCTION_HOST
      ? `User-agent: *\nAllow: /\n\nSitemap: ${SITE_ORIGIN}/sitemap.xml\n`
      : "User-agent: *\nDisallow: /\n";
  return new Response(request.method === "HEAD" ? null : body, {
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=3600" },
  });
}

/** GET /sitemap.xml: the board, then each upcoming published event, soonest first. */
export async function handleSitemap(request, env, { now = new Date() } = {}) {
  const origin = SITE_ORIGIN;
  let rows = [];
  if (env.DB) {
    try {
      ({ results: rows } = await env.DB.prepare(
        "SELECT id, updated_at FROM events WHERE board = 'events' AND status = 'published' AND event_date >= ? ORDER BY event_date, name, id LIMIT 49999"
      )
        .bind(earliestToday(now))
        .all());
    } catch (err) {
      console.error(JSON.stringify({ message: "sitemap: failed to read events", error: err instanceof Error ? err.message : String(err) }));
      return new Response("Sitemap unavailable.", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
    }
  }
  const urls = [`  <url><loc>${escapeHtml(`${origin}/`)}</loc></url>`];
  for (const row of rows) {
    const lastmod = typeof row.updated_at === "string" ? `<lastmod>${escapeHtml(row.updated_at.slice(0, 10))}</lastmod>` : "";
    urls.push(`  <url><loc>${escapeHtml(eventUrl(origin, row.id))}</loc>${lastmod}</url>`);
  }
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>\n`;
  return new Response(request.method === "HEAD" ? null : xml, {
    headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=3600" },
  });
}
