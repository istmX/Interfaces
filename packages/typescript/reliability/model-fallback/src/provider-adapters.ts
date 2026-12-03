/**
 * IstmX Interfaces — Optional 1-Line Provider Adapters
 * Source-first adapters designed to pair with `utils/fallback-provider.ts`.
 *
 * Uses structural (duck-typed) interfaces so adapters work with any SDK version
 * without forcing heavy runtime dependencies into your core bundle.
 */

import {
  ConfigurationError,
  type ProviderContext,
  type ProviderDefinition,
} from "./fallback-provider";

/** Token usage metadata normalized across providers. */
export interface NormalizedUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
}

/** Unified response shape returned by all built-in provider adapters. */
export interface NormalizedAIResponse<TRaw = unknown> {
  text: string;
  usage?: NormalizedUsage;
  raw?: TRaw;
}

/** Input accepted by unified text adapters. */
export type AdapterInput =
  | string
  | {
      prompt: string;
      system?: string;
      maxTokens?: number;
      temperature?: number;
    };

/** Base options shared by all provider adapters. */
export interface BaseAdapterOptions {
  id?: string;
  model: string;
  timeoutMs?: number;
  maxRetries?: number;
}

/** Normalized prompt payload extracted from string or structured input. */
export interface ResolvedPrompt {
  prompt: string;
  system?: string;
  maxTokens?: number;
  temperature?: number;
}

/**
 * Abstract Template-Method base class for all provider adapters.
 */
export abstract class BaseProviderAdapter<
  TInput = AdapterInput,
  TOutput = NormalizedAIResponse,
> {
  protected readonly id: string;
  protected readonly model: string;
  protected readonly timeoutMs?: number;
  protected readonly maxRetries?: number;

  protected constructor(options: BaseAdapterOptions & { id: string }) {
    this.id = options.id;
    this.model = options.model;
    this.timeoutMs = options.timeoutMs;
    this.maxRetries = options.maxRetries;
  }

  protected resolvePrompt(input: AdapterInput): ResolvedPrompt {
    if (typeof input === "string") {
      return { prompt: input };
    }
    return {
      prompt: input.prompt,
      system: input.system,
      maxTokens: input.maxTokens,
      temperature: input.temperature,
    };
  }

  protected abstract invoke(
    input: TInput,
    ctx: ProviderContext
  ): Promise<TOutput>;

  /** Converts this adapter into a `ProviderDefinition` for `createFallback`. */
  toProvider(): ProviderDefinition<TInput, TOutput> {
    return {
      id: this.id,
      model: this.model,
      timeoutMs: this.timeoutMs,
      maxRetries: this.maxRetries,
      execute: (input, ctx) => this.invoke(input, ctx),
    };
  }
}

/** Structural interface matching OpenAI, Groq, and xAI Grok SDK clients. */
export interface OpenAICompatibleClient {
  chat: {
    completions: {
      create(
        body: {
          model: string;
          messages: Array<{ role: "system" | "user"; content: string }>;
          max_tokens?: number;
          temperature?: number;
        },
        options?: { signal?: AbortSignal; maxRetries?: number }
      ): Promise<{
        choices?: Array<{ message?: { content?: string | null } }>;
        usage?: {
          prompt_tokens?: number;
          completion_tokens?: number;
          total_tokens?: number;
        };
      }>;
    };
  };
}

/** Adapter for OpenAI, Groq, xAI Grok, and any OpenAI-compatible SDK client. */
export class OpenAICompatibleAdapter extends BaseProviderAdapter<
  AdapterInput,
  NormalizedAIResponse
