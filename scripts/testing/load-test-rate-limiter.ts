import {
  LeastFailuresRoutingStrategy,
  createFallback,
} from "../../packages/typescript/reliability/model-fallback/src/fallback-provider";
import {
  ConcurrencyLimiter,
  FixedWindowAlgorithm,
  LeakyBucketAlgorithm,
  MemoryRateLimitStore,
  RateLimitExceededError,
  RateLimitKey,
  SlidingWindowAlgorithm,
  TokenBucketAlgorithm,
  createAIRateLimiter,
  createRateLimiter,
  toRateLimitHeaders,
} from "../../packages/typescript/reliability/rate-limiter/src/index";

type UserRole = "free" | "pro" | "startup" | "enterprise";

interface FakeUser {
  userId: string;
  role: UserRole;
  requestsToSend: number;
  estimatedTokensPerReq: number;
}

interface RoleSummary {
  role: UserRole;
  users: number;
  totalRequests: number;
  allowed: number;
  denied: number;
  allowRatePct: number;
  p50Ms: number;
  p95Ms: number;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)
  );
  return Number(sorted[idx]!.toFixed(3));
}

function generateMultiRoleUsers(): FakeUser[] {
  const users: FakeUser[] = [];
  const specs: Array<{
    role: UserRole;
    count: number;
    requestsToSend: number;
    estimatedTokensPerReq: number;
  }> = [
    { role: "free", count: 400, requestsToSend: 5, estimatedTokensPerReq: 200 },
    { role: "pro", count: 400, requestsToSend: 5, estimatedTokensPerReq: 400 },
    { role: "startup", count: 250, requestsToSend: 4, estimatedTokensPerReq: 800 },
    { role: "enterprise", count: 150, requestsToSend: 4, estimatedTokensPerReq: 1500 },
  ];

  let idx = 1;
  for (const spec of specs) {
    for (let i = 0; i < spec.count; i++) {
      users.push({
        userId: `${spec.role}_${String(idx).padStart(4, "0")}`,
        role: spec.role,
        requestsToSend: spec.requestsToSend,
        estimatedTokensPerReq: spec.estimatedTokensPerReq,
      });
      idx += 1;
    }
  }
  return users;
}

async function runIndependentAlgorithmChecks() {
  let nowMs = 60_000;
  const store = new MemoryRateLimitStore(() => nowMs);

  const tb = createRateLimiter({
    store,
    now: () => nowMs,
    algorithm: new TokenBucketAlgorithm({
      capacity: 100,
      refillPerWindow: 60,
      window: "1m",
    }),
  });
  const fw = createRateLimiter({
    store,
    now: () => nowMs,
    algorithm: new FixedWindowAlgorithm({ limit: 3, window: "1m" }),
  });
  const sw = createRateLimiter({
    store,
    now: () => nowMs,
    algorithm: new SlidingWindowAlgorithm({ limit: 3, window: "1m" }),
  });
  const lb = createRateLimiter({
    store,
    now: () => nowMs,
    algorithm: new LeakyBucketAlgorithm({
      capacity: 2,
      leakPerWindow: 1,
      window: "1s",
    }),
  });
  const conc = new ConcurrencyLimiter({ maxConcurrent: 2, now: () => nowMs });

  const tbOk = (await tb.consume("ind:tb", 60)).allowed;
  await tb.reconcile("ind:tb", 60, 20);
  const tbAfterReconcile = (await tb.consume("ind:tb", 60)).allowed;

  const fwAllowed = [
    (await fw.consume("ind:fw")).allowed,
    (await fw.consume("ind:fw")).allowed,
    (await fw.consume("ind:fw")).allowed,
    (await fw.consume("ind:fw")).allowed,
  ];

  const swAllowed = [
    (await sw.consume("ind:sw")).allowed,
    (await sw.consume("ind:sw")).allowed,
    (await sw.consume("ind:sw")).allowed,
    (await sw.consume("ind:sw")).allowed,
  ];

  const lbAllowed = [
    (await lb.consume("ind:lb", 2)).allowed,
    (await lb.consume("ind:lb", 1)).allowed,
  ];

  const l1 = await conc.acquire("ind:conc");
  const l2 = await conc.acquire("ind:conc");
  let thirdRejected = false;
  try {
    await conc.acquire("ind:conc");
  } catch (err) {
    thirdRejected = err instanceof RateLimitExceededError;
  }
  await l1.release();
  await l2.release();

  return {
    tokenBucketReconcilePassed: tbOk && tbAfterReconcile,
    fixedWindowPattern: fwAllowed,
    slidingWindowPattern: swAllowed,
    leakyBucketPattern: lbAllowed,
    concurrencyRejectedThirdSlot: thirdRejected,
    sampleHeaders: toRateLimitHeaders(await fw.consume("ind:fw")),
  };
}

