import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const page = (name) => readFile(path.join(root, "public", name), "utf8");

describe("index.html copy (B7, PO-approved wording)", () => {
  it("has the approved tagline", async () => {
    assert.match(await page("index.html"), /<p class="tagline">Upcoming events, with dates, deadlines and signup links\.<\/p>/);
  });

  it("has a site footer with About, review, Contact and Privacy, and the contact address as a mailto link", async () => {
    const html = await page("index.html");
    const start = html.indexOf('<footer class="site-footer">');
    // Collapse the markup's line wrapping, so sentences match as written.
    const footer = html.slice(start, html.indexOf("</footer>", start)).replace(/\s+/g, " ");
    for (const heading of ["About", "How listings are reviewed", "Contact", "Privacy"]) {
      assert.ok(footer.includes(`>${heading}</h2>`), heading);
    }
    assert.ok(footer.includes('<a href="mailto:hello@boardpost.app">hello@boardpost.app</a>'));
    assert.ok(footer.includes("Approved events usually show up within a few days."));
    assert.ok(footer.includes("Cloudflare Web Analytics"));
    assert.ok(footer.includes("© 2026 boardpost"));
  });
});

describe("theme-preview.html", () => {
  it("is kept out of search results", async () => {
    assert.match(await page("theme-preview.html"), /<meta name="robots" content="noindex" \/>/);
  });

  it("requests no third-party fonts (D36)", async () => {
    for (const name of ["index.html", "404.html", "theme-preview.html"]) {
      assert.doesNotMatch(await page(name), /fonts\.googleapis\.com|fonts\.gstatic\.com/, name);
    }
  });
});
