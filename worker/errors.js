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

export const ERROR_PAGE = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex" />
    <title>Something went wrong — boardpost</title>
    <link rel="stylesheet" href="/fonts/fonts.css" />
    <style>
      body {
        margin: 0;
        min-height: 100vh;
        font-family: "DM Sans", system-ui, sans-serif;
        color: #12160f;
        background: linear-gradient(180deg, #f3f7ee, #cfdcbc);
      }
      main { max-width: 36rem; padding: 4rem 1.5rem; margin: 0 auto; }
      .brand { font-family: "Syne", system-ui, sans-serif; font-weight: 700; margin: 0 0 3rem; }
      .brand a { color: inherit; text-decoration: none; }
      h1 { font-family: "Syne", system-ui, sans-serif; font-size: 2rem; line-height: 1.15; margin: 0 0 1rem; }
      p { color: #4a5842; line-height: 1.5; }
      .btn {
        display: inline-block;
        margin-top: 1rem;
        padding: 0.75rem 1.25rem;
        border-radius: 999px;
        background: #c8f135;
        color: #15200c;
        font-weight: 600;
        text-decoration: none;
      }
      .btn:hover { background: #d8ff4f; }
      .btn:focus-visible, .brand a:focus-visible { outline: 3px solid #1f2a18; outline-offset: 3px; }
    </style>
  </head>
  <body>
    <main>
      <p class="brand"><a href="/">boardpost</a></p>
      <h1>Something went wrong.</h1>
      <p>The board hit an error on our side. Try again in a moment.</p>
      <a class="btn" href="/">Go to the board</a>
    </main>
  </body>
</html>
`;
