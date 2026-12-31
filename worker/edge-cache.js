/**
 * Edge cache for the public read API (board improvements A3). A Worker's own responses are not
 * stored by Cloudflare's cache, whatever their Cache-Control says, so every board load used to
 * read D1. This keeps successful GET responses in the data center's cache (caches.default) for
 * their s-maxage (60 s for /api/events), keyed by the URL with its query parameters sorted.
 *
 * Not purged on publish or unpublish: the board's queries vary by date range, so the keys aren't
 * known. A moderation change shows up within 60 s, the same as the browser's own 60 s cache.
 * caches.default is per data center and does not work on workers.dev hosts (we serve only custom
 * domains); without it (tests, other runtimes) the handler simply runs every time.
 */

// Set on the stored copy only; never sent to clients.
export const ORIGINAL_CACHE_CONTROL = "X-Boardpost-Cache-Control";

/**
 * A cache hit as a fresh response with the handler's Cache-Control. The zone's Browser Cache TTL
 * rewrites max-age on what comes out of the cache (seen on staging: max-age=14400 on a HIT), which
 * would let browsers keep a cancelled event for hours. So the browser always gets what the
 * handler said (max-age=0 for /api/events), on hits exactly as on misses.
 */
function servedFromCache(hit) {
  const response = new Response(hit.body, hit);
  const original = response.headers.get(ORIGINAL_CACHE_CONTROL);
  response.headers.delete(ORIGINAL_CACHE_CONTROL);
  if (original) {
    response.headers.set("Cache-Control", original);
  } else if (response.headers.has("Cache-Control")) {
    // Stored before this header existed: never let a rewritten browser max-age through.
    response.headers.set("Cache-Control", response.headers.get("Cache-Control").replace(/(^|[\s,])max-age=\d+/, "$1max-age=0"));
  }
  return response;
}

/** The cache key: same origin and path, query parameters sorted, no fragment. */
export function cacheKey(url) {
  const key = new URL(url);
  key.hash = "";
  const params = [...key.searchParams.entries()].sort(([a, av], [b, bv]) => (a === b ? (av < bv ? -1 : av > bv ? 1 : 0) : a < b ? -1 : 1));
  key.search = new URLSearchParams(params).toString();
  return key.toString();
}

/**
 * Serve `request` from the edge cache, or run `handler` and store a 200 for next time.
 * @param {Request} request
 * @param {{ waitUntil?: (p: Promise<unknown>) => void }} [ctx]
 * @param {() => Promise<Response>} handler
 * @param {{ cache?: Cache | null }} [options] defaults to caches.default when it exists
 */
export async function edgeCached(request, ctx, handler, { cache = globalThis.caches?.default ?? null } = {}) {
  if (!cache || request.method !== "GET") return handler();
  const key = new Request(cacheKey(request.url), { method: "GET" });
  let hit;
  try {
    hit = await cache.match(key);
  } catch (err) {
    console.error(JSON.stringify({ message: "edge cache read failed", error: err instanceof Error ? err.message : String(err) }));
  }
  if (hit) return servedFromCache(hit);

  const response = await handler();
  const cacheControl = response.headers.get("Cache-Control") ?? "";
  if (response.status === 200 && /\bs-maxage=\d+/.test(cacheControl)) {
    // The stored copy remembers the handler's own Cache-Control, so a hit can be sent with it.
    const stored = new Response(response.clone().body, response);
    stored.headers.set(ORIGINAL_CACHE_CONTROL, cacheControl);
    const store = cache.put(key, stored).catch((err) => {
      console.error(JSON.stringify({ message: "edge cache write failed", error: err instanceof Error ? err.message : String(err) }));
    });
    if (ctx?.waitUntil) ctx.waitUntil(store);
    else await store;
  }
  return response;
}
