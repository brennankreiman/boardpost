import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { decodeBase64Utf8, encodeBase64Utf8 } from "../public/lib/base64-utf8.js";

describe("base64-utf8", () => {
  const samples = ["plain ascii", "Sea Otter Classic — Gran Fondo", "Vélo Québec · Tour de l’Île", "🚲 Crit 2027", ""];

  it("round-trips UTF-8 text", () => {
    for (const text of samples) assert.equal(decodeBase64Utf8(encodeBase64Utf8(text)), text);
  });

  it("matches Node's own UTF-8 base64 in both directions", () => {
    for (const text of samples) {
      const node = Buffer.from(text, "utf8").toString("base64");
      assert.equal(encodeBase64Utf8(text), node);
      assert.equal(decodeBase64Utf8(node), text);
    }
  });

  it("ignores the newlines GitHub inserts every 60 characters", () => {
    const text = "Sea Otter Classic — Gran Fondo ".repeat(5);
    const wrapped = Buffer.from(text, "utf8").toString("base64").replace(/.{60}/g, "$&\n");
    assert.equal(decodeBase64Utf8(wrapped), text);
  });

  it("throws on bytes that are not valid UTF-8 instead of mangling them", () => {
    assert.throws(() => decodeBase64Utf8(Buffer.from([0xff, 0xfe]).toString("base64")));
  });
});
