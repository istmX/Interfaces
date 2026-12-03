import { describe, expect, it } from "vitest";
import {
  LoadBalancerExhaustedError,
  createLoadBalancer,
  leastLoaded,
  lowestLatency,
  roundRobin,
  weighted,
} from "../src/core.js";
import { createQueryRouter } from "../src/query-router.js";
import { stickySession } from "../src/sticky.js";
import { budgetAware } from "../src/budget.js";
import { createWorkerPool } from "../src/workers.js";
import { createAIRateLimiter } from "../../rate-limiter/src/ai-rate-limiter.js";
import { createFallback } from "../../model-fallback/src/index.js";

describe("LoadBalancer Core & Strategies", () => {
  it("validates configuration and distributes with round-robin and weighted", async () => {
    expect(() => createLoadBalancer({ targets: [] })).toThrow();

    const rr = createLoadBalancer({
      strategy: roundRobin(),
      targets: [
        { id: "k1", run: async () => "k1" },
        { id: "k2", run: async () => "k2" },
        { id: "k3", run: async () => "k3" },
      ],
    });

    const order: string[] = [];
    for (let i = 0; i < 6; i++) {
      order.push((await rr.execute("ping")).targetId);
    }
    expect(order).toEqual(["k1", "k2", "k3", "k1", "k2", "k3"]);

    const w = createLoadBalancer({
      strategy: weighted(),
      targets: [
        { id: "heavy", weight: 3, run: async () => "heavy" },
        { id: "light", weight: 1, run: async () => "light" },
      ],
    });

    const counts: Record<string, number> = { heavy: 0, light: 0 };
    for (let i = 0; i < 8; i++) {
      const res = await w.execute("ping");
      counts[res.targetId] += 1;
    }
    expect(counts).toEqual({ heavy: 6, light: 2 });
  });

  it("balances concurrent requests with least-loaded and lowest-latency", async () => {
    const activeByTarget: Record<string, number> = { a: 0, b: 0 };
    const ll = createLoadBalancer({
      strategy: leastLoaded(),
      targets: [
        {
          id: "a",
          run: async () => {
            activeByTarget.a += 1;
            await new Promise((r) => setTimeout(r, 25));
            return "a";
          },
        },
        {
          id: "b",
          run: async () => {
            activeByTarget.b += 1;
            await new Promise((r) => setTimeout(r, 25));
            return "b";
          },
        },
      ],
    });

    await Promise.all([ll.execute("1"), ll.execute("2"), ll.execute("3"), ll.execute("4")]);
    expect(activeByTarget).toEqual({ a: 2, b: 2 });

    const fastSlow = createLoadBalancer({
      strategy: lowestLatency(),
      targets: [
        {
          id: "slow",
          run: async () => {
            await new Promise((r) => setTimeout(r, 35));
            return "slow";
          },
        },
        {
          id: "fast",
          run: async () => {
            await new Promise((r) => setTimeout(r, 2));
            return "fast";
          },
        },
      ],
    });

    await fastSlow.execute("warm-1");
    await fastSlow.execute("warm-2");
    const picked = await fastSlow.execute("next");
    expect(picked.targetId).toBe("fast");
  });

  it("applies 429 cooldowns, opens circuit breakers, and passes through 400 client errors", async () => {
    let healthyCalls = 0;
    const lb = createLoadBalancer({
      strategy: roundRobin(),
      defaultCooldownMs: 500,
      circuitBreakerThreshold: 2,
      circuitResetMs: 500,
      targets: [
        {
          id: "rate-limited",
          run: async () => {
            throw Object.assign(new Error("429 Too Many Requests"), {
              status: 429,
              retryAfterMs: 400,
            });
          },
        },
        {
          id: "flaky",
          run: async () => {
            throw Object.assign(new Error("503 Unavailable"), { status: 503 });
          },
        },
        {
          id: "healthy",
          run: async () => {
            healthyCalls += 1;
            return "ok";
          },
        },
      ],
    });

    const first = await lb.execute("r1");
    expect(first.output).toBe("ok");
    const second = await lb.execute("r2");
    expect(second.output).toBe("ok");
    const third = await lb.execute("r3");
    expect(third.output).toBe("ok");
    expect(healthyCalls).toBe(3);

    const snapshot = lb.getMetrics().targets;
    expect(snapshot.find((t) => t.id === "rate-limited")!.cooldownUntil).toBeGreaterThan(Date.now());
    expect(snapshot.find((t) => t.id === "flaky")!.circuitOpenUntil).toBeGreaterThan(Date.now());

    const badReqLb = createLoadBalancer({
      targets: [
        {
          id: "primary",
          run: async () => {
            throw Object.assign(new Error("400 Invalid JSON"), { status: 400 });
          },
        },
        {
          id: "secondary",
          run: async () => "should-not-run",
        },
      ],
    });

    await expect(badReqLb.execute("bad")).rejects.toThrow("400 Invalid JSON");
  });

  it("holds streaming leases until completion and retries pre-chunk failures", async () => {
    const lb = createLoadBalancer<string, string, string>({
      strategy: roundRobin(),
      targets: [
        {
          id: "broken-before-first-chunk",
          run: async () => "unused",
          async *stream() {
            throw Object.assign(new Error("502 Bad Gateway"), { status: 502 });
          },
        },
        {
          id: "good-stream",
          run: async () => "unused",
          async *stream() {
            yield "hello ";
            expect(lb.getMetrics().targets.find((t) => t.id === "good-stream")!.activeRequests).toBe(1);
            yield "world";
          },
        },
      ],
    });

    const chunks: string[] = [];
    for await (const chunk of lb.executeStream("stream-me")) {
      chunks.push(chunk);
    }
    expect(chunks.join("")).toBe("hello world");
    expect(lb.getMetrics().targets.find((t) => t.id === "good-stream")!.activeRequests).toBe(0);
  });
});

