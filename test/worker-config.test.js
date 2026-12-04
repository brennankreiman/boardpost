import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Strip // and /* *\/ comments outside strings, then trailing commas, so JSON.parse can read JSONC. */
function parseJsonc(text) {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === "\\") out += text[++i];
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
      out += c;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i + 2) + 1;
    } else {
      out += c;
    }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

function listFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? listFiles(full) : [full];
  });
}

const config = parseJsonc(readFileSync(path.join(root, "wrangler.jsonc"), "utf8"));

describe("wrangler.jsonc static assets", () => {
  it("serves public/ through the ASSETS binding", () => {
    assert.equal(config.assets?.directory, "./public");
    assert.equal(config.assets?.binding, "ASSETS");
  });

  it("runs the Worker first for /api/* so assets never shadow the API", () => {
    assert.ok(Array.isArray(config.assets?.run_worker_first));
    assert.ok(config.assets.run_worker_first.includes("/api/*"));
  });

  it("has no public/api folder that the Worker-first rule would hide", () => {
    assert.equal(existsSync(path.join(root, "public", "api")), false);
  });

  it("keeps public/ within the Workers static-assets limits (20,000 files, 25 MiB each)", () => {
    const files = listFiles(path.join(root, "public"));
    assert.ok(files.length < 20000, `${files.length} files`);
    for (const file of files) {
      assert.ok(statSync(file).size <= 25 * 1024 * 1024, file);
    }
  });

  it("ignores OS junk in the asset upload", () => {
    const ignore = readFileSync(path.join(root, "public", ".assetsignore"), "utf8");
    assert.match(ignore, /^\.DS_Store$/m);
  });
});