> {
  private readonly client: OpenAICompatibleClient;

  constructor(
    client: OpenAICompatibleClient,
    options: BaseAdapterOptions
  ) {
    super({ ...options, id: options.id ?? "openai" });
    this.client = client;
  }

  protected async invoke(
    input: AdapterInput,
    ctx: ProviderContext
  ): Promise<NormalizedAIResponse> {
    const { prompt, system, maxTokens, temperature } = this.resolvePrompt(input);
    const messages: Array<{ role: "system" | "user"; content: string }> = [];
    if (system) messages.push({ role: "system", content: system });
    messages.push({ role: "user", content: prompt });

    const raw = await this.client.chat.completions.create(
      {
        model: ctx.model,
        messages,
        max_tokens: maxTokens,
        temperature,
      },
      { signal: ctx.signal, maxRetries: 0 }
    );

    return {
      text: raw.choices?.[0]?.message?.content ?? "",
      usage: raw.usage
        ? {
            inputTokens: raw.usage.prompt_tokens,
            outputTokens: raw.usage.completion_tokens,
            totalTokens: raw.usage.total_tokens,
          }
        : undefined,
      raw,
    };
  }
}

/** Structural interface matching `@anthropic-ai/sdk` clients. */
export interface AnthropicClient {
  messages: {
    create(
      body: {
        model: string;
        max_tokens: number;
        system?: string;
        temperature?: number;
        messages: Array<{ role: "user"; content: string }>;
      },
      options?: { signal?: AbortSignal; maxRetries?: number }
    ): Promise<{
      content?: Array<{ type: string; text?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    }>;
  };
}

/** Adapter for Anthropic Messages API (`@anthropic-ai/sdk`). */
export class AnthropicAdapter extends BaseProviderAdapter<
  AdapterInput,
  NormalizedAIResponse
> {
  private readonly client: AnthropicClient;
  private readonly defaultMaxTokens: number;

  constructor(
    client: AnthropicClient,
    options: BaseAdapterOptions & { maxTokens?: number }
  ) {
    super({ ...options, id: options.id ?? "anthropic" });
    this.client = client;
    this.defaultMaxTokens = options.maxTokens ?? 1024;
  }

  protected async invoke(
    input: AdapterInput,
    ctx: ProviderContext
  ): Promise<NormalizedAIResponse> {
    const { prompt, system, maxTokens, temperature } = this.resolvePrompt(input);
    const raw = await this.client.messages.create(
      {
        model: ctx.model,
        max_tokens: maxTokens ?? this.defaultMaxTokens,
        system,
        temperature,
        messages: [{ role: "user", content: prompt }],
      },
      { signal: ctx.signal, maxRetries: 0 }
    );

    const textBlock = raw.content?.find((block) => block.type === "text");
    const inputTokens = raw.usage?.input_tokens;
    const outputTokens = raw.usage?.output_tokens;

    return {
      text: textBlock?.text ?? "",
      usage: raw.usage
        ? {
            inputTokens,
            outputTokens,
            totalTokens:
              inputTokens !== undefined && outputTokens !== undefined
                ? inputTokens + outputTokens
                : undefined,
          }
        : undefined,
      raw,
    };
  }
}

/** Options for zero-dependency Google Gemini REST adapter. */
export interface GeminiAdapterOptions extends BaseAdapterOptions {
  apiKey?: string;
  baseUrl?: string;
}

/** Zero-dependency native `fetch` adapter for Google Gemini `generateContent`. */
export class GeminiFetchAdapter extends BaseProviderAdapter<
  AdapterInput,
  NormalizedAIResponse
> {
  private readonly apiKey?: string;
  private readonly baseUrl: string;

  constructor(options: GeminiAdapterOptions) {
    super({ ...options, id: options.id ?? "gemini" });
    this.apiKey = options.apiKey;
    this.baseUrl =
      options.baseUrl ?? "https://generativelanguage.googleapis.com/v1beta";
  }

  protected async invoke(
    input: AdapterInput,
    ctx: ProviderContext
  ): Promise<NormalizedAIResponse> {
    const env = (
      globalThis as { process?: { env?: Record<string, string | undefined> } }
    ).process?.env;
    const key = this.apiKey ?? env?.GEMINI_API_KEY;
    if (!key) {
      throw Object.assign(new Error("Missing GEMINI_API_KEY"), { status: 401 });
    }

    const { prompt, system, maxTokens, temperature } = this.resolvePrompt(input);
    const body: Record<string, unknown> = {
      contents: [{ parts: [{ text: prompt }] }],
    };
    if (system) {
      body.systemInstruction = { parts: [{ text: system }] };
    }
    if (maxTokens !== undefined || temperature !== undefined) {
      body.generationConfig = {
        ...(maxTokens !== undefined ? { maxOutputTokens: maxTokens } : {}),
        ...(temperature !== undefined ? { temperature } : {}),
      };
    }

    const res = await fetch(
      `${this.baseUrl}/models/${ctx.model}:generateContent`,
      {
        method: "POST",
        signal: ctx.signal,
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": key,
        },
        body: JSON.stringify(body),
      }
    );

    if (!res.ok) {
      throw Object.assign(new Error(`HTTP ${res.status}`), {
        status: res.status,
        headers: res.headers,
      });
    }

    const raw = (await res.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string; thought?: boolean }> };
      }>;
      usageMetadata?: {
        promptTokenCount?: number;
        candidatesTokenCount?: number;
        totalTokenCount?: number;
      };
    };

    const parts = raw.candidates?.[0]?.content?.parts ?? [];
    const text = parts
      .filter((part) => !part.thought && typeof part.text === "string")
      .map((part) => part.text as string)
      .join("");

    return {
      text,
      usage: raw.usageMetadata
        ? {
            inputTokens: raw.usageMetadata.promptTokenCount,
            outputTokens: raw.usageMetadata.candidatesTokenCount,
            totalTokens: raw.usageMetadata.totalTokenCount,
          }
        : undefined,
      raw,
    };
  }
}

