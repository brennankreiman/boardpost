import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { routeRequest } from "../worker/router.js";

function fakeAssets() {
  const calls = [];
  return {
    calls,
    fetch: async (request) => {
      calls.push(new URL(request.url).pathname);
      return new Response("asset", { status: 200 });
    },
  };
}

function fakeHandlers() {
  const calls = [];
  return {
    calls,
    submissions: async (request) => {
      calls.push({ method: request.method, path: new URL(request.url).pathname });
      return Response.json({ ok: true }, { status: 201 });
    },
  };
}

const host = "https://board.example";

describe("routeRequest", () => {
  it("sends POST /api/submissions to the submission handler", async () => {
    const env = { ASSETS: fakeAssets() };
    const handlers = fakeHandlers();
    const res = await routeRequest(new Request(`${host}/api/submissions`, { method: "POST", body: "{}" }), env, handlers);
    assert.equal(res.status, 201);
    assert.deepEqual(handlers.calls, [{ method: "POST", path: "/api/submissions" }]);
    assert.deepEqual(env.ASSETS.calls, []);
  });

  it("sends the preflight for /api/submissions to the handler, which owns CORS", async () => {
    const env = { ASSETS: fakeAssets() };
    const handlers = fakeHandlers();
    await routeRequest(new Request(`${host}/api/submissions`, { method: "OPTIONS" }), env, handlers);
    assert.deepEqual(handlers.calls, [{ method: "OPTIONS", path: "/api/submissions" }]);
  });

  it("returns a JSON 404 for unknown /api paths and never serves an asset there", async () => {
    for (const path of ["/api", "/api/", "/api/events", "/api/submissions/extra"]) {
      const env = { ASSETS: fakeAssets() };
      const handlers = fakeHandlers();
      const res = await routeRequest(new Request(`${host}${path}`), env, handlers);
      assert.equal(res.status, 404, path);
      assert.deepEqual(await res.json(), { error: "Not found" });
      assert.deepEqual(env.ASSETS.calls, [], path);
      assert.deepEqual(handlers.calls, [], path);
    }
  });

  it("falls through to the assets binding for non-API paths", async () => {
    const env = { ASSETS: fakeAssets() };
    const handlers = fakeHandlers();
    const res = await routeRequest(new Request(`${host}/missing.html`), env, handlers);
    assert.equal(await res.text(), "asset");
    assert.deepEqual(env.ASSETS.calls, ["/missing.html"]);
    assert.deepEqual(handlers.calls, []);
  });

  it("keeps today's behavior on the legacy Worker with no assets binding", async () => {
    const handlers = fakeHandlers();
    await routeRequest(new Request(`${host}/`, { method: "POST", body: "{}" }), {}, handlers);
    await routeRequest(new Request(`${host}/submit`, { method: "OPTIONS" }), {}, handlers);
    assert.deepEqual(handlers.calls, [
      { method: "POST", path: "/" },
      { method: "OPTIONS", path: "/submit" },
    ]);
  });
});
