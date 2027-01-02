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
    // The year is set to the current one by app.js; 2026 is the no-JS fallback.
    assert.ok(footer.includes('© <span id="footer-year">2026</span> boardpost'));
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

describe("stylesheets", () => {
  it("have balanced braces (a lost } silently nests later rules in a media query)", async () => {
    for (const name of ["styles.css", "detail.css", "fonts/fonts.css"]) {
      const css = (await page(name)).replace(/\/\*[\s\S]*?\*\//g, "").replace(/"[^"]*"|'[^']*'/g, "");
      let depth = 0;
      for (const char of css) {
        if (char === "{") depth += 1;
        if (char === "}") depth -= 1;
        assert.ok(depth >= 0, `${name}: } without {`);
      }
      assert.equal(depth, 0, `${name}: unclosed {`);
    }
  });
});
