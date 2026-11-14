import { callClaude } from "app-foundation/ai";
import type { Env } from "./types";

// Direct Anthropic Messages API client. Workers can fetch api.anthropic.com
// directly, so the retired Mac-tunnel API host is gone.

export const MODELS = {
  opus: "claude-opus-4-8",
  sonnet: "claude-sonnet-5",
  haiku: "claude-haiku-4-5-20251001",
} as const;

export interface AnthropicResult {
  text: string;
  usage?: { input_tokens: number; output_tokens: number };
}

export async function callAnthropic(
  env: Env,
  opts: {
    model: string;
    system?: string;
    user: string;
    maxTokens?: number;
    temperature?: number;
  },
): Promise<AnthropicResult> {
  if (!env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is not configured");

  // The shared caller builds the request and turns every provider failure into a friendly error.
  // Journal keeps the models, the settings and the trimming. 120 s keeps room for the slowest
  // model (the shared default is 60 s; the old code had no timeout at all).
  const result = await callClaude({
    key: env.ANTHROPIC_API_KEY,
    model: opts.model,
    system: opts.system,
    messages: [{ role: "user", content: opts.user }],
    maxTokens: opts.maxTokens ?? 1024,
    timeoutMs: 120000,
    ...(opts.temperature !== undefined ? { extraBody: { temperature: opts.temperature } } : {}),
  });
  return { text: result.text.trim(), usage: result.usage as AnthropicResult["usage"] };
}
