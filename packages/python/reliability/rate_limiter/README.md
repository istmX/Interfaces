# Rate Limiter (`istmx-rate-limiter`)

Source-first, storage-independent rate limiting for Python split cleanly into two files:

1. **Universal Core (`src/rate_limiter.py` → `interfaces/rate_limiter.py`):**
   - `TokenBucketAlgorithm`, `FixedWindowAlgorithm`, `SlidingWindowAlgorithm`, `LeakyBucketAlgorithm`, `ConcurrencyLimiter`
   - `MemoryRateLimitStore`, `RedisRateLimitStore`, `rate_limit()`, `to_rate_limit_headers()`, `RateLimitKey`
2. **AI-Native Layer (`src/ai_rate_limiter.py` → `interfaces/ai_rate_limiter.py`):**
   - `AIRateLimiter` / `create_ai_rate_limiter`
   - Static plan policies (`free`, `pro`, `enterprise`), async `resolve_user_plan(user_id)` with TTL cache, `set_user_override()`, `resource` scoping (`text`, `image`, `voice`), `reconcile()`, and `guard()`.

## Testing

```bash
uv run --directory packages/python/reliability/rate_limiter pytest -v
```
