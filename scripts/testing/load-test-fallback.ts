import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
  LeastFailuresRoutingStrategy,
  OrderedRoutingStrategy,
  createFallback,
  type ProviderContext,
} from "../../packages/typescript/reliability/model-fallback/src/fallback-provider";

interface FakeUser {
  userId: string;
  apiKey: string;
  tier: "free" | "pro" | "enterprise";
  prompt: string;
}

interface ChaosProfile {
  baseLatencyMs: number;
  jitterMs: number;
  rate429: number;
  rate503: number;
  rateTimeout: number;
}

interface PhaseMetrics {
  name: string;
  users: number;
  totalRequests: number;
  succeeded: number;
  failed: number;
  fallbackCount: number;
  providerCounts: Record<string, number>;
  circuitsOpened: number;
  circuitsClosed: number;
  totalWallMs: number;
  throughputReqPerSec: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  heapDeltaMb: number;
}

function generateFakeUsers(count: number): FakeUser[] {
  const tiers: FakeUser["tier"][] = ["free", "pro", "enterprise"];
  const prompts = [
    "Summarize the incident timeline.",
    "Extract structured JSON from this invoice.",
    "Classify customer support ticket priority.",
    "Generate unit test cases for auth middleware.",
  ];

  return Array.from({ length: count }, (_, i) => ({
    userId: `user_${String(i + 1).padStart(4, "0")}`,
    apiKey: `istmx_test_${(i + 1000).toString(16)}`,
    tier: tiers[i % tiers.length]!,
    prompt: `${prompts[i % prompts.length]!} [req:${i + 1}]`,
  }));
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)
  );
  return Number(sorted[idx]!.toFixed(2));
}