async function runMultiRoleSimulation(users: FakeUser[]) {
  const roleLimiter = createAIRateLimiter<UserRole>({
    plans: {
      free: {
        requests: { limit: 3, window: "1m" },
        tokens: { limit: 500, window: "1d" },
      },
      pro: {
        requests: { limit: 10, window: "1m" },
        tokens: { limit: 1_500, window: "1d" },
      },
      startup: {
        requests: { limit: 10, window: "1m" },
        tokens: { limit: 10_000, window: "1d" },
      },
      enterprise: {
        requests: { limit: 100, window: "1m" },
        tokens: { limit: 100_000, window: "1d" },
      },
    },
  });

  const summaryMap: Record<
    UserRole,
    { users: number; total: number; allowed: number; denied: number; latencies: number[] }
  > = {
    free: { users: 0, total: 0, allowed: 0, denied: 0, latencies: [] },
    pro: { users: 0, total: 0, allowed: 0, denied: 0, latencies: [] },
    startup: { users: 0, total: 0, allowed: 0, denied: 0, latencies: [] },
    enterprise: { users: 0, total: 0, allowed: 0, denied: 0, latencies: [] },
  };

  const wallStart = performance.now();

  await Promise.all(
    users.map(async (user) => {
      const bucket = summaryMap[user.role];
      bucket.users += 1;

      for (let r = 0; r < user.requestsToSend; r++) {
        const start = performance.now();
        const verdict = await roleLimiter.consume({
          userId: user.userId,
          plan: user.role,
          tokens: user.estimatedTokensPerReq,
        });
        bucket.latencies.push(performance.now() - start);
        bucket.total += 1;
        if (verdict.allowed) {
          bucket.allowed += 1;
        } else {
          bucket.denied += 1;
        }
      }
    })
  );

  const totalWallMs = Number((performance.now() - wallStart).toFixed(2));
  const totalOps = users.reduce((acc, u) => acc + u.requestsToSend, 0);

  const roles: RoleSummary[] = (
    ["free", "pro", "startup", "enterprise"] as const
  ).map((role) => {
    const s = summaryMap[role];
    s.latencies.sort((a, b) => a - b);
    return {
      role,
      users: s.users,
      totalRequests: s.total,
      allowed: s.allowed,
      denied: s.denied,
      allowRatePct: Number(((s.allowed / s.total) * 100).toFixed(1)),
      p50Ms: percentile(s.latencies, 50),
      p95Ms: percentile(s.latencies, 95),
    };
  });

  return {
    totalUsers: users.length,
    totalOperations: totalOps,
    totalWallMs,
    throughputOpsPerSec: Math.round((totalOps / totalWallMs) * 1000),
    roles,
  };
}

async function runFallbackRateLimitIntegration() {
  const providerLimiter = createRateLimiter({
    algorithm: new FixedWindowAlgorithm({ limit: 30, window: "1m" }),
  });
  const tokenLimiter = createRateLimiter({
    algorithm: new TokenBucketAlgorithm({
      capacity: 10_000,
      refillPerWindow: 10_000,
      window: "1m",
    }),
  });
  const concLimiter = new ConcurrencyLimiter({ maxConcurrent: 25 });

  const ai = createFallback<
    { userId: string; role: UserRole; estTokens: number },
    { reply: string; actualTokens: number }
  >({
    sleep: async () => {},
    retry: { maxRetries: 1, maxDelayMs: 500 },
    health: { failureThreshold: 5, cooldownMs: 5_000 },
    routingStrategy: new LeastFailuresRoutingStrategy(),
    providers: [
      {
        id: "gemini-primary",
        model: "gemini-3.5-flash-lite",
        execute: async (input, ctx) => {
          await providerLimiter.enforce(
            RateLimitKey.forProvider(ctx.providerId, ctx.model)
          );
          return concLimiter.run(ctx.providerId, async () => {
            await tokenLimiter.enforce(
              RateLimitKey.forUser(input.userId, input.role),
              input.estTokens
            );
            const actualTokens = Math.max(50, Math.floor(input.estTokens * 0.6));
            await tokenLimiter.reconcile(
              RateLimitKey.forUser(input.userId, input.role),
              input.estTokens,
              actualTokens
            );
            return { reply: `gemini:${input.userId}`, actualTokens };
          });
        },
      },
      {
        id: "groq-fallback",
        model: "qwen/qwen3.8-27b",
        execute: async (input) => ({
          reply: `groq:${input.userId}`,
          actualTokens: Math.floor(input.estTokens * 0.5),
        }),
      },
    ],
  });

  const sampleUsers = generateMultiRoleUsers().slice(0, 100);
  const providerCounts: Record<string, number> = {};
  let fallbacks = 0;
  let succeeded = 0;
  let failed = 0;

  const start = performance.now();
  await Promise.all(
    sampleUsers.map(async (u) => {
      try {
        const res = await ai.execute({
          userId: u.userId,
          role: u.role,
          estTokens: u.estimatedTokensPerReq,
        });
        succeeded += 1;
        if (res.fallbackUsed) fallbacks += 1;
        providerCounts[res.providerId] =
          (providerCounts[res.providerId] ?? 0) + 1;
      } catch {
        failed += 1;
      }
    })
  );

  return {
    users: sampleUsers.length,
    succeeded,
    failed,
    fallbacks,
    providerCounts,
    totalWallMs: Number((performance.now() - start).toFixed(2)),
  };
}

async function main() {
  const independent = await runIndependentAlgorithmChecks();
  const multiRole = await runMultiRoleSimulation(generateMultiRoleUsers());
  const fallbackIntegration = await runFallbackRateLimitIntegration();

  console.log(
    JSON.stringify(
      { independent, multiRole, fallbackIntegration },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
