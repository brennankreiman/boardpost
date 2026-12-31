/**
 * The last line of defence: an exception anywhere in the Worker must never reach Cloudflare's
 * generic 1101 error page. /api callers get the API error shape; everyone else gets a small
 * self-contained page in the site's look (like public/404.html, it may be served at any path,
 * so it loads nothing relative and needs no other asset).
 */

export function internalErrorResponse(request, err) {
  const { pathname } = new URL(request.url);
  console.error(
    JSON.stringify({
      message: "unhandled error",
      method: request.method,
      path: pathname,
      error: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack : undefined,
    })
  );
  if (pathname === "/api" || pathname.startsWith("/api/")) {
    return new Response(JSON.stringify({ error: { code: "internal", message: "Something went wrong. Try again in a moment." } }), {
      status: 500,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }
  return new Response(request.method === "HEAD" ? null : ERROR_PAGE, {
    status: 500,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
}

// Mirrors public/404.html: the same tokens (docs/design/system.md section 8), wordmark, serif
// heading and button, so the two error pages look alike. Keep them in step when either changes.
export const ERROR_PAGE = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex" />
    <title>Something went wrong — boardpost</title>
    <link rel="stylesheet" href="/fonts/fonts.css" />
    <style>
      :root {
        --color-text: #1c1a16;
        --color-text-muted: #5d584e;
        --color-bg: #faf8f3;
        --color-accent: #c8f135;
        --color-accent-hover: #d8ff4f;
        --color-on-accent: #15200c;
        --color-focus: #1f2a18;
        --font-display: "Syne", system-ui, sans-serif;
        --font-body: "Inter", system-ui, sans-serif;
        --font-serif: "Newsreader", Georgia, serif;
        --page-gutter: clamp(1.25rem, 4vw, 3.5rem);
      }
      *, *::before, *::after { box-sizing: border-box; }
      html { color-scheme: light; }
      body {
        margin: 0;
        min-height: 100vh;
        font-family: var(--font-body);
        line-height: 1.45;
        color: var(--color-text);
        background: var(--color-bg);
      }
      .site-header { padding: 2.5rem var(--page-gutter) 1.25rem; }
      .brand {
        margin: 0;
        font-family: var(--font-display);
        font-weight: 800;
        font-size: clamp(2rem, min(max(2.6rem, 7vw), 12vw - 0.4rem), 4.4rem);
        letter-spacing: -0.04em;
        line-height: 0.95;
      }
      .brand a { color: inherit; text-decoration: none; }
      main { padding: 0 var(--page-gutter) 4rem; max-width: calc(65ch + 2 * var(--page-gutter)); }
      h1 {
        margin: 1.25rem 0 0;
        font-family: var(--font-serif);
        font-weight: 500;
        font-size: 1.6rem;
        letter-spacing: -0.03em;
        line-height: 1.15;
      }
      main p { margin: 0.6rem 0 0; font-size: 1.05rem; color: var(--color-text-muted); }
      .actions { margin-top: 1.25rem; }
      .btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-height: 2.75rem;
        padding: 0.8rem 1.2rem;
        border-radius: 999px;
        font: 700 0.92rem / 1.2 var(--font-body);
        text-decoration: none;
        background: var(--color-accent);
        color: var(--color-on-accent);
        transition: background 0.15s ease, transform 0.15s ease;
      }
      .btn:hover { background: var(--color-accent-hover); transform: translateY(-1px); }
      a:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px; }
      @media (prefers-reduced-motion: reduce) {
        .btn { transition: none; }
        .btn:hover { transform: none; }
      }
    </style>
  </head>
  <body>
    <header class="site-header">
      <p class="brand"><a href="/">boardpost</a></p>
    </header>
    <main>
      <h1>Something went wrong.</h1>
      <p>The board hit an error on our side. Try again in a moment.</p>
      <div class="actions">
        <a class="btn" href="/">Go to the board</a>
      </div>
    </main>
  </body>
</html>
`;
