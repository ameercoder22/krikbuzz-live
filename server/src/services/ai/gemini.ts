import type { ZodType, ZodTypeDef } from 'zod';
import { DEFAULT_GEMINI_MODEL, env } from '../../config/env.js';
import { takeDailyBudget, type AiPurpose } from './budget.js';

const API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
export const GEMINI_TIMEOUT_MS = 3000;
const RATE_LIMIT_COOLDOWN_MS = 15_000;

/** Thrown whenever a usable AI answer is not available. Every caller has a non-AI fallback. */
export class AiUnavailableError extends Error {
  constructor(reason: string) {
    super(`Gemini unavailable: ${reason}`);
    this.name = 'AiUnavailableError';
  }
}

export interface GeminiJsonRequest<T> {
  purpose: AiPurpose;
  /** Trusted instructions. */
  system: string;
  /** Untrusted or match data, always sent as JSON so it cannot pass as instructions. */
  input: unknown;
  /** Response shape in Gemini's schema format. */
  responseSchema: Record<string, unknown>;
  /** The same shape checked again on our side. */
  validate: ZodType<T, ZodTypeDef, unknown>;
  maxOutputTokens?: number;
  temperature?: number;
}

let activeModel = env.GEMINI_MODEL;
let cooldownUntil = 0;

export function resetGeminiState(): void {
  activeModel = env.GEMINI_MODEL;
  cooldownUntil = 0;
}

export function isGeminiConfigured(): boolean {
  return env.GEMINI_API_KEY.length > 0;
}

function post(model: string, body: string, signal: AbortSignal): Promise<Response> {
  return fetch(`${API_BASE}/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    // The key travels in a header, never in the URL, so it cannot end up in URL logs.
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
    body,
    signal,
  });
}

/**
 * The only place that talks to Gemini. Returns validated JSON or throws AiUnavailableError.
 * Error messages never contain the key, the prompt or the model's raw output.
 */
export async function generateJson<T>(req: GeminiJsonRequest<T>): Promise<T> {
  if (!isGeminiConfigured()) throw new AiUnavailableError('no API key configured');
  if (Date.now() < cooldownUntil) throw new AiUnavailableError('cooling down after a rate limit');
  if (!(await takeDailyBudget(req.purpose))) {
    throw new AiUnavailableError(`daily ${req.purpose} cap reached`);
  }

  const body = JSON.stringify({
    systemInstruction: { parts: [{ text: req.system }] },
    contents: [{ role: 'user', parts: [{ text: JSON.stringify(req.input) }] }],
    generationConfig: {
      temperature: req.temperature ?? 0,
      maxOutputTokens: req.maxOutputTokens ?? 200,
      responseMimeType: 'application/json',
      responseSchema: req.responseSchema,
    },
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS);
  try {
    let res = await post(activeModel, body, controller.signal);
    if (res.status === 404 && activeModel !== DEFAULT_GEMINI_MODEL) {
      console.warn(`Gemini model "${activeModel}" not found; using "${DEFAULT_GEMINI_MODEL}"`);
      activeModel = DEFAULT_GEMINI_MODEL;
      res = await post(activeModel, body, controller.signal);
    }
    if (res.status === 429) {
      cooldownUntil = Date.now() + RATE_LIMIT_COOLDOWN_MS;
    }
    if (!res.ok) throw new AiUnavailableError(`HTTP ${res.status}`);

    const payload = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text = payload.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
    const parsed = req.validate.safeParse(JSON.parse(text));
    if (!parsed.success) throw new AiUnavailableError('response did not match the schema');
    return parsed.data;
  } catch (err) {
    if (err instanceof AiUnavailableError) throw err;
    if (controller.signal.aborted) throw new AiUnavailableError('timed out');
    if (err instanceof SyntaxError) throw new AiUnavailableError('response was not valid JSON');
    throw new AiUnavailableError('network error');
  } finally {
    clearTimeout(timer);
  }
}
