import {
  MidStreamError,
  NonIdempotentRetryError,
  TimeoutError,
  createFallback,
} from "../../packages/typescript/reliability/model-fallback/src/fallback-provider";
import {
  FixedWindowAlgorithm,
  RateLimitExceededError,
  RedisRateLimitStore,
  TokenBucketAlgorithm,
  createAIRateLimiter,
  createRateLimiter,
  rateLimit,
  type RedisLikeClient,
} from "../../packages/typescript/reliability/rate-limiter/src/index";

function createSharedMockRedis(failMode: () => boolean): RedisLikeClient {
  const kv = new Map<string, string>();
  return {
    get: async (k) => {
      if (failMode()) throw new Error("ECONNREFUSED: Redis down");
      return kv.get(k) ?? null;
    },
    set: async (k, v) => {
      if (failMode()) throw new Error("ECONNREFUSED: Redis down");
      kv.set(k, v);
      return "OK";
    },
    del: async (k) => {
      if (failMode()) throw new Error("ECONNREFUSED: Redis down");
      return kv.delete(k) ? 1 : 0;
    },
    incrbyfloat: async (k, delta) => {
      if (failMode()) throw new Error("ECONNREFUSED: Redis down");
      const next = Number(kv.get(k) ?? "0") + delta;
      kv.set(k, String(next));
      return String(next);
    },
  };
}

async function testFallbackMatrix() {
  // 1. Auth error (401) -> fatal, no fallback
  let secCalled = 0;
  const authEngine = createFallback<string, string>({
    retry: { maxRetries: 2 },
    sleep: async () => {},
    providers: [
      {
        id: "p1",
        model: "m1",
        execute: async () => {
          throw Object.assign(new Error("Invalid key"), { status: 401 });
        },
      },
      {
        id: "p2",
        model: "m2",
        execute: async () => {
          secCalled += 1;
          return "should-not-run";
        },
      },
    ],
  });
  let authBlocked = false;
  try {
    await authEngine.execute("x");
  } catch {
    authBlocked = secCalled === 0;
  }

  // 2. Timeout + 429 + malformed response -> fallback succeeds
  const fallbackEngine = createFallback<string, string>({
    timeoutMs: 20,
    retry: { maxRetries: 1, baseDelayMs: 5, maxDelayMs: 50 },
    sleep: async () => {},
    providers: [
      {
        id: "timeout-p",
        model: "m1",
        execute: (_i, ctx) =>
          new Promise((_, rej) =>
            ctx.signal.addEventListener("abort", () =>
              rej(new TimeoutError("timeout-p", 20))
            )
          ),
      },
      {
        id: "rate-429-p",
        model: "m2",
        execute: async () => {
          throw Object.assign(new Error("429"), {
            status: 429,
            headers: { "Retry-After": "10" }, // exceeds 50ms budget -> immediate fallback
          });
        },
      },
      {
        id: "malformed-p",
        model: "m3",
        execute: async () => {
          throw new SyntaxError("Unexpected token < in JSON");
        },
      },
      {
        id: "healthy-p",
        model: "m4",
        execute: async () => "recovered",
      },
    ],
  });
  const fbRes = await fallbackEngine.execute("go");

  // 3. Streaming: mid-stream failure throws MidStreamError without stitching
  let secondStreamCalled = false;
  const streamEngine = createFallback<string, never, string>({
    retry: { maxRetries: 0 },
    providers: [
      {
        id: "s1",
        model: "m1",
        async *stream() {
          yield "part-1";
          throw Object.assign(new Error("stream broke"), { status: 503 });
        },
      },
      {
        id: "s2",
        model: "m2",
        async *stream() {
          secondStreamCalled = true;
          yield "part-2";
        },
      },
    ],
  });
  let midStreamCaught = false;
  try {
    for await (const _ of streamEngine.stream("s")) {
      // consume
    }
  } catch (err) {
    midStreamCaught = err instanceof MidStreamError && !secondStreamCalled;
  }

  // 4. Retry safety: idempotent: false prevents duplicate execution
  let nonIdemSecCalled = 0;
  const nonIdemEngine = createFallback<string, string>({
    retry: { maxRetries: 2 },
    sleep: async () => {},
    providers: [
      {
        id: "p1",
        model: "m1",
        execute: async () => {
          throw Object.assign(new Error("503"), { status: 503 });
        },
      },
      {
        id: "p2",
        model: "m2",
        execute: async () => {
          nonIdemSecCalled += 1;
          return "dup";
        },
      },
    ],
  });
  let nonIdemSafe = false;
  try {
    await nonIdemEngine.execute("charge", { idempotent: false });
  } catch (err) {
    nonIdemSafe =
      err instanceof NonIdempotentRetryError && nonIdemSecCalled === 0;
  }

  // 5. Provider recovery: open -> cooldown -> half_open -> closed
  let nowMs = 0;
  let failP1 = true;
  const recoveryEngine = createFallback<string, string>({
    now: () => nowMs,
    sleep: async () => {},
    retry: { maxRetries: 0 },
    health: { failureThreshold: 1, cooldownMs: 1000 },
    providers: [
      {
        id: "p1",
        model: "m1",
        execute: async () => {
          if (failP1) throw Object.assign(new Error("503"), { status: 503 });
          return "p1-back";
        },
      },
      { id: "p2", model: "m2", execute: async () => "p2-ok" },
    ],
  });
  await recoveryEngine.execute("1"); // opens p1
  const openState = recoveryEngine.getHealthSnapshot()[0]?.state;
  nowMs += 1001;
  failP1 = false;
  const recovered = await recoveryEngine.execute("2");
  const closedState = recoveryEngine.getHealthSnapshot()[0]?.state;

  return {
    authErrorFatalNoFallback: authBlocked,
    timeout429MalformedFallback:
      fbRes.providerId === "healthy-p" &&
      fbRes.fallbackUsed &&
      fbRes.attempts.length === 5,
    midStreamErrorNoStitching: midStreamCaught,
    nonIdempotentRetrySafe: nonIdemSafe,
    providerCircuitRecovery:
      openState === "open" &&
      recovered.providerId === "p1" &&
      closedState === "closed",
  };
}