/** Structural interface for Vercel AI SDK `generateText` function. */
export type VercelGenerateTextFn = (params: {
  model: unknown;
  prompt: string;
  system?: string;
  maxTokens?: number;
  temperature?: number;
  maxRetries?: number;
  abortSignal?: AbortSignal;
}) => Promise<{
  text: string;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
  };
}>;

/** Adapter for Vercel AI SDK (`ai`). */
export class VercelAIAdapter extends BaseProviderAdapter<
  AdapterInput,
  NormalizedAIResponse
> {
  private readonly generateText: VercelGenerateTextFn;
  private readonly sdkModel: unknown;

  constructor(options: {
    id?: string;
    model: string;
    sdkModel: unknown;
    generateText: VercelGenerateTextFn;
    timeoutMs?: number;
    maxRetries?: number;
  }) {
    super({
      id: options.id ?? "vercel-ai",
      model: options.model,
      timeoutMs: options.timeoutMs,
      maxRetries: options.maxRetries,
    });
    this.sdkModel = options.sdkModel;
    this.generateText = options.generateText;
  }

  protected async invoke(
    input: AdapterInput,
    ctx: ProviderContext
  ): Promise<NormalizedAIResponse> {
    const { prompt, system, maxTokens, temperature } = this.resolvePrompt(input);
    const raw = await this.generateText({
      model: this.sdkModel,
      prompt,
      system,
      maxTokens,
      temperature,
      maxRetries: 0,
      abortSignal: ctx.signal,
    });

    return {
      text: raw.text,
      usage: raw.usage
        ? {
            inputTokens: raw.usage.inputTokens ?? raw.usage.promptTokens,
            outputTokens: raw.usage.outputTokens ?? raw.usage.completionTokens,
            totalTokens: raw.usage.totalTokens,
          }
        : undefined,
      raw,
    };
  }
}

/** Structural interface matching LangChain `Runnable` / `BaseChatModel`. */
export interface LangChainRunnable {
  invoke(
    input: string,
    options?: { signal?: AbortSignal }
  ): Promise<{
    content: unknown;
    usage_metadata?: {
      input_tokens?: number;
      output_tokens?: number;
      total_tokens?: number;
    };
  }>;
}

/** Adapter for LangChain chat models and runnables (`@langchain/core`). */
export class LangChainAdapter extends BaseProviderAdapter<
  AdapterInput,
  NormalizedAIResponse
