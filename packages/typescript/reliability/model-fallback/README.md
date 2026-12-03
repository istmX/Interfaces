# Model Provider Fallback (`@istmx/model-fallback`)

Source-first, standalone AI model provider fallback for TypeScript. Zero runtime dependencies and no framework lock-in.

## Capabilities

- **Multi-provider fallback:** Ordered primary and fallback providers with model-specific config and timeouts.
- **Error classification:** Distinguishes permanent errors (`400`, `401`, `403`, `404`, `422`) from eligible transient failures (`429`, `408`, `5xx`, timeouts, network errors).
- **Retries & `Retry-After`:** Exponential backoff with jitter that respects provider `Retry-After` headers (seconds or HTTP-date), capped at `maxDelayMs`.
- **Timeout handling:** Per-provider `AbortController` timeouts that cleanly cancel hung requests.
- **Idempotency guard:** `idempotent: false` prevents duplicate execution on non-idempotent operations.
- **Circuit-breaker health tracking:** Tracks consecutive failures, skips open circuits during cooldown, and probes via half-open state.
- **Streaming support:** Falls back on pre-chunk failures; throws `MidStreamError` on mid-stream failures instead of stitching two models together.
- **Observability:** Lifecycle hooks (`onAttemptStart`, `onAttemptError`, `onFallback`, `onSuccess`, `onCircuitOpen`, `onCircuitClose`) and a `pino`-compatible `logger`.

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
