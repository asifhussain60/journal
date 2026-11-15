// Pins what the journal AI routes send to Claude and Gemini and what they answer, before the move
// onto the shared AI caller. fetch is stubbed (nothing reaches a provider).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import worker from "../index";
import type { Env } from "../types";

const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
const fetchHandler = worker.fetch as unknown as (request: Request, env: Env, ctx: ExecutionContext) => Promise<Response>;
const realFetch = globalThis.fetch;

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    ASSETS: { fetch: async () => new Response("asset") } as unknown as Fetcher,
    CHAPTERS_KV: {} as KVNamespace,
    ANTHROPIC_API_KEY: "test-anthropic",
    GEMINI_API_KEY: "test-gemini",
    CF_ACCESS_TEAM_DOMAIN: "little-team.cloudflareaccess.com",
    CF_ACCESS_AUD: "aud-tag",
    ALLOWED_EDITORS: "editor@example.test",
    DEV_AUTH_BYPASS: "true",
    DEV_USER_EMAIL: "editor@example.test",
    ...overrides,
  };
}
const post = (path: string, payload: unknown, env: Env = makeEnv()) =>
  fetchHandler(new Request(`https://journal.test${path}`, { method: "POST", body: JSON.stringify(payload) }), env, ctx);
const answer = async (res: Response) => ({ status: res.status, body: await res.json() as Record<string, any> });

interface Seen { url: string; headers: Record<string, string>; body: any }
let seen: Seen[];
let reply: () => Response | Promise<Response>;
beforeEach(() => {
  seen = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push({ url: String(input), headers: Object.fromEntries(new Headers(init?.headers).entries()), body: JSON.parse(String(init?.body)) });
    return reply();
  }) as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; });

const claudeReply = (text: string) => () => Response.json({ content: [{ type: "text", text }], usage: { input_tokens: 3, output_tokens: 5 } });
const geminiReply = (text: string, extra: Record<string, unknown> = {}) => () =>
  Response.json({ candidates: [{ content: { parts: [{ text }] }, finishReason: "STOP", ...extra }], usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 9 } });
const CLAUDE_HEADERS = { "x-api-key": "test-anthropic", "anthropic-version": "2023-06-01", "content-type": "application/json" };
const GEMINI_HEADERS = { "x-goog-api-key": "test-gemini", "content-type": "application/json" };
const GEMINI_URL = (m: string) => `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`;