async function testRateLimiterMatrix() {
  // 1. Distributed consistency: 3 app instances sharing 1 Redis store (limit 10)
  let redisDown = false;
  const sharedRedis = createSharedMockRedis(() => redisDown);
  const instances = [0, 1, 2].map(() =>
    createRateLimiter({
      store: new RedisRateLimitStore(sharedRedis),
      algorithm: new FixedWindowAlgorithm({ limit: 10, window: "1m" }),
    })
  );

  let distAllowed = 0;
  for (let i = 0; i < 18; i++) {
    const inst = instances[i % 3]!;
    if ((await inst.consume("shared:org1")).allowed) distAllowed += 1;
  }

  // 2. Race conditions: 100 simultaneous requests hitting exact quota boundary (limit 10)
  const raceLimiter = rateLimit({ limit: 10, window: "1m", algorithm: "fixed-window" });
  const raceResults = await Promise.all(
    Array.from({ length: 100 }, () => raceLimiter.consume("race:key"))
  );
  const raceAllowed = raceResults.filter((r) => r.allowed).length;
  const raceDenied = raceResults.filter((r) => !r.allowed).length;

  // 3. Reconciliation: refund, overage clamping, and guard() single-reconcile
  const recLimiter = createRateLimiter({
    algorithm: new TokenBucketAlgorithm({
      capacity: 500,
      refillPerWindow: 500,
      window: "1d",
    }),
  });
  await recLimiter.consume("rec:u1", 300); // rem 200
  await recLimiter.reconcile("rec:u1", 300, 100); // refund 200 -> rem 400
  const afterRefund = await recLimiter.consume("rec:u1", 400); // rem 0
  await recLimiter.reconcile("rec:u1", 100, 350); // overage clamped to 0
  const afterOverage = await recLimiter.consume("rec:u1", 1);

  // 4. Plan caching: stale cache vs invalidatePlanCache vs TTL expiry
  let nowMs = 1_000;
  let remotePlan: "free" | "pro" = "free";
  const planLimiter = createAIRateLimiter<"free" | "pro">({
    now: () => nowMs,
    planCacheTtlMs: 5_000,
    resolveUserPlan: async () => ({ plan: remotePlan }),
    plans: {
      free: { requests: { limit: 1, window: "1m" }, tokens: { limit: 100, window: "1d" } },
      pro: { requests: { limit: 10, window: "1m" }, tokens: { limit: 5_000, window: "1d" } },
    },
  });
  const beforeUpgrade = await planLimiter.consume({ userId: "u1", tokens: 200 });
  remotePlan = "pro";
  const whileCached = await planLimiter.consume({ userId: "u1", tokens: 200 });
  nowMs += 5_001; // cache expires
  const afterExpiry = await planLimiter.consume({ userId: "u1", tokens: 200 });

  // 5. Redis outage & recovery
  redisDown = true;
  let outageCaught = false;
  try {
    await instances[0]!.consume("outage:k");
  } catch {
    outageCaught = true;
  }
  redisDown = false;
  const afterRedisRecovery = (await instances[0]!.consume("outage:k")).allowed;

  return {
    distributed3InstancesLimit10Allowed: distAllowed,
    race100SimultaneousLimit10: { allowed: raceAllowed, denied: raceDenied },
    reconciliationRefundAndOverageClamped:
      afterRefund.allowed && !afterOverage.allowed,
    planCacheStaleThenUpgradedOnExpiry:
      !beforeUpgrade.allowed && !whileCached.allowed && afterExpiry.allowed,
    redisOutageCaughtAndRecovered: outageCaught && afterRedisRecovery,
  };
}

