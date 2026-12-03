import { describe, expect, it } from "vitest";
import { createFallback } from "../../model-fallback/src/fallback-provider";
import {
  ConcurrencyLimiter,
  FixedWindowAlgorithm,
  LeakyBucketAlgorithm,
  MemoryRateLimitStore,
  RateLimitExceededError,
  RateLimitKey,
  RateLimiterConfigError,
  RedisRateLimitStore,
  SlidingWindowAlgorithm,
  TokenBucketAlgorithm,
  createAIRateLimiter,
  createRateLimiter,
  rateLimit,
  resolveWindowMs,
  toRateLimitHeaders,
  type RedisLikeClient,
} from "../src/index";

describe("rate-limiter", () => {
  describe("validation & keys", () => {
    it("rejects invalid windows, limits, and empty keys", async () => {
      expect(() => resolveWindowMs("bad" as never)).toThrow(RateLimiterConfigError);
      expect(() => resolveWindowMs(0)).toThrow(RateLimiterConfigError);
      expect(() => resolveWindowMs(Number.NaN)).toThrow(RateLimiterConfigError);
      expect(() => new FixedWindowAlgorithm({ limit: 0, window: "1m" })).toThrow(
        RateLimiterConfigError
      );

      const limiter = createRateLimiter({
        algorithm: new FixedWindowAlgorithm({ limit: 5, window: "1m" }),
      });
      await expect(limiter.consume("   ")).rejects.toThrow(RateLimiterConfigError);
    });

    it("builds scoped and composite keys cleanly", () => {
      expect(RateLimitKey.forUser("u1", "chat")).toBe("user:u1:chat");
      expect(RateLimitKey.forApiKey("k1")).toBe("apikey:k1:global");
      expect(RateLimitKey.forProvider("gemini", "gemini-3.5-flash-lite")).toBe(
        "provider:gemini:gemini-3.5-flash-lite"
      );
      expect(
        RateLimitKey.composite({ user: "u1", provider: "groq", model: undefined })
      ).toBe("user:u1|provider:groq");
    });
  });

  describe("algorithms", () => {
    it("TokenBucketAlgorithm supports bursts, refill, and LLM token reconciliation", async () => {
      let nowMs = 10_000;
      const limiter = createRateLimiter({
        now: () => nowMs,
        algorithm: new TokenBucketAlgorithm({
          capacity: 100,
          refillPerWindow: 60,
          window: "minute", // 1 token/sec
        }),
      });

      const v1 = await limiter.consume("user:1", 80);
      expect(v1.allowed).toBe(true);
      expect(v1.remaining).toBe(20);

      // Actual LLM usage was only 30 tokens -> refund 50 tokens
      await limiter.reconcile("user:1", 80, 30);
      const v2 = await limiter.consume("user:1", 60);
      expect(v2.allowed).toBe(true);
      expect(v2.remaining).toBe(10);

      // Exhausted -> denied until refill
      const v3 = await limiter.consume("user:1", 20);
      expect(v3.allowed).toBe(false);
      expect(v3.retryAfterMs).toBe(10_000);

      // Advance 10 seconds -> 10 more tokens refilled (10 + 10 = 20)
      nowMs += 10_000;
      const v4 = await limiter.consume("user:1", 20);
      expect(v4.allowed).toBe(true);
    });

    it("FixedWindowAlgorithm resets cleanly at window boundary", async () => {
      let nowMs = 60_000;
      const limiter = createRateLimiter({
        now: () => nowMs,
        algorithm: new FixedWindowAlgorithm({ limit: 2, window: "1m" }),
      });

      expect((await limiter.consume("k")).allowed).toBe(true);
      expect((await limiter.consume("k")).allowed).toBe(true);
      const denied = await limiter.consume("k");
      expect(denied.allowed).toBe(false);
      expect(denied.retryAfterMs).toBe(60_000);

      nowMs += 60_000;
      expect((await limiter.consume("k")).allowed).toBe(true);
    });

    it("SlidingWindowAlgorithm weights previous window across boundaries", async () => {
      let nowMs = 60_000;
      const limiter = createRateLimiter({
        now: () => nowMs,
        algorithm: new SlidingWindowAlgorithm({ limit: 4, window: "1m" }),
      });

      // Fill 4 requests in bucket 1
      for (let i = 0; i < 4; i++) {
        expect((await limiter.consume("sw")).allowed).toBe(true);
      }

      // 30s into bucket 2 (120_000 + 30_000 = 150_000): previous bucket weight is 0.5 -> weighted = 2.0
      nowMs = 150_000;
      expect((await limiter.consume("sw")).allowed).toBe(true); // 3.0
      expect((await limiter.consume("sw")).allowed).toBe(true); // 4.0
      expect((await limiter.consume("sw")).allowed).toBe(false); // would be 5.0
    });

    it("LeakyBucketAlgorithm smooths bursts and drains over time", async () => {
      let nowMs = 0;
      const limiter = createRateLimiter({
        now: () => nowMs,
        algorithm: new LeakyBucketAlgorithm({
          capacity: 3,
          leakPerWindow: 1,
          window: "1s",
        }),
      });

      expect((await limiter.consume("lb", 2)).allowed).toBe(true);
      expect((await limiter.consume("lb", 1)).allowed).toBe(true);
      expect((await limiter.consume("lb", 1)).allowed).toBe(false);

      nowMs += 1_000;
      expect((await limiter.consume("lb", 1)).allowed).toBe(true);
    });

    it("ConcurrencyLimiter enforces maxConcurrent, auto-releases, and prunes expired leases", async () => {
      let nowMs = 1_000;
      const conc = new ConcurrencyLimiter({
        maxConcurrent: 2,
        leaseTtlMs: 500,
        now: () => nowMs,
      });

      const l1 = await conc.acquire("agent:1");
      await conc.acquire("agent:1");
      await expect(conc.acquire("agent:1")).rejects.toBeInstanceOf(
        RateLimitExceededError
      );

      await l1.release();
      const result = await conc.run("agent:1", async () => "slot-ok");
      expect(result).toBe("slot-ok");

      // Simulate crashed caller lease expiring after leaseTtlMs
      await conc.acquire("agent:1");
      nowMs += 600;
      const lAfterExpiry = await conc.acquire("agent:1");
      await lAfterExpiry.release();
    });
  });

  describe("stores, cooldown, headers & fallback integration", () => {
    it("supports RedisRateLimitStore and MemoryRateLimitStore TTL expiration", async () => {
      let nowMs = 0;
      const mem = new MemoryRateLimitStore(() => nowMs);
      await mem.set("a", { ok: true }, 100);
      expect(await mem.get("a")).toEqual({ ok: true });
      nowMs += 150;
      expect(await mem.get("a")).toBeUndefined();

      const backing = new Map<string, string>();
      const mockRedis: RedisLikeClient = {
        get: async (k) => backing.get(k) ?? null,
        set: async (k, v) => {
          backing.set(k, v);
          return "OK";
        },
        del: async (k) => backing.delete(k),
        incrbyfloat: async (k, delta) => {
          const next = Number(backing.get(k) ?? "0") + delta;
          backing.set(k, String(next));
          return String(next);
        },
      };

      const limiter = createRateLimiter({
        store: new RedisRateLimitStore(mockRedis),
        algorithm: new FixedWindowAlgorithm({ limit: 1, window: "1m" }),
      });
      expect((await limiter.consume("r1")).allowed).toBe(true);
      expect((await limiter.consume("r1")).allowed).toBe(false);
    });

    it("enforces cooldownMs and emits standard HTTP RateLimit headers", async () => {
      let nowMs = 10_000;
      const limiter = createRateLimiter({
        now: () => nowMs,
        cooldownMs: 5_000,
        algorithm: new FixedWindowAlgorithm({ limit: 1, window: "1s" }),
      });

      const okVerdict = await limiter.enforce("u1");
      expect(toRateLimitHeaders(okVerdict)).toMatchObject({
        "X-RateLimit-Limit": "1",
        "X-RateLimit-Remaining": "0",
      });

      await expect(limiter.enforce("u1")).rejects.toBeInstanceOf(
        RateLimitExceededError
      );

      // Even after the 1s window passes, 5s cooldown blocks until 15_000ms
      nowMs += 2_000;
      const blocked = await limiter.consume("u1");
      expect(blocked.allowed).toBe(false);
      expect(toRateLimitHeaders(blocked)["Retry-After"]).toBe("3");

      nowMs += 3_500;
      expect((await limiter.consume("u1")).allowed).toBe(true);
    });

    it("integrates directly with FallbackEngine when a provider hits local rate limit", async () => {
      const limiter = createRateLimiter({
        algorithm: new FixedWindowAlgorithm({ limit: 1, window: "1m" }),
      });

      const ai = createFallback<string, string>({
        sleep: async () => {},
        retry: { maxRetries: 1, maxDelayMs: 500 },
        providers: [
          {
            id: "gemini",
            model: "gemini-3.5-flash-lite",
            execute: async (prompt, ctx) => {
              await limiter.enforce(
                RateLimitKey.forProvider(ctx.providerId, ctx.model)
              );
              return `gemini:${prompt}`;
            },
          },
          {
            id: "groq",
            model: "qwen/qwen3.8-27b",
            execute: async (prompt) => `groq:${prompt}`,
          },
        ],
      });

      const r1 = await ai.execute("one");
      expect(r1.providerId).toBe("gemini");

      // Second call exceeds gemini's local 1/min limit -> throws 429 with Retry-After > 500ms -> falls back to groq!
      const r2 = await ai.execute("two");
      expect(r2.providerId).toBe("groq");
      expect(r2.fallbackUsed).toBe(true);
      expect(r2.attempts[0]?.reason).toBe("rate_limited_429");
    });

    it("isolates 1,000 concurrent users accurately", async () => {
      const limiter = createRateLimiter({
        algorithm: new FixedWindowAlgorithm({ limit: 2, window: "1m" }),
      });

      const results = await Promise.all(
        Array.from({ length: 1000 }, (_, i) =>
          limiter.consume(RateLimitKey.forUser(`u${i}`))
        )
      );
      expect(results.every((r) => r.allowed && r.remaining === 1)).toBe(true);
    });

    it("AIRateLimiter enforces per-plan limits, external API resolver, and per-user overrides", async () => {
      let apiCalls = 0;
      const aiLimiter = createAIRateLimiter<"free" | "pro">({
        planCacheTtlMs: 60_000,
        resolveUserPlan: async (userId) => {
          apiCalls += 1;
          return userId.startsWith("pro_")
            ? { plan: "pro" }
            : { plan: "free" };
        },
        plans: {
          free: {
            requests: { limit: 3, window: "1m" },
            tokens: { limit: 500, window: "1d" },
          },
          pro: {
            requests: { limit: 20, window: "1m" },
            tokens: { limit: 10_000, window: "1d" },
          },
        },
      });

      // Resolved via external API + cached
      const ok = await aiLimiter.enforce({ userId: "free_u1", tokens: 400 });
      expect(ok.allowed).toBe(true);
      expect(ok.plan).toBe("free");
      await aiLimiter.reconcile({
        userId: "free_u1",
        reservedTokens: 400,
        actualTokens: 150,
      });
      expect(apiCalls).toBe(1); // cached on reconcile!

      // Remaining free tokens: 350 -> 300 allowed, next 100 denied by tokens
      expect(
        (await aiLimiter.consume({ userId: "free_u1", tokens: 300 })).allowed
      ).toBe(true);
      const deniedByTokens = await aiLimiter.consume({
        userId: "free_u1",
        tokens: 100,
      });
      expect(deniedByTokens.allowed).toBe(false);
      expect(deniedByTokens.deniedBy).toBe("tokens");

      // Engineer grants custom token + request override for a specific user
      aiLimiter.setUserOverride("free_u1", {
        requests: { limit: 100, window: "1m" },
        tokens: { limit: 5_000, window: "1d" },
      });
      expect(
        (await aiLimiter.consume({ userId: "free_u1", tokens: 1_000 })).allowed
      ).toBe(true);

      // Pro user resolved via API
      const proOk = await aiLimiter.enforce({
        userId: "pro_u2",
        tokens: 5_000,
      });
      expect(proOk.allowed).toBe(true);
      expect(proOk.plan).toBe("pro");

      // Multi-modality isolation: image and voice have independent buckets
      const imgOk = await aiLimiter.consume({
        userId: "free_u3",
        resource: "image",
        tokens: 2,
        policyOverride: { tokens: { limit: 2, window: "1d" } },
      });
      const voiceOk = await aiLimiter.consume({
        userId: "free_u3",
        resource: "voice",
        tokens: 5,
        policyOverride: { tokens: { limit: 10, window: "1d" } },
      });
      expect(imgOk.allowed).toBe(true);
      expect(imgOk.resource).toBe("image");
      expect(voiceOk.allowed).toBe(true);
      expect(voiceOk.resource).toBe("voice");

      // Ergonomic rateLimit() shorthand + aiLimiter.guard() auto-reconcile
      const quick = rateLimit({ limit: 2, window: "1m" });
      expect((await quick.enforce("q1")).allowed).toBe(true);
      expect((await quick.enforce("q1")).allowed).toBe(true);
      await expect(quick.enforce("q1")).rejects.toBeInstanceOf(
        RateLimitExceededError
      );

      const guarded = await aiLimiter.guard(
        { userId: "free_guard", tokens: 400 },
        async () => ({ data: { usage: { totalTokens: 100 } } })
      );
      expect(guarded.data.usage.totalTokens).toBe(100);
      // 500 - 100 = 400 tokens remaining after auto-reconcile
      expect(
        (await aiLimiter.consume({ userId: "free_guard", tokens: 400 })).allowed
      ).toBe(true);
    });
  });
});
