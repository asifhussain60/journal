// Pins the real sign-in path with signed Access tokens. These tests passed on the code from before
// the foundation move (verified at the time) and must keep passing after it.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import worker from "../index";
import type { Env } from "../types";

const TEAM = "little-team.cloudflareaccess.com";
const ISSUER = `https://${TEAM}`;
const AUD = "aud-tag";
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
const fetchHandler = worker.fetch as unknown as (request: Request, env: Env, ctx: ExecutionContext) => Promise<Response>;

const b64url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const text = (s: string) => b64url(new TextEncoder().encode(s));

let keys: CryptoKeyPair;
let otherKeys: CryptoKeyPair;
let jwk: JsonWebKey;
const realFetch = globalThis.fetch;

async function sign(claims: Record<string, unknown>, opts: { key?: CryptoKey; alg?: string } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const header = text(JSON.stringify({ alg: opts.alg ?? "RS256", kid: "k1", typ: "JWT" }));
  const payload = text(JSON.stringify({ iss: ISSUER, aud: [AUD], iat: now, exp: now + 300, email: "editor@example.test", ...claims }));
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", opts.key ?? keys.privateKey, new TextEncoder().encode(`${header}.${payload}`));
  return `${header}.${payload}.${b64url(signature)}`;
}

beforeAll(async () => {
  const params = { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" };
  keys = (await crypto.subtle.generateKey(params, true, ["sign", "verify"])) as CryptoKeyPair;
  otherKeys = (await crypto.subtle.generateKey(params, true, ["sign", "verify"])) as CryptoKeyPair;
  jwk = (await crypto.subtle.exportKey("jwk", keys.publicKey)) as JsonWebKey;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === `${ISSUER}/cdn-cgi/access/certs`) {
      return Response.json({ keys: [{ ...jwk, kid: "k1", alg: "RS256", use: "sig" }] });
    }
    return realFetch(input, init);
  }) as typeof fetch;
});
afterAll(() => { globalThis.fetch = realFetch; });

function makeEnv(): Env {
  return {
    ASSETS: { fetch: async () => new Response("asset") } as unknown as Fetcher,
    CHAPTERS_KV: {} as KVNamespace,
    ANTHROPIC_API_KEY: "x",
    GEMINI_API_KEY: "x",
    CF_ACCESS_TEAM_DOMAIN: TEAM,
    CF_ACCESS_AUD: AUD,
    ALLOWED_EDITORS: "Editor@Example.test",
  };
}
const me = (headers: Record<string, string>) => fetchHandler(new Request("https://journal.test/api/me", { headers }), makeEnv(), ctx);
const body = async (res: Response) => ({ status: res.status, body: await res.text() });

describe("journal sign-in with signed Access tokens", () => {
  it("accepts a valid token in the Access header", async () => {
    expect(await body(await me({ "Cf-Access-Jwt-Assertion": await sign({}) }))).toEqual({ status: 200, body: '{"ok":true,"email":"editor@example.test","isAdmin":true}' });
  });
  it("accepts a valid token in the CF_Authorization cookie", async () => {
    expect((await me({ cookie: `CF_Authorization=${await sign({})}` })).status).toBe(200);
  });
  it("keeps the email as issued and matches editors ignoring case", async () => {
    expect(await body(await me({ "Cf-Access-Jwt-Assertion": await sign({ email: "EDITOR@example.test" }) }))).toEqual({ status: 200, body: '{"ok":true,"email":"EDITOR@example.test","isAdmin":true}' });
  });
  it("treats a signed-in non-editor as a viewer", async () => {
    expect(await body(await me({ "Cf-Access-Jwt-Assertion": await sign({ email: "reader@example.test" }) }))).toEqual({ status: 200, body: '{"ok":true,"email":"reader@example.test","isAdmin":false}' });
  });
  it("refuses a token for another application, another team, the wrong key, an expired one, or one without an email", async () => {
    const now = Math.floor(Date.now() / 1000);
    for (const token of [
      await sign({ aud: ["other-app"] }),
      await sign({ iss: "https://other.cloudflareaccess.com" }),
      await sign({}, { key: otherKeys.privateKey }),
      await sign({ exp: now - 60, iat: now - 600 }),
      await sign({ email: undefined }),
    ]) {
      expect((await me({ "Cf-Access-Jwt-Assertion": token })).status).toBe(401);
    }
  });
  it("uses the header alone when it is present, even if a valid cookie is also sent", async () => {
    const res = await me({ "Cf-Access-Jwt-Assertion": await sign({ aud: ["other-app"] }), cookie: `CF_Authorization=${await sign({})}` });
    expect(res.status).toBe(401);
  });
});
