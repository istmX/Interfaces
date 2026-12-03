# Model Provider Fallback (`@istmx/model-fallback`)

Source-first, standalone AI model provider fallback for TypeScript. Zero runtime dependencies and no framework lock-in.

## Capabilities

- **Multi-provider fallback:** Ordered primary and fallback providers with model-specific config and timeouts.
- **Error classification:** Distinguishes permanent errors (`400`, `401`, `403`, `404`, `422`) from eligible transient failures (`429`, `408`, `5xx`, timeouts, network errors).
- **Retries & `Retry-After`:** Exponential backoff with jitter. `maxDelayMs` acts as a retry wait budget—if a server's `Retry-After` exceeds `maxDelayMs`, the engine skips the same-provider retry and falls back immediately instead of retrying early.
- **Timeout handling:** Per-provider `AbortController` timeouts that cleanly cancel hung requests.
- **Idempotency guard:** `idempotent: false` prevents duplicate execution on non-idempotent operations.
- **Circuit-breaker health tracking:** Tracks consecutive failures, skips open circuits during cooldown, and probes via half-open state.
- **Streaming support:** Falls back on pre-chunk failures; throws `MidStreamError` on mid-stream failures instead of stitching two models together.
- **Observability:** Lifecycle hooks (`onAttemptStart`, `onAttemptError`, `onFallback`, `onSuccess`, `onCircuitOpen`, `onCircuitClose`) and a `pino`-compatible `logger`. Note: for `stream()`, `onSuccess` is not emitted (chunks are yielded incrementally) and post-chunk `MidStreamError` failures do not emit `onAttemptError`.
- **Caller-owned runnables:** Built-in adapters (`fromOpenAI`, `fromAnthropic`, `fromVercelAI`) force `maxRetries: 0` on the underlying SDK; for caller-owned runnables (such as `fromLangChain`), configure `maxRetries: 0` on the runnable so retries are controlled solely by `FallbackEngine`.

## Quick Start

```ts
import { createFallback } from "./src";

const ai = createFallback({
  timeoutMs: 10_000,
  retry: { maxRetries: 2, baseDelayMs: 200 },
  providers: [
    {
      id: "bedrock-claude",
      model: "anthropic.claude-3-5-sonnet",
      execute: async (prompt, ctx) => {
        // Call your native SDK with ctx.model and ctx.signal
        return `bedrock:${prompt}`;
      },
    },
    {
      id: "openai-gpt4o",
      model: "gpt-4o",
      timeoutMs: 5_000,
      execute: async (prompt, ctx) => {
        return `openai:${prompt}`;
      },
    },
  ],
});

const result = await ai.execute("Summarize the incident timeline.");
console.log(result.providerId, result.fallbackUsed, result.data);
```

## Testing

```bash
pnpm --filter @istmx/model-fallback test
pnpm --filter @istmx/model-fallback typecheck
```