> {
  private readonly runnable: LangChainRunnable;

  constructor(runnable: LangChainRunnable, options: BaseAdapterOptions) {
    super({ ...options, id: options.id ?? "langchain" });
    this.runnable = runnable;
  }

  protected async invoke(
    input: AdapterInput,
    ctx: ProviderContext
  ): Promise<NormalizedAIResponse> {
    const { prompt, system, maxTokens, temperature } = this.resolvePrompt(input);
    if (maxTokens !== undefined || temperature !== undefined) {
      throw new ConfigurationError(
        "LangChainAdapter does not support per-call maxTokens or temperature; bind them on the runnable instead."
      );
    }
    const composed = system ? `${system}\n\n${prompt}` : prompt;
    const raw = await this.runnable.invoke(composed, { signal: ctx.signal });
    if (raw.content === undefined || raw.content === null) {
      throw new Error("LangChain runnable returned empty content.");
    }
    const text =
      typeof raw.content === "string"
        ? raw.content
        : JSON.stringify(raw.content);

    return {
      text,
      usage: raw.usage_metadata
        ? {
            inputTokens: raw.usage_metadata.input_tokens,
            outputTokens: raw.usage_metadata.output_tokens,
            totalTokens: raw.usage_metadata.total_tokens,
          }
        : undefined,
      raw,
    };
  }
}

/** Registry for custom provider adapter factories. */
export class AdapterRegistry {
  private readonly factories = new Map<
    string,
    (config: Record<string, unknown>) => ProviderDefinition<AdapterInput, NormalizedAIResponse>
  >();

  register(
    name: string,
    factory: (
      config: Record<string, unknown>
    ) => ProviderDefinition<AdapterInput, NormalizedAIResponse>
  ): this {
    this.factories.set(name, factory);
    return this;
  }

  create(
    name: string,
    config: Record<string, unknown>
  ): ProviderDefinition<AdapterInput, NormalizedAIResponse> {
    const factory = this.factories.get(name);
    if (!factory) {
      throw new Error(`Adapter "${name}" is not registered.`);
    }
    return factory(config);
  }
}

/** 1-line helper for OpenAI SDK clients. */
export function fromOpenAI(
  client: OpenAICompatibleClient,
  options: BaseAdapterOptions
): ProviderDefinition<AdapterInput, NormalizedAIResponse> {
  return new OpenAICompatibleAdapter(client, {
    ...options,
    id: options.id ?? "openai",
  }).toProvider();
}

/** 1-line helper for Groq SDK clients. */
export function fromGroq(
  client: OpenAICompatibleClient,
  options: BaseAdapterOptions
): ProviderDefinition<AdapterInput, NormalizedAIResponse> {
  return new OpenAICompatibleAdapter(client, {
    ...options,
    id: options.id ?? "groq",
  }).toProvider();
}

/** 1-line helper for xAI Grok clients (OpenAI-compatible). */
export function fromXAI(
  client: OpenAICompatibleClient,
  options: BaseAdapterOptions
): ProviderDefinition<AdapterInput, NormalizedAIResponse> {
  return new OpenAICompatibleAdapter(client, {
    ...options,
    id: options.id ?? "xai-grok",
  }).toProvider();
}

/** 1-line helper for Anthropic SDK clients. */
export function fromAnthropic(
  client: AnthropicClient,
  options: BaseAdapterOptions & { maxTokens?: number }
): ProviderDefinition<AdapterInput, NormalizedAIResponse> {
  return new AnthropicAdapter(client, options).toProvider();
}

/** 1-line helper for Google Gemini (native fetch, zero SDK required). */
export function fromGemini(
  options: GeminiAdapterOptions
): ProviderDefinition<AdapterInput, NormalizedAIResponse> {
  return new GeminiFetchAdapter(options).toProvider();
}

/** 1-line helper for Vercel AI SDK (`generateText` + model). */
export function fromVercelAI(options: {
  id?: string;
  model: string;
  sdkModel: unknown;
  generateText: VercelGenerateTextFn;
  timeoutMs?: number;
  maxRetries?: number;
}): ProviderDefinition<AdapterInput, NormalizedAIResponse> {
  return new VercelAIAdapter(options).toProvider();
}

/** 1-line helper for LangChain models and runnables. */
export function fromLangChain(
  runnable: LangChainRunnable,
  options: BaseAdapterOptions
): ProviderDefinition<AdapterInput, NormalizedAIResponse> {
  return new LangChainAdapter(runnable, options).toProvider();
}
