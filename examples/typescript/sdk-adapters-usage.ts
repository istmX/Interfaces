/**
 * 1-Line Multi-SDK Usage Reference (`utils/fallback-provider.ts` + `utils/provider-adapters.ts`).
 *
 * Mixes Google Gemini, OpenAI, Anthropic, Groq, xAI Grok, Vercel AI SDK,
 * LangChain, and LangGraph into a single unified fallback chain.
 */

import OpenAI from "openai";
import Anthropic from "@anthropic-ai/sdk";
import Groq from "groq-sdk";
import { generateText } from "ai";
import { openai as vercelOpenAI } from "@ai-sdk/openai";
import { ChatOpenAI } from "@langchain/openai";
import {
  createFallback,
  LeastFailuresRoutingStrategy,
} from "../../packages/typescript/reliability/model-fallback/src/fallback-provider";
import {
  fromAnthropic,
  fromGemini,
  fromGroq,
  fromLangChain,
  fromOpenAI,
  fromVercelAI,
  fromXAI,
  type AdapterInput,
  type NormalizedAIResponse,
} from "../../packages/typescript/reliability/model-fallback/src/provider-adapters";

const openai = new OpenAI();
const xai = new OpenAI({
  apiKey: process.env.XAI_API_KEY,
  baseURL: "https://api.x.ai/v1",
});
const anthropic = new Anthropic();
const groq = new Groq();
const lcModel = new ChatOpenAI({ model: "gpt-4o-mini" });

/**
 * Every provider returns `NormalizedAIResponse` (`{ text, usage, raw }`).
 */
export const ai = createFallback<AdapterInput, NormalizedAIResponse>({
  timeoutMs: 12_000,
  retry: { maxRetries: 1, baseDelayMs: 250, maxDelayMs: 5_000 },
  health: { enabled: true, failureThreshold: 3, cooldownMs: 30_000 },
  routingStrategy: new LeastFailuresRoutingStrategy(),
  providers: [
    fromGemini({ model: "gemini-3.5-flash-lite" }),
    fromOpenAI(openai, { model: "gpt-4o-mini" }),
    fromAnthropic(anthropic, { model: "claude-sonnet-4-20250514" }),
    fromGroq(groq, { model: "qwen/qwen3.8-27b" }),
    fromXAI(xai, { model: "grok-3-mini" }),
    fromVercelAI({
      model: "gpt-4o-mini",
      sdkModel: vercelOpenAI("gpt-4o-mini"),
      generateText,
    }),
    fromLangChain(lcModel, { model: "gpt-4o-mini" }),
  ],
});

/**
 * Direct usage in an application route or service.
 */
export async function runDirect(prompt: string) {
  const result = await ai.execute({
    system: "Be concise.",
    prompt,
  });

  return {
    text: result.data.text,
    usage: result.data.usage,
    provider: result.providerId,
    model: result.model,
    fallbackUsed: result.fallbackUsed,
    latencyMs: result.latencyMs,
  };
}

/**
 * LangGraph node wrapper using the same unified fallback engine.
 */
export async function langGraphModelNode(state: { prompt: string }) {
  const result = await ai.execute(state.prompt);
  return {
    answer: result.data.text,
    usage: result.data.usage,
    providerUsed: result.providerId,
  };
}