describe("Claude routes: what is sent and returned", () => {
  it("refine", async () => {
    reply = claudeReply("  refined prose \n");
    expect(await answer(await post("/api/refine", { text: "raw" }))).toEqual({ status: 200, body: { ok: true, refined: "refined prose", usage: { input_tokens: 3, output_tokens: 5 } } });
    expect(seen).toHaveLength(1);
    expect(seen[0].url).toBe("https://api.anthropic.com/v1/messages");
    expect(seen[0].headers).toMatchObject(CLAUDE_HEADERS);
    expect(seen[0].body).toEqual({
      model: "claude-sonnet-5", max_tokens: 2048, temperature: 0.4,
      system: expect.stringContaining("You refine memoir prose"),
      messages: [{ role: "user", content: "raw" }],
    });
  });
  it("chat (no temperature, optional system)", async () => {
    reply = claudeReply("hi");
    expect(await answer(await post("/api/chat", { prompt: "hello", system: "be brief" }))).toEqual({ status: 200, body: { ok: true, reply: "hi", usage: { input_tokens: 3, output_tokens: 5 } } });
    expect(seen[0].body).toEqual({ model: "claude-opus-4-8", max_tokens: 2048, system: "be brief", messages: [{ role: "user", content: "hello" }] });
    await post("/api/chat", { prompt: "hello" });
    expect(seen[1].body).toEqual({ model: "claude-opus-4-8", max_tokens: 2048, messages: [{ role: "user", content: "hello" }] });
  });
  it("voice test", async () => {
    reply = claudeReply('{"voice":"ok"}');
    expect(await answer(await post("/api/voice-test", {}))).toEqual({ status: 200, body: { ok: true, result: '{"voice":"ok"}' } });
    expect(seen[0].body).toEqual({ model: "claude-haiku-4-5-20251001", max_tokens: 64, messages: [{ role: "user", content: 'Reply with exactly: {"voice":"ok"}' }] });
  });
  it("theme swatches", async () => {
    reply = claudeReply('["#fff"]');
    expect((await answer(await post("/api/theme-swatches", { prompt: "warm" }))).body.swatches).toBe('["#fff"]');
    expect(seen[0].body).toMatchObject({ model: "claude-haiku-4-5-20251001", max_tokens: 256, temperature: 0.7, messages: [{ role: "user", content: "warm" }] });
  });
  it("theme review", async () => {
    reply = claudeReply("fine");
    expect((await answer(await post("/api/theme-review", { tokens: { a: 1 } }))).body.review).toBe("fine");
    expect(seen[0].body).toMatchObject({ model: "claude-sonnet-5", max_tokens: 1024, messages: [{ role: "user", content: `Review these theme tokens:\n${JSON.stringify({ a: 1 }, null, 2)}` }] });
    expect(seen[0].body.temperature).toBeUndefined();
  });
  it("joins only the text blocks", async () => {
    reply = () => Response.json({ content: [{ type: "text", text: " a" }, { type: "tool_use" }, { type: "text", text: "b " }] });
    expect((await answer(await post("/api/chat", { prompt: "x" }))).body.reply).toBe("a" + "b");
  });
});

describe("Claude routes: errors (the route answers 502 with the message)", () => {
  it("provider refusal", async () => {
    reply = () => new Response("boom body", { status: 500 });
    expect(await answer(await post("/api/refine", { text: "raw" }))).toEqual({ status: 502, body: { ok: false, error: "Claude is having trouble. Please try again shortly." } });
  });
  it("network failure", async () => {
    reply = () => { throw new TypeError("net down"); };
    expect(await answer(await post("/api/refine", { text: "raw" }))).toEqual({ status: 502, body: { ok: false, error: "Claude could not be reached. Please try again." } });
  });
  it("missing key makes no call", async () => {
    expect(await answer(await post("/api/refine", { text: "raw" }, makeEnv({ ANTHROPIC_API_KEY: "" })))).toEqual({ status: 502, body: { ok: false, error: "ANTHROPIC_API_KEY is not configured" } });
    expect(seen).toHaveLength(0);
  });
});