function delayWithSignal(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(
      signal.reason instanceof Error
        ? signal.reason
        : new DOMException("Aborted", "AbortError")
    );
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(
        signal.reason instanceof Error
          ? signal.reason
          : new DOMException("Aborted", "AbortError")
      );
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function createChaosHandler(profile: ChaosProfile) {
  return async (
    input: { user: FakeUser },
    ctx: ProviderContext
  ): Promise<string> => {
    const latency =
      profile.baseLatencyMs + Math.floor(Math.random() * profile.jitterMs);
    await delayWithSignal(latency, ctx.signal);

    const roll = Math.random();
    if (roll < profile.rate429) {
      throw Object.assign(new Error("Simulated 429 rate limit"), {
        status: 429,
        headers: { "Retry-After": "0.01" },
      });
    }
    if (roll < profile.rate429 + profile.rate503) {
      throw Object.assign(new Error("Simulated 503 overload"), { status: 503 });
    }
    if (roll < profile.rate429 + profile.rate503 + profile.rateTimeout) {
      await delayWithSignal(120, ctx.signal);
    }

    return `${ctx.providerId}:${input.user.userId}`;
  };
}

async function runLoadPhase(
  name: string,
  users: FakeUser[],
  primaryProfile: ChaosProfile,
  useMinHeapRouter: boolean
): Promise<PhaseMetrics> {
  let circuitsOpened = 0;
  let circuitsClosed = 0;

  const engine = createFallback<{ user: FakeUser }, string>({
    timeoutMs: 45,
    retry: { maxRetries: 1, baseDelayMs: 5, maxDelayMs: 25, jitter: 0.2 },
    health: { enabled: true, failureThreshold: 3, cooldownMs: 80 },
    routingStrategy: useMinHeapRouter
      ? new LeastFailuresRoutingStrategy()
      : new OrderedRoutingStrategy(),
    hooks: {
      onCircuitOpen: () => {
        circuitsOpened += 1;
      },
      onCircuitClose: () => {
        circuitsClosed += 1;
      },
    },
    providers: [
      {
        id: "gemini-sim",
        model: "gemini-3.5-flash-lite",
        execute: createChaosHandler(primaryProfile),
      },
      {
        id: "groq-sim",
        model: "qwen/qwen3.8-27b",
        execute: createChaosHandler({
          baseLatencyMs: 3,
          jitterMs: 6,
          rate429: 0.01,
          rate503: 0.01,
          rateTimeout: 0,
        }),
      },
      {
        id: "backup-sim",
        model: "fallback-safe",
        execute: createChaosHandler({
          baseLatencyMs: 4,
          jitterMs: 4,
          rate429: 0,
          rate503: 0,
          rateTimeout: 0,
        }),
      },
    ],
  });

  const heapBefore = process.memoryUsage().heapUsed;
  const latencies: number[] = [];
  const providerCounts: Record<string, number> = {};
  let succeeded = 0;
  let failed = 0;
  let fallbackCount = 0;

  const wallStart = performance.now();

  await Promise.all(
    users.map(async (user) => {
      const reqStart = performance.now();
      try {
        const res = await engine.execute({ user });
        succeeded += 1;
        if (res.fallbackUsed) fallbackCount += 1;
        providerCounts[res.providerId] =
          (providerCounts[res.providerId] ?? 0) + 1;
      } catch {
        failed += 1;
      } finally {
        latencies.push(performance.now() - reqStart);
      }
    })
  );

  const totalWallMs = performance.now() - wallStart;
  const heapAfter = process.memoryUsage().heapUsed;
  latencies.sort((a, b) => a - b);

  return {
    name,
    users: users.length,
    totalRequests: users.length,
    succeeded,
    failed,
    fallbackCount,
    providerCounts,
    circuitsOpened,
    circuitsClosed,
    totalWallMs: Number(totalWallMs.toFixed(2)),
    throughputReqPerSec: Math.round((users.length / totalWallMs) * 1000),
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    p99Ms: percentile(latencies, 99),
    maxMs: percentile(latencies, 100),
    heapDeltaMb: Number(((heapAfter - heapBefore) / (1024 * 1024)).toFixed(2)),
  };
}

async function runHttpServerLoadPhase(users: FakeUser[]): Promise<PhaseMetrics> {
  let circuitsOpened = 0;
  let circuitsClosed = 0;

  const engine = createFallback<{ userId: string; prompt: string }, string>({
    timeoutMs: 60,
    retry: { maxRetries: 1, baseDelayMs: 5, maxDelayMs: 25 },
    health: { enabled: true, failureThreshold: 3, cooldownMs: 80 },
    routingStrategy: new LeastFailuresRoutingStrategy(),
    hooks: {
      onCircuitOpen: () => {
        circuitsOpened += 1;
      },
      onCircuitClose: () => {
        circuitsClosed += 1;
      },
    },
    providers: [
      {
        id: "gemini-http-sim",
        model: "gemini-3.5-flash-lite",
        execute: async (input, ctx) => {
          await delayWithSignal(2, ctx.signal);
          if (Math.random() < 0.2) {
            throw Object.assign(new Error("503"), { status: 503 });
          }
          return `ok:${input.userId}`;
        },
      },
      {
        id: "groq-http-sim",
        model: "qwen/qwen3.8-27b",
        execute: async (input, ctx) => {
          await delayWithSignal(2, ctx.signal);
          return `fallback:${input.userId}`;
        },
      },
    ],
  });

  const server = createServer(async (req, res) => {
    const userId = String(req.headers["x-user-id"] ?? "anonymous");
    try {
      const result = await engine.execute({ userId, prompt: "ping" });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          providerId: result.providerId,
          fallbackUsed: result.fallbackUsed,
        })
      );
    } catch {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "all_providers_failed" }));
    }
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const url = `http://127.0.0.1:${port}/ai`;

  const heapBefore = process.memoryUsage().heapUsed;
  const latencies: number[] = [];
  const providerCounts: Record<string, number> = {};
  let succeeded = 0;
  let failed = 0;
  let fallbackCount = 0;

  const wallStart = performance.now();

  await Promise.all(
    users.map(async (user) => {
      const reqStart = performance.now();
      try {
        const resp = await fetch(url, {
          headers: {
            "x-user-id": user.userId,
            "x-api-key": user.apiKey,
          },
        });
        if (!resp.ok) {
          failed += 1;
          return;
        }
        const body = (await resp.json()) as {
          providerId: string;
          fallbackUsed: boolean;
        };
        succeeded += 1;
        if (body.fallbackUsed) fallbackCount += 1;
        providerCounts[body.providerId] =
          (providerCounts[body.providerId] ?? 0) + 1;
      } catch {
        failed += 1;
      } finally {
        latencies.push(performance.now() - reqStart);
      }
    })
  );

  const totalWallMs = performance.now() - wallStart;
  const heapAfter = process.memoryUsage().heapUsed;
  server.close();
  latencies.sort((a, b) => a - b);

  return {
    name: "Phase C: Local HTTP Server (300 Concurrent Fake Users)",
    users: users.length,
    totalRequests: users.length,
    succeeded,
    failed,
    fallbackCount,
    providerCounts,
    circuitsOpened,
    circuitsClosed,
    totalWallMs: Number(totalWallMs.toFixed(2)),
    throughputReqPerSec: Math.round((users.length / totalWallMs) * 1000),
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    p99Ms: percentile(latencies, 99),
    maxMs: percentile(latencies, 100),
    heapDeltaMb: Number(((heapAfter - heapBefore) / (1024 * 1024)).toFixed(2)),
  };
}

async function main() {
  const users1000 = generateFakeUsers(1000);
  const users300 = users1000.slice(0, 300);

  const phaseA = await runLoadPhase(
    "Phase A: 1,000 Fake Users (Normal Traffic, Ordered Router)",
    users1000,
    {
      baseLatencyMs: 3,
      jitterMs: 8,
      rate429: 0.02,
      rate503: 0.02,
      rateTimeout: 0.01,
    },
    false
  );

  const phaseB = await runLoadPhase(
    "Phase B: 1,000 Fake Users (70% Primary Chaos Outage, Min-Heap Router)",
    users1000,
    {
      baseLatencyMs: 4,
      jitterMs: 10,
      rate429: 0.2,
      rate503: 0.4,
      rateTimeout: 0.1,
    },
    true
  );

  const phaseC = await runHttpServerLoadPhase(users300);

  console.log(JSON.stringify({ phaseA, phaseB, phaseC }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
