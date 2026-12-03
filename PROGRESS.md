# IstmX Interfaces — Project Progress

> Source-first AI engineering implementations for TypeScript and Python.

---

## Completed Milestones

### 1. Repository Foundation & Tooling
- Initialized Git repository with `main` and `canary` workflow.
- Configured `pnpm-workspace.yaml` (`packages/typescript/**` and `landing`), `.gitignore`, and `README.md`.
- Updated `AGENTS.md` with ergonomic DX rules (*heavy internals, minimal usage surface*), balanced modularity, interface-to-interface interoperability, IstmX-native registry rules, and the **8-Area Production Reliability Test Matrix**.

### 2. Landing Page & Design System (`landing/`)
- Scaffolded Next.js 16 (App Router, Tailwind CSS v4, TypeScript) with `@tabler/icons-react`, `motion`, `clsx`, `tailwind-merge`, and `cn()`.
- Wired Fontshare typography (**Clash Display**, **Cabinet Grotesk**, **JetBrains Mono**) and centralized light-mode + electric-blue gradient tokens (`#3073F0`) in `app/globals.css`.
- Connected `istmx-ui` MCP server and built the hero section + Model Provider Fallback showcase with transparent mascot logo (`logo.png` / `icon.png`) and full-width sticky navbar.

### 3. Priority 1A — Model Provider Fallback
- **TypeScript (`packages/typescript/reliability/model-fallback/`):**
  - Self-contained `src/fallback-provider.ts` (`utils/fallback-provider.ts`): Chain-of-Responsibility error classifier with `Map`/`Set` lookups, State-pattern `ProviderHealthTracker` (single active half-open probe + generation checks), `ExponentialBackoffStrategy` (respecting `Retry-After` within `maxDelayMs` wait budget), `OrderedRoutingStrategy` & Min-Heap `LeastFailuresRoutingStrategy`, `AbortController` timeouts, `idempotent: false` guard, and bounded-cleanup streaming (`MidStreamError`).
  - Optional 1-line adapters `src/provider-adapters.ts` (`utils/provider-adapters.ts`): `fromOpenAI`, `fromGroq`, `fromXAI`, `fromAnthropic`, `fromGemini`, `fromVercelAI`, `fromLangChain`, `AdapterRegistry`.
  - IstmX-native `registry.json` (`pnpm`, `npm`, `yarn`, `bun`, zero forced SDK dependencies).
  - Verified with `tsc --noEmit`, **34 / 34** Vitest tests, live **Gemini** (`gemini-3.5-flash-lite`) + **Groq** (`qwen/qwen3.8-27b`) calls, and 1,000-user chaos load tests.
- **Python (`packages/python/reliability/model_fallback/`):**
  - Full parity in `src/fallback_provider.py` and `src/provider_adapters.py` (`from_openai`, `from_groq`, `from_xai`, `from_anthropic`, `from_gemini`, `from_langchain`).
  - IstmX-native `registry.json` (`uv`, `pip`, zero forced SDK dependencies).
  - Verified with **9 / 9** `pytest` tests.

### 4. Priority 1B — Universal & AI-Native Rate Limiter
- **TypeScript (`packages/typescript/reliability/rate-limiter/`):**
  - Universal core `src/rate-limiter.ts` (`utils/rate-limiter.ts`): `TokenBucketAlgorithm`, `FixedWindowAlgorithm`, `SlidingWindowAlgorithm`, `LeakyBucketAlgorithm`, `ConcurrencyLimiter` (lease TTL), `MemoryRateLimitStore`, `RedisRateLimitStore`, per-key `KeyedMutex`, `rateLimit()` shorthand, `toRateLimitHeaders()`, and `RateLimitExceededError` (`status: 429` + `Retry-After` compatible with `FallbackEngine`).
  - AI-native layer `src/ai-rate-limiter.ts` (`utils/ai-rate-limiter.ts`): `AIRateLimiter` / `createAIRateLimiter` with static plans, async `resolveUserPlan(userId)` + TTL cache, `setUserOverride()`, `resource` scoping (`"text"`, `"image"`, `"voice"`), `reconcile()`, and `guard()`.
  - Verified with `tsc --noEmit`, **12 / 12** Vitest tests, 200-user multi-modality load test, and the **8-Area Production Reliability Matrix**.
- **Python (`packages/python/reliability/rate_limiter/`):**
  - Full parity in `src/rate_limiter.py` and `src/ai_rate_limiter.py` with `_KeyedLock`, `rate_limit()`, `AIRateLimiter`, `guard()`, and `RedisRateLimitStore`.
  - Verified with **5 / 5** `pytest` tests including 3-instance Redis consistency, 100-request concurrency race, plan caching, multi-modality isolation, and Python `FallbackEngine` integration.

### 5. Priority 2 — Modular AI Load Balancer (`feat/load-balancer`)
- **TypeScript (`packages/typescript/reliability/load-balancer/`):**
  - Modular source-first files with self-contained types inside `src/core.ts` (no separate `types.ts` file) and independent `registry.json` entries:
    - `src/core.ts`: `LoadBalancer`, `createLoadBalancer`, `429` cooldown (`Retry-After`), circuit breaker, streaming concurrency leases, `RoundRobinStrategy`, `WeightedStrategy`, `LeastLoadedStrategy`, `LowestLatencyStrategy`, `LoadBalancerExhaustedError`.
    - `src/query-router.ts`: `QueryComplexityRouter` / `createQueryRouter` (routes simple queries to smaller models and sheds saturated flagship load to smaller tiers).
    - `src/sticky.ts`: `StickySessionStrategy` / `stickySession` (consistent rendezvous hashing by `sessionId` / `agentId` for prompt-cache locality).
    - `src/budget.ts`: `BudgetAwareStrategy` / `budgetAware` (RPM/TPM headroom distribution).
    - `src/workers.ts`: `WorkerPoolBalancer` / `createWorkerPool` (queued concurrency-capped pools for MCP tools, sandboxes, embeddings, image/voice workers, and local GPU nodes).
  - Verified with **9 / 9** Vitest tests including `AIRateLimiter` and `FallbackEngine` composition.
- **Python (`packages/python/reliability/load_balancer/`):**
  - Full parity across `src/core.py`, `src/query_router.py`, `src/sticky.py`, `src/budget.py`, `src/workers.py`, and modular `registry.json`.
  - Verified with **4 / 4** `pytest` tests including Python `AIRateLimiter` and `FallbackEngine` integration.

---

## Up Next
1. **Website & Documentation** (rename `landing` → `website` once dev server lock is closed, and build full documentation + interactive examples).
