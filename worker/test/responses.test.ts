// Pins what the journal Worker answers today, so moving it onto the shared foundation is
// proved to change nothing a client can see (apart from the added x-request-id header).
import { env as testEnv } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import worker from "../index";
import type { Env } from "../types";

const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
const base = testEnv as unknown as { CHAPTERS_KV: KVNamespace };

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    ASSETS: { fetch: async (input: RequestInfo | URL) => new Response(`asset ${new URL(input instanceof Request ? input.url : String(input)).pathname}`, { headers: { "content-type": "text/html" } }) } as unknown as Fetcher,
    CHAPTERS_KV: base.CHAPTERS_KV,
    ANTHROPIC_API_KEY: "test-anthropic",
    GEMINI_API_KEY: "test-gemini",
    CF_ACCESS_TEAM_DOMAIN: "little-team.cloudflareaccess.com",
    CF_ACCESS_AUD: "aud-tag",
    ALLOWED_EDITORS: "editor@example.test",
    ...overrides,
  };
}
const asEditor = () => makeEnv({ DEV_AUTH_BYPASS: "true", DEV_USER_EMAIL: "editor@example.test" });
const asViewer = () => makeEnv({ DEV_AUTH_BYPASS: "true", DEV_USER_EMAIL: "viewer@example.test" });
// The handler is called the way the runtime calls it: request, env and the execution context.
const fetchHandler = worker.fetch as unknown as (request: Request, env: Env, ctx: ExecutionContext) => Promise<Response>;
const call = (path: string, env: Env, init: RequestInit = {}) => fetchHandler(new Request(`https://journal.test${path}`, init), env, ctx);

async function pinned(res: Response) {
  return { status: res.status, type: res.headers.get("content-type"), body: await res.text() };
}

describe("journal Worker responses (pinned before the foundation move)", () => {
  it("health", async () => {
    expect(await pinned(await call("/health", makeEnv()))).toEqual({ status: 200, type: "application/json; charset=utf-8", body: '{"ok":true,"service":"journal","ts":null}' });
  });
  it("static pages go to the assets binding untouched", async () => {
    expect(await pinned(await call("/chapters/ch03", makeEnv()))).toEqual({ status: 200, type: "text/html", body: "asset /chapters/ch03" });
  });
  it("an API call with no sign-in is refused", async () => {
    expect(await pinned(await call("/api/me", makeEnv()))).toEqual({ status: 401, type: "application/json; charset=utf-8", body: '{"ok":false,"error":"unauthorized"}' });
  });
  it("an API call with the plain Access email header but no signed token is refused", async () => {
    const res = await call("/api/me", makeEnv(), { headers: { "Cf-Access-Authenticated-User-Email": "editor@example.test" } });
    expect(res.status).toBe(401);
  });
  it("an API call is refused when Access is not configured", async () => {
    const res = await call("/api/me", makeEnv({ CF_ACCESS_AUD: "" }), { headers: { "Cf-Access-Jwt-Assertion": "x.y.z" } });
    expect(res.status).toBe(401);
  });
  it("who am I, as editor and as viewer", async () => {
    expect(await pinned(await call("/api/me", asEditor()))).toEqual({ status: 200, type: "application/json; charset=utf-8", body: '{"ok":true,"email":"editor@example.test","isAdmin":true}' });
    expect(await pinned(await call("/api/me", asViewer()))).toEqual({ status: 200, type: "application/json; charset=utf-8", body: '{"ok":true,"email":"viewer@example.test","isAdmin":false}' });
  });
  it("reference data", async () => {
    expect(await pinned(await call("/api/reference-data/glossary", asViewer()))).toEqual({ status: 200, type: "application/json; charset=utf-8", body: '{"ok":true,"name":"glossary","data":{}}' });
    expect((await call("/api/reference-data/Bad_Name", asViewer())).status).toBe(400);
  });
  it("chapter text from KV, and its not-found answers", async () => {
    expect(await pinned(await call("/api/chapter/nope", asViewer()))).toEqual({ status: 404, type: "application/json; charset=utf-8", body: '{"ok":false,"error":"unknown chapter"}' });
  });
  it("a viewer cannot reach write or AI routes", async () => {
    expect(await pinned(await call("/api/refine", asViewer(), { method: "POST", body: "{}" }))).toEqual({ status: 403, type: "application/json; charset=utf-8", body: '{"ok":false,"error":"viewer role is read-only"}' });
  });
  it("wrong method and unknown route", async () => {
    expect(await pinned(await call("/api/refine", asEditor()))).toEqual({ status: 405, type: "application/json; charset=utf-8", body: '{"ok":false,"error":"method not allowed"}' });
    expect(await pinned(await call("/api/nothing-here", asEditor()))).toEqual({ status: 404, type: "application/json; charset=utf-8", body: '{"ok":false,"error":"not found"}' });
  });
  it("each response now carries a request id, and one JSON log line is written per request", async () => {
    const seen: unknown[] = [];
    const original = console.log;
    console.log = (...args: unknown[]) => { seen.push(args[0]); };
    try {
      const res = await call("/health", makeEnv(), { headers: { "cf-ray": "ray-123" } });
      expect(res.headers.get("x-request-id")).toBe("ray-123");
    } finally {
      console.log = original;
    }
    expect(seen).toContainEqual(expect.objectContaining({ event: "request", app: "journal", request_id: "ray-123", path: "/health", status: 200 }));
  });
  it("an unexpected failure is still handed to the runtime, as before the move", async () => {
    const broken = makeEnv({ ASSETS: { fetch: async () => { throw new Error("assets down"); } } as unknown as Fetcher });
    await expect(call("/some-page", broken)).rejects.toThrow("assets down");
  });
  it("sends no security headers today (the move must not add any)", async () => {
    const res = await call("/health", makeEnv());
    for (const h of ["strict-transport-security", "x-frame-options", "content-security-policy", "referrer-policy", "x-content-type-options"]) expect(res.headers.get(h)).toBeNull();
  });
});