async function testCombinedAndUniversal() {
  // Universal HTTP gateway rate limiter + AI plan limiter + FallbackEngine
  const sharedRedis = createSharedMockRedis(() => false);
  const universalGateway = rateLimit({
    limit: 30,
    window: "1m",
    algorithm: "sliding-window",
    store: new RedisRateLimitStore(sharedRedis),
  });

  const aiLimiter = createAIRateLimiter<"free" | "pro" | "enterprise">({
    store: new RedisRateLimitStore(sharedRedis, "istmx:ai:"),
    plans: {
      free: { requests: { limit: 3, window: "1m" }, tokens: { limit: 500, window: "1d" } },
      pro: { requests: { limit: 10, window: "1m" }, tokens: { limit: 5_000, window: "1d" } },
      enterprise: { requests: { limit: 50, window: "1m" }, tokens: { limit: 50_000, window: "1d" } },
    },
  });

  const ai = createFallback<
    { prompt: string; actualTokens: number; failPrimary?: boolean },
    { text: string; usage: { totalTokens: number } }
  >({
    sleep: async () => {},
    retry: { maxRetries: 1, baseDelayMs: 5, maxDelayMs: 50 },
    providers: [
      {
        id: "gemini",
        model: "gemini-3.5-flash-lite",
        execute: async (input) => {
          if (input.failPrimary) {
            throw Object.assign(new Error("503"), { status: 503 });
          }
          return {
            text: `gemini:${input.prompt}`,
            usage: { totalTokens: input.actualTokens },
          };
        },
      },
      {
        id: "groq",
        model: "qwen/qwen3.8-27b",
        execute: async (input) => ({
          text: `groq:${input.prompt}`,
          usage: { totalTokens: input.actualTokens },
        }),
      },
    ],
  });

  const users = [
    ...Array.from({ length: 10 }, (_, i) => ({
      userId: `free_${i + 1}`,
      plan: "free" as const,
      est: 300,
      actual: 200,
      calls: 3, // 3*200 = 600 > 500 -> 3rd call blocked by AI token quota
    })),
    ...Array.from({ length: 10 }, (_, i) => ({
      userId: `pro_${i + 1}`,
      plan: "pro" as const,
      est: 1000,
      actual: 800,
      calls: 2,
    })),
    ...Array.from({ length: 5 }, (_, i) => ({
      userId: `ent_${i + 1}`,
      plan: "enterprise" as const,
      est: 2000,
      actual: 1500,
      calls: 2,
    })),
  ];

  let gatewayAllowed = 0;
  let gatewayDenied = 0;
  let aiAllowed = 0;
  let aiDenied = 0;
  let fallbacks = 0;

  for (const u of users) {
    for (let c = 0; c < u.calls; c++) {
      try {
        await universalGateway.enforce("global:api");
        gatewayAllowed += 1;
      } catch (err) {
        if (err instanceof RateLimitExceededError) {
          gatewayDenied += 1;
          continue;
        }
        throw err;
      }

      try {
        const res = await aiLimiter.guard(
          { userId: u.userId, plan: u.plan, resource: "text", tokens: u.est },
          () =>
            ai.execute({
              prompt: `p-${c}`,
              actualTokens: u.actual,
              failPrimary: c % 2 === 1,
            })
        );
        aiAllowed += 1;
        if (res.fallbackUsed) fallbacks += 1;
      } catch (err) {
        if (err instanceof RateLimitExceededError) {
          aiDenied += 1;
        } else {
          throw err;
        }
      }
    }
  }

  return {
    totalRequestsAttempted: users.reduce((s, u) => s + u.calls, 0),
    universalGateway: { allowed: gatewayAllowed, denied: gatewayDenied },
    aiLimiterAndFallback: {
      allowed: aiAllowed,
      deniedByUserQuota: aiDenied,
      providerFallbacks: fallbacks,
    },
  };
}

async function main() {
  const fallbackMatrix = await testFallbackMatrix();
  const rateLimiterMatrix = await testRateLimiterMatrix();
  const combinedAndUniversal = await testCombinedAndUniversal();

  console.log(
    JSON.stringify(
      { fallbackMatrix, rateLimiterMatrix, combinedAndUniversal },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