describe("Gemini routes: what is sent and returned", () => {
  it("op uses the default model, thinking at its lowest level, and trims", async () => {
    reply = geminiReply("  rewritten \n");
    expect(await answer(await post("/api/op", { op: "refine", text: "orig", hint: "tighter" }))).toEqual({ status: 200, body: { ok: true, op: "refine", result: "rewritten", usage: { input_tokens: 7, output_tokens: 9 } } });
    expect(seen[0].url).toBe(GEMINI_URL("gemini-3.5-flash-lite"));
    expect(seen[0].headers).toMatchObject(GEMINI_HEADERS);
    expect(seen[0].body).toEqual({
      contents: [{ role: "user", parts: [{ text: "orig" }] }],
      systemInstruction: { parts: [{ text: expect.stringContaining("Additional direction from Asif: tighter") }] },
      generationConfig: { temperature: 0.3, maxOutputTokens: 2048, thinkingConfig: { thinkingLevel: "minimal" } },
    });
  });
  it("GEMINI_MODEL overrides the default", async () => {
    reply = geminiReply("x");
    await post("/api/op", { op: "split", text: "orig" }, makeEnv({ GEMINI_MODEL: "gemini-custom" }));
    expect(seen[0].url).toBe(GEMINI_URL("gemini-custom"));
    expect(seen[0].body.generationConfig.temperature).toBe(0.1);
  });
  it("an overriding model gets a thinking setting it accepts", async () => {
    reply = geminiReply("x");
    await post("/api/op", { op: "split", text: "orig" }, makeEnv({ GEMINI_MODEL: "gemini-3.8-flash" }));
    expect(seen[0].body.generationConfig.thinkingConfig).toEqual({ thinkingLevel: "low" });
    await post("/api/op", { op: "split", text: "orig" }, makeEnv({ GEMINI_MODEL: "gemini-2.5-flash" }));
    expect(seen[1].body.generationConfig.thinkingConfig).toEqual({ thinkingBudget: 0 });
  });
  it("incident draft sends the response schema and returns the parsed draft", async () => {
    reply = geminiReply(JSON.stringify({ title: "T", era: "E", themes: "a", emotional_arc: "b", takeaway: "c", told_in: "", refs: "", connections: "", status: "" }));
    const res = await answer(await post("/api/incident-draft", { rawText: "something happened" }));
    expect(res.status).toBe(200);
    expect(res.body.draft.title).toBe("T");
    expect(seen[0].url).toBe(GEMINI_URL("gemini-3.5-flash-lite"));
    const cfg = seen[0].body.generationConfig;
    expect(cfg).toMatchObject({ temperature: 0.5, maxOutputTokens: 1024, thinkingConfig: { thinkingLevel: "minimal" }, responseMimeType: "application/json" });
    expect(cfg.responseSchema).toMatchObject({ type: "object" });
    expect(seen[0].body.contents[0].parts[0].text).toContain("something happened");
  });
  it("interview questions", async () => {
    reply = geminiReply(JSON.stringify({ questions: ["one?", " ", "two?"] }));
    expect(await answer(await post("/api/interview-questions", { chapterTitle: "Ch", paragraphText: "para" }))).toEqual({ status: 200, body: { ok: true, questions: ["one?", "two?"] } });
    expect(seen[0].body.generationConfig).toMatchObject({ temperature: 0.6, maxOutputTokens: 512, thinkingConfig: { thinkingLevel: "minimal" }, responseMimeType: "application/json", responseSchema: { type: "object" } });
    expect(seen[0].body.contents[0].parts[0].text).toBe("Chapter: Ch\n\nCurrent paragraph:\npara");
  });
});

describe("Gemini routes: errors", () => {
  it("provider refusal", async () => {
    reply = () => new Response("quota gone", { status: 429 });
    expect(await answer(await post("/api/op", { op: "refine", text: "orig" }))).toEqual({ status: 502, body: { ok: false, error: "Gemini is busy right now. Please try again in a moment." } });
  });
  it("network failure", async () => {
    reply = () => { throw new TypeError("net down"); };
    expect(await answer(await post("/api/op", { op: "refine", text: "orig" }))).toEqual({ status: 502, body: { ok: false, error: "Gemini could not be reached. Please try again." } });
  });
  it("missing key makes no call", async () => {
    expect(await answer(await post("/api/op", { op: "refine", text: "orig" }, makeEnv({ GEMINI_API_KEY: "" })))).toEqual({ status: 502, body: { ok: false, error: "GEMINI_API_KEY is not configured" } });
    expect(seen).toHaveLength(0);
  });
  it("no text with a bad finish reason", async () => {
    reply = () => Response.json({ candidates: [{ content: { parts: [] }, finishReason: "SAFETY" }] });
    expect(await answer(await post("/api/op", { op: "refine", text: "orig" }))).toEqual({ status: 502, body: { ok: false, error: "Gemini returned no text (finishReason: SAFETY)" } });
  });
  it("no text with a normal finish reason", async () => {
    reply = () => Response.json({ candidates: [{ content: { parts: [{ text: "  " }] }, finishReason: "STOP" }] });
    expect(await answer(await post("/api/op", { op: "refine", text: "orig" }))).toEqual({ status: 502, body: { ok: false, error: "Gemini returned no text" } });
  });
});
