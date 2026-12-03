/**
 * Runnable example: Google Gemini (primary) -> Groq (fallback)
 *
 * Usage:
 *   1. Copy `.env.example` or export keys in your shell:
 *        $env:GEMINI_API_KEY="your-gemini-key"
 *        $env:GROQ_API_KEY="your-groq-key"
 *   2. Run with tsx:
 *        pnpm dlx tsx examples/typescript/model-fallback-gemini-groq.ts
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createFallback,
  type ProviderContext,
} from "../../packages/typescript/reliability/model-fallback/src/fallback-provider";

function loadRootEnv(): void {
  const currentDir = dirname(fileURLToPath(import.meta.url));
  const envPath = resolve(currentDir, "../../.env");
  if (!existsSync(envPath)) return;

  for (const rawLine of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    const val = line.slice(eqIndex + 1).trim().replace(/^["']|["']$/g, "");
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

loadRootEnv();

interface ChatInput {
  prompt: string;
}

function httpError(status: number, headers: Headers, body: string): Error {
  return Object.assign(new Error(`HTTP ${status}: ${body.slice(0, 180)}`), {
    status,
    headers,
  });
}

async function callGemini(
  input: ChatInput,
  ctx: ProviderContext
): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw Object.assign(new Error("Missing GEMINI_API_KEY"), { status: 401 });
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${ctx.model}:generateContent`;
  const res = await fetch(url, {
    method: "POST",
    signal: ctx.signal,
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({
      contents: [{ parts: [{ text: input.prompt }] }],
    }),
  });

  if (!res.ok) {
    throw httpError(res.status, res.headers, await res.text());
  }

  const json = (await res.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string; thought?: boolean }> };
    }>;
  };
  const parts = json.candidates?.[0]?.content?.parts ?? [];
  return parts
    .filter((part) => !part.thought && typeof part.text === "string")
    .map((part) => part.text as string)
    .join("");
}

async function callGroq(
  input: ChatInput,
  ctx: ProviderContext
): Promise<string> {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    throw Object.assign(new Error("Missing GROQ_API_KEY"), { status: 401 });
  }

  const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    signal: ctx.signal,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: ctx.model,
      messages: [{ role: "user", content: input.prompt }],
    }),
  });

  if (!res.ok) {
    throw httpError(res.status, res.headers, await res.text());
  }

  const json = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  return json.choices?.[0]?.message?.content ?? "";
}

const ai = createFallback<ChatInput, string>({
  timeoutMs: 12_000,
  retry: { maxRetries: 1, baseDelayMs: 300, maxDelayMs: 5_000 },
  health: { enabled: true, failureThreshold: 3, cooldownMs: 30_000 },
  hooks: {
    onAttemptStart: ({ providerId, model, attempt }) => {
      console.log(`[attempt] ${providerId} (${model}) #${attempt}`);
    },
    onFallback: ({ fromProviderId, toProviderId, reason }) => {
      console.warn(`[fallback] ${fromProviderId} -> ${toProviderId} (${reason})`);
    },
  },
  providers: [
    {
      id: "gemini",
      model: "gemini-3.5-flash-lite",
      execute: callGemini,
    },
    {
      id: "groq",
      model: "llama-3.3-70b-versatile",
      execute: callGroq,
    },
  ],
});

async function main() {
  const result = await ai.execute({
    prompt: "Explain circuit breakers in one crisp sentence.",
  });

  console.log("\n--- Result ---");
  console.log("Provider:", result.providerId, `(${result.model})`);
  console.log("Fallback used:", result.fallbackUsed);
  console.log("Latency:", `${result.latencyMs}ms`);
  console.log("Output:", result.data);
  console.log("Health:", ai.getHealthSnapshot());
}

main().catch((err) => {
  console.error("Failed:", err);
  process.exit(1);
});