describe("Modular Load Balancer Extensions", () => {
  it("routes simple queries to small models and sheds saturated large-tier load to small", async () => {
    const lb = createLoadBalancer<{ prompt: string; tools?: string[] }, string>({
      strategy: leastLoaded(),
      router: createQueryRouter<{ prompt: string; tools?: string[] }>({
        tiers: {
          small: ["gpt-4o-mini"],
          large: ["gpt-4o"],
        },
        classify: (input) => (input.tools?.length ? "large" : "small"),
        overflowOrder: ["small"],
      }),
      targets: [
        { id: "gpt-4o-mini", tier: "small", maxConcurrency: 10, run: async () => "mini-ok" },
        {
          id: "gpt-4o",
          tier: "large",
          maxConcurrency: 1,
          run: async () => {
            await new Promise((r) => setTimeout(r, 40));
            return "large-ok";
          },
        },
      ],
    });

    const simple = await lb.execute({ prompt: "hi" });
    expect(simple.targetId).toBe("gpt-4o-mini");

    const [complex1, complex2] = await Promise.all([
      lb.execute({ prompt: "analyze", tools: ["search"] }),
      lb.execute({ prompt: "analyze-2", tools: ["search"] }),
    ]);

    expect(complex1.targetId).toBe("gpt-4o");
    expect(complex2.targetId).toBe("gpt-4o-mini");
  });

  it("pins sessions consistently with StickySessionStrategy", async () => {
    const lb = createLoadBalancer({
      strategy: stickySession(),
      targets: [
        { id: "node-1", run: async () => "1" },
        { id: "node-2", run: async () => "2" },
        { id: "node-3", run: async () => "3" },
      ],
    });

    const picks = new Set<string>();
    for (let i = 0; i < 10; i++) {
      picks.add((await lb.execute("turn", { sessionId: "agent-alpha" })).targetId);
    }
    expect(picks.size).toBe(1);
  });

  it("balances by RPM/TPM headroom with BudgetAwareStrategy", async () => {
    const lb = createLoadBalancer<string, { text: string; tokens: number }>({
      strategy: budgetAware(),
      extractTokens: (res) => res.tokens,
      targets: [
        {
          id: "small-quota",
          rpmLimit: 2,
          tpmLimit: 1000,
          run: async () => ({ text: "a", tokens: 600 }),
        },
        {
          id: "large-quota",
          rpmLimit: 100,
          tpmLimit: 100_000,
          run: async () => ({ text: "b", tokens: 600 }),
        },
      ],
    });

    const first = await lb.execute("q1");
    const second = await lb.execute("q2");
    expect(new Set([first.targetId, second.targetId])).toEqual(
      new Set(["small-quota", "large-quota"])
    );
    const third = await lb.execute("q3");
    expect(third.targetId).toBe("large-quota");

    const exhaustionLb = createLoadBalancer({
      strategy: budgetAware(),
      targets: [{ id: "tiny", rpmLimit: 1, run: async () => "ok" }],
    });
    await exhaustionLb.execute("1");
    await expect(exhaustionLb.execute("2")).rejects.toBeInstanceOf(LoadBalancerExhaustedError);
  });

  it("queues concurrent tasks in WorkerPoolBalancer without dropping them", async () => {
    const pool = createWorkerPool({
      strategy: leastLoaded(),
      maxQueueSize: 10,
      queueTimeoutMs: 1000,
      targets: [
        {
          id: "worker-1",
          maxConcurrency: 1,
          run: async (id: number) => {
            await new Promise((r) => setTimeout(r, 20));
            return id * 2;
          },
        },
      ],
    });

    const results = await Promise.all([pool.run(1), pool.run(2), pool.run(3)]);
    expect(results.map((r) => r.output)).toEqual([2, 4, 6]);
  });

  it("composes cleanly with AIRateLimiter and FallbackEngine", async () => {
    const limiter = createAIRateLimiter({
      plans: {
        pro: {
          requests: { limit: 50, window: "1m" },
          tokens: { limit: 50_000, window: "1m" },
        },
      },
      resolveUserPlan: () => ({ plan: "pro" }),
    });

    const lb = createLoadBalancer<string, { text: string; usage: { totalTokens: number } }>({
      strategy: leastLoaded(),
      extractTokens: (r) => r.usage.totalTokens,
      targets: [
        {
          id: "primary-pool",
          run: async () => ({ text: "primary-ok", usage: { totalTokens: 120 } }),
        },
      ],
    });

    const fallback = createFallback<string, { text: string; usage: { totalTokens: number } }>({
      providers: [
        {
          id: "lb-primary",
          model: "gpt-4o-mini",
          execute: async (prompt) => (await lb.execute(prompt)).output,
        },
        {
          id: "backup-provider",
          model: "gemini-flash",
          execute: async () => ({ text: "backup-ok", usage: { totalTokens: 80 } }),
        },
      ],
    });

    const result = await limiter.guard({ userId: "u1", tokens: 100 }, () =>
      fallback.execute("hello")
    );
    expect(result.data.text).toBe("primary-ok");
  });
});
