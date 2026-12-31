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
  if (hit) return hit;

  const response = await handler();
  if (response.status === 200 && /\bs-maxage=\d+/.test(response.headers.get("Cache-Control") ?? "")) {
    const store = cache.put(key, response.clone()).catch((err) => {
      console.error(JSON.stringify({ message: "edge cache write failed", error: err instanceof Error ? err.message : String(err) }));
    });
    if (ctx?.waitUntil) ctx.waitUntil(store);
    else await store;
  }
  return response;
}
