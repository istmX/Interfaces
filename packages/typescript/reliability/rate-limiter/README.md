# Rate Limiter (`@istmx/rate-limiter`)

Source-first, storage-independent rate limiting split cleanly into two files:

1. **Universal Core ([rate-limiter.ts](file:///c:/Users/Dell/Desktop/projects/interfaces/packages/typescript/reliability/rate-limiter/src/rate-limiter.ts) → `utils/rate-limiter.ts`):**
   - `TokenBucketAlgorithm`, `FixedWindowAlgorithm`, `SlidingWindowAlgorithm`, `LeakyBucketAlgorithm`, `ConcurrencyLimiter`
   - `MemoryRateLimitStore`, `RedisRateLimitStore`, `toRateLimitHeaders()`, `RateLimitKey`
2. **AI-Native Layer ([ai-rate-limiter.ts](file:///c:/Users/Dell/Desktop/projects/interfaces/packages/typescript/reliability/rate-limiter/src/ai-rate-limiter.ts) → `utils/ai-rate-limiter.ts`):**
   - `AIRateLimiter` / `createAIRateLimiter`
   - Static plan policies (`free`, `pro`, `startup`, `enterprise`), async `resolveUserPlan(userId)` hook to connect any external billing/auth API with TTL caching, `setUserOverride()` per-user custom token caps, and `reconcile()` for actual LLM token usage.

## Testing

```bash
pnpm --filter @istmx/rate-limiter test
pnpm --filter @istmx/rate-limiter typecheck
```
