import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { routeRequest } from "../worker/router.js";
import worker from "../worker/index.js";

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
      assert.deepEqual(await res.json(), { error: { code: "not_found", message: "Not found." } });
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

  it("routes the API without ever touching ASSETS (POST / is no longer a submission URL)", async () => {
    const env = { ASSETS: fakeAssets() };
    const handlers = fakeHandlers();
    await routeRequest(new Request(`${host}/api/submissions`, { method: "POST", body: "{}" }), env, handlers);
    const root = await routeRequest(new Request(`${host}/`, { method: "POST", body: "{}" }), env, handlers);
    assert.deepEqual(handlers.calls, [{ method: "POST", path: "/api/submissions" }]);
    assert.equal(await root.text(), "asset");
    assert.deepEqual(env.ASSETS.calls, ["/"]);
  });

});

describe("worker default export", () => {
  it("routes through routeRequest: unknown /api paths 404, other misses reach ASSETS", async () => {
    const env = { ASSETS: fakeAssets() };
    const api = await worker.fetch(new Request(`${host}/api/nope`), env);
    assert.equal(api.status, 404);
    assert.deepEqual(await api.json(), { error: { code: "not_found", message: "Not found." } });

    const page = await worker.fetch(new Request(`${host}/missing.html`), env);
    assert.equal(await page.text(), "asset");
    assert.deepEqual(env.ASSETS.calls, ["/missing.html"]);
  });

  it("sends /api/submissions to the real submission handler", async () => {
    const env = { ASSETS: fakeAssets(), ALLOWED_ORIGINS: "https://board.example", GITHUB_TOKEN: "" };
    const res = await worker.fetch(
      new Request(`${host}/api/submissions`, { method: "OPTIONS", headers: { Origin: "https://board.example" } }),
      env
    );
    assert.equal(res.status, 204);
    assert.equal(res.headers.get("Access-Control-Allow-Origin"), "https://board.example");
    assert.deepEqual(env.ASSETS.calls, []);
  });


});
