import { describe, expect, it, vi } from "vitest";
import {
  AdapterRegistry,
  createFallback,
  fromAnthropic,
  fromGemini,
  fromGroq,
  fromLangChain,
  fromOpenAI,
  fromVercelAI,
  fromXAI,
  type AdapterInput,
  type AnthropicClient,
  type LangChainRunnable,
  type NormalizedAIResponse,
  type OpenAICompatibleClient,
} from "../src/index";

describe("provider-adapters", () => {
  it("normalizes OpenAI, Groq, and xAI Grok clients and forwards AbortSignal", async () => {
    let seenSignal: AbortSignal | undefined;
    const mockOpenAI: OpenAICompatibleClient = {
      chat: {
        completions: {
          create: vi.fn(async (body, opts) => {
            seenSignal = opts?.signal;
            return {
              choices: [{ message: { content: `reply:${body.messages.at(-1)?.content}` } }],
              usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
            };
          }),
        },
      },
    };

    const engine = createFallback<AdapterInput, NormalizedAIResponse>({
      providers: [fromOpenAI(mockOpenAI, { model: "gpt-4o-mini" })],
    });

    const res = await engine.execute({ system: "sys", prompt: "hello" });
    expect(seenSignal).toBeInstanceOf(AbortSignal);
    expect(res.data.text).toBe("reply:hello");
    expect(res.data.usage).toEqual({
      inputTokens: 10,
      outputTokens: 5,
      totalTokens: 15,
    });

    const groqProvider = fromGroq(mockOpenAI, { model: "qwen/qwen3.8-27b" });
    const xaiProvider = fromXAI(mockOpenAI, { model: "grok-3-mini" });
    expect(groqProvider.id).toBe("groq");
    expect(xaiProvider.id).toBe("xai-grok");
  });

  it("normalizes Anthropic client response and usage", async () => {
    const mockAnthropic: AnthropicClient = {
      messages: {
        create: vi.fn(async () => ({
          content: [{ type: "text", text: "claude-ok" }],
          usage: { input_tokens: 12, output_tokens: 8 },
        })),
      },
    };

    const engine = createFallback<AdapterInput, NormalizedAIResponse>({
      providers: [fromAnthropic(mockAnthropic, { model: "claude-sonnet-4" })],
    });

    const res = await engine.execute("ping");
    expect(res.providerId).toBe("anthropic");
    expect(res.data.text).toBe("claude-ok");
    expect(res.data.usage).toEqual({
      inputTokens: 12,
      outputTokens: 8,
      totalTokens: 20,
    });
  });

  it("normalizes Vercel AI SDK and LangChain adapters", async () => {
    const generateText = vi.fn(async () => ({
      text: "vercel-ok",
      usage: { promptTokens: 4, completionTokens: 6, totalTokens: 10 },
    }));

    const lcRunnable: LangChainRunnable = {
      invoke: vi.fn(async (prompt) => ({
        content: `lc:${prompt}`,
        usage_metadata: { input_tokens: 3, output_tokens: 7, total_tokens: 10 },
      })),
    };

    const engine = createFallback<AdapterInput, NormalizedAIResponse>({
      sleep: async () => {},
      retry: { maxRetries: 0 },
      providers: [
        fromVercelAI({
          model: "gpt-4o-mini",
          sdkModel: { provider: "mock" },
          generateText: async () => {
            throw Object.assign(new Error("503"), { status: 503 });
          },
        }),
        fromLangChain(lcRunnable, { model: "gpt-4o-mini" }),
      ],
    });

    const fallbackRes = await engine.execute("hi");
    expect(fallbackRes.providerId).toBe("langchain");
    expect(fallbackRes.fallbackUsed).toBe(true);
    expect(fallbackRes.data.text).toBe("lc:hi");
    expect(fallbackRes.data.usage?.totalTokens).toBe(10);

    const vercelOkEngine = createFallback<AdapterInput, NormalizedAIResponse>({
      providers: [
        fromVercelAI({
          model: "gpt-4o-mini",
          sdkModel: { provider: "mock" },
          generateText,
        }),
      ],
    });
    const vercelRes = await vercelOkEngine.execute("hello");
    expect(vercelRes.data.text).toBe("vercel-ok");

    const v5Engine = createFallback<AdapterInput, NormalizedAIResponse>({
      providers: [
        fromVercelAI({
          model: "gpt-4o-mini",
          sdkModel: { provider: "mock" },
          generateText: async () => ({
            text: "v5-ok",
            usage: { inputTokens: 8, outputTokens: 12, totalTokens: 20 },
          }),
        }),
      ],
    });
    const v5Res = await v5Engine.execute("hello");
    expect(v5Res.data.usage).toEqual({
      inputTokens: 8,
      outputTokens: 12,
      totalTokens: 20,
    });

    const badLcEngine = createFallback<AdapterInput, NormalizedAIResponse>({
      providers: [
        fromLangChain(
          { invoke: async () => ({ content: undefined }) },
          { model: "gpt-4o-mini" }
        ),
      ],
    });
    await expect(
      badLcEngine.execute({ prompt: "hi", temperature: 0.5 })
    ).rejects.toThrow("maxTokens or temperature");
    await expect(badLcEngine.execute("hi")).rejects.toThrow(
      "langchain#1(unclassified_error)"
    );
  });

  it("handles heterogeneous multi-SDK fallback and AdapterRegistry", async () => {
    const mockOpenAI: OpenAICompatibleClient = {
      chat: {
        completions: {
          create: vi.fn(async () => {
            throw Object.assign(new Error("Rate limit"), {
              status: 429,
              headers: { "Retry-After": "0.01" },
            });
          }),
        },
      },
    };

    const mockAnthropic: AnthropicClient = {
      messages: {
        create: vi.fn(async () => ({
          content: [{ type: "text", text: "recovered-by-anthropic" }],
          usage: { input_tokens: 5, output_tokens: 5 },
        })),
      },
    };

    const registry = new AdapterRegistry().register("custom", (cfg) =>
      fromAnthropic(mockAnthropic, { model: String(cfg.model) })
    );

    const engine = createFallback<AdapterInput, NormalizedAIResponse>({
      sleep: async () => {},
      retry: { maxRetries: 1, baseDelayMs: 5, jitter: 0 },
      providers: [
        fromGemini({ apiKey: "", model: "gemini-3.5-flash-lite" }).execute
          ? {
              ...fromGemini({ apiKey: "fake", model: "gemini-3.5-flash-lite" }),
              execute: async () => {
                throw Object.assign(new Error("503"), { status: 503 });
              },
            }
          : fromOpenAI(mockOpenAI, { model: "gpt-4o-mini" }),
        fromOpenAI(mockOpenAI, { model: "gpt-4o-mini" }),
        registry.create("custom", { model: "claude-sonnet-4" }),
      ],
    });

    const res = await engine.execute("test");
    expect(res.providerId).toBe("anthropic");
    expect(res.fallbackUsed).toBe(true);
    expect(res.data.text).toBe("recovered-by-anthropic");
  });
});
