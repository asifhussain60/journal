import { callGemini as callSharedGemini } from "app-foundation/ai";
import type { Env } from "./types";

// Direct Google Gemini (Generative Language) API client. Mirrors the shape of
// worker/anthropic.ts so routes stay provider-agnostic ({ text, usage }).
// Gemini powers the editor's authoring operations (real-time /api/op).

export const GEMINI_MODELS = {
  // Fast, low-latency default for interactive authoring operations. Same price as
  // gemini-2.5-flash, which Google moves to this model on 2026-12-01.
  flash: "gemini-3.5-flash-lite",
} as const;

// These are deterministic rewrites, so thinking stays as low as each model allows.
// Gemini 3 models take a thinking level and gemini-3.5-flash-lite refuses
// thinkingBudget 0 with a 400 (checked live 2026-11-15); 3.8 Flash and Gemini 4 have
// no "minimal" level; 2.x models only know the budget.
export function thinkingFor(model: string): Record<string, unknown> {
  if (model.startsWith("gemini-2.")) return { thinkingBudget: 0 };
  if (model.startsWith("gemini-3.8") || model.startsWith("gemini-4")) return { thinkingLevel: "low" };
  return { thinkingLevel: "minimal" };
}

export interface GeminiResult {
  text: string;
  usage?: { input_tokens: number; output_tokens: number };
}

export async function callGemini(
  env: Env,
  opts: {
    model?: string;
    system?: string;
    user: string;
    maxTokens?: number;
    temperature?: number;
    // Structured-output mode: when set, Gemini returns strict JSON matching
    // responseSchema instead of free text, so callers don't need to parse
    // fragile freeform output (used for AI-drafted incident fields and
    // AI-generated interview questions).
    responseMimeType?: string;
    responseSchema?: object;
  },
): Promise<GeminiResult> {
  if (!env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY is not configured");
  const model = opts.model || env.GEMINI_MODEL || GEMINI_MODELS.flash;

  // The shared caller builds the request and turns every provider failure into a friendly error.
  // Journal keeps the model choice, the generation settings and the trimming. 120 s keeps room
  // for long rewrites (the shared default is 60 s; the old code had no timeout at all).
  const result = await callSharedGemini({
    key: env.GEMINI_API_KEY,
    model,
    system: opts.system,
    prompt: opts.user,
    responseSchema: opts.responseSchema as Record<string, unknown> | undefined,
    generationConfig: {
      temperature: opts.temperature ?? 0.4,
      maxOutputTokens: opts.maxTokens ?? 4096,
      // Thinking can spend the whole output budget on reasoning and return empty
      // text, so it stays at the model's lowest setting for a direct, fast answer.
      thinkingConfig: thinkingFor(model),
      ...(opts.responseMimeType ? { responseMimeType: opts.responseMimeType } : {}),
    },
    timeoutMs: 120000,
  });
  const text = result.text.trim();
  if (!text && result.finishReason && result.finishReason !== "STOP") {
    throw new Error(`Gemini returned no text (finishReason: ${result.finishReason})`);
  }
  const meta = result.usage as { promptTokenCount?: number; candidatesTokenCount?: number } | undefined;
  return {
    text,
    usage: meta ? { input_tokens: meta.promptTokenCount ?? 0, output_tokens: meta.candidatesTokenCount ?? 0 } : undefined,
  };
}

// Voice guard — distilled from content/babu-memoir/_system/voice-fingerprint-light.md.
// SYNC POINT: if the fingerprint's hard rules change, update this constant.
// Prepended to every prose-mutating operation so Gemini never breaks voice.
export const VOICE_GUARD = `You are helping Asif edit his memoir "What I Wish Babu Taught Me".
Asif IS "Babu" — a 54-year-old narrator writing to his children. The arc is always
experience → ownership → wisdom, never accusation → justification → superiority. Pain is
curriculum, not cruelty; the narrator is a student, never a victim. Parents are complex, never
villains.

HARD RULES (never violate):
- No em dashes. No semicolons. No markdown. No emojis.
- Banned words: trauma, toxic, narcissist, boundaries, triggered, journey, growth, healing,
  incredibly, absolutely, literally, and all therapy/self-help/corporate/AI-sounding phrasing.
- Preferred vocabulary DNA: damage, confusion, hunger, brace, currency, grammar, curriculum,
  arsenal, steady.
- Single Urdu/Arabic words are never glossed inline; multi-word phrases may get a short
  parenthetical gloss.
- Paragraphs stay 2 to 4 sentences. Vary sentence openers (not every sentence starts with "I").
  Dry, restrained humor only.

Preserve Asif's meaning and facts exactly. Return ONLY the rewritten prose with no preamble,
labels, quotes, or commentary.`;
