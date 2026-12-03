import {
  LeastFailuresRoutingStrategy,
  createFallback,
} from "../../packages/typescript/reliability/model-fallback/src/fallback-provider";
import {
  RateLimitExceededError,
  createAIRateLimiter,
  type AIQuotaPolicy,
} from "../../packages/typescript/reliability/rate-limiter/src/index";

type Plan = "free" | "pro" | "enterprise";
type Modality = "text" | "image" | "voice";

const MODALITY_POLICIES: Record<Plan, Record<Modality, AIQuotaPolicy>> = {
  free: {
    text: {
      requests: { limit: 15, window: "1m" },
      tokens: { limit: 250_000, window: "1d" },
    },
    image: {
      requests: { limit: 5, window: "1m" },
      tokens: { limit: 3, window: "1d" }, // 3 images/day
    },
    voice: {
      requests: { limit: 5, window: "1m" },
      tokens: { limit: 300, window: "1d" }, // 300 voice-seconds (5 mins/day)
    },
  },
  pro: {
    text: {
      requests: { limit: 60, window: "1m" },
      tokens: { limit: 2_000_000, window: "1d" },
    },
    image: {
      requests: { limit: 20, window: "1m" },
      tokens: { limit: 50, window: "1d" },
    },
    voice: {
      requests: { limit: 30, window: "1m" },
      tokens: { limit: 3_600, window: "1d" }, // 60 mins/day
    },
  },
  enterprise: {
    text: {
      requests: { limit: 500, window: "1m" },
      tokens: { limit: 20_000_000, window: "1d" },
    },
    image: {
      requests: { limit: 100, window: "1m" },
      tokens: { limit: 500, window: "1d" },
    },
    voice: {
      requests: { limit: 120, window: "1m" },
      tokens: { limit: 36_000, window: "1d" }, // 600 mins/day
    },
  },
};

function buildUsers() {
  const users: Array<{ userId: string; plan: Plan }> = [];
  for (let i = 1; i <= 100; i++) users.push({ userId: `free_${i}`, plan: "free" });
  for (let i = 1; i <= 80; i++) users.push({ userId: `pro_${i}`, plan: "pro" });
  for (let i = 1; i <= 20; i++) users.push({ userId: `ent_${i}`, plan: "enterprise" });
  return users;
}

async function main() {
  // Simulated external billing/auth API resolving each user's plan
  const aiLimiter = createAIRateLimiter<Plan>({
    planCacheTtlMs: 60_000,
    resolveUserPlan: async (userId) => {
      if (userId.startsWith("ent_")) return { plan: "enterprise" };
      if (userId.startsWith("pro_")) return { plan: "pro" };
      return { plan: "free" };
    },
    plans: {
      free: MODALITY_POLICIES.free.text,
      pro: MODALITY_POLICIES.pro.text,
      enterprise: MODALITY_POLICIES.enterprise.text,
    },
  });

  const ai = createFallback<
    { modality: Modality; prompt: string; units: number; failPrimary?: boolean },
    { providerOut: string; actualUnits: number }
  >({
    sleep: async () => {},
    retry: { maxRetries: 1, baseDelayMs: 5, maxDelayMs: 50 },
    health: { enabled: true, failureThreshold: 5, cooldownMs: 5_000 },
    routingStrategy: new LeastFailuresRoutingStrategy(),
    providers: [
      {
        id: "primary-gemini-openai",
        model: "gemini-3.5-flash-lite",
        execute: async (input) => {
          if (input.failPrimary) {
            throw Object.assign(new Error("Simulated 503"), { status: 503 });
          }
          return {
            providerOut: `primary:${input.modality}`,
            actualUnits: Math.max(1, Math.floor(input.units * 0.8)),
          };
        },
      },
      {
        id: "fallback-groq",
        model: "qwen/qwen3.8-27b",
        execute: async (input) => ({
          providerOut: `fallback:${input.modality}`,
          actualUnits: Math.max(1, Math.floor(input.units * 0.8)),
        }),
      },
    ],
  });

  const users = buildUsers();
  const stats: Record<
    Plan,
    Record<
      Modality,
      {
        allowed: number;
        denied: number;
        unitsUsed: number;
        extraUnitsBlocked: number;
        fallbacks: number;
      }
    >
  > = {
    free: {
      text: { allowed: 0, denied: 0, unitsUsed: 0, extraUnitsBlocked: 0, fallbacks: 0 },
      image: { allowed: 0, denied: 0, unitsUsed: 0, extraUnitsBlocked: 0, fallbacks: 0 },
      voice: { allowed: 0, denied: 0, unitsUsed: 0, extraUnitsBlocked: 0, fallbacks: 0 },
    },
    pro: {
      text: { allowed: 0, denied: 0, unitsUsed: 0, extraUnitsBlocked: 0, fallbacks: 0 },
      image: { allowed: 0, denied: 0, unitsUsed: 0, extraUnitsBlocked: 0, fallbacks: 0 },
      voice: { allowed: 0, denied: 0, unitsUsed: 0, extraUnitsBlocked: 0, fallbacks: 0 },
    },
    enterprise: {
      text: { allowed: 0, denied: 0, unitsUsed: 0, extraUnitsBlocked: 0, fallbacks: 0 },
      image: { allowed: 0, denied: 0, unitsUsed: 0, extraUnitsBlocked: 0, fallbacks: 0 },
      voice: { allowed: 0, denied: 0, unitsUsed: 0, extraUnitsBlocked: 0, fallbacks: 0 },
    },
  };

  const wallStart = performance.now();

  await Promise.all(
    users.map(async (u, idx) => {
      const workload: Array<{ modality: Modality; units: number; count: number }> =
        u.plan === "free"
          ? [
              { modality: "text", units: 100_000, count: 3 }, // 300k > 250k cap -> 3rd denied
              { modality: "image", units: 2, count: 2 }, // 4 > 3 cap -> 2nd denied
              { modality: "voice", units: 200, count: 2 }, // 400s > 300s cap -> 2nd denied
            ]
          : u.plan === "pro"
            ? [
                { modality: "text", units: 500_000, count: 3 }, // 1.5M <= 2M -> all allowed
                { modality: "image", units: 10, count: 3 }, // 30 <= 50 -> all allowed
                { modality: "voice", units: 600, count: 2 }, // 1200s <= 3600s -> all allowed
              ]
            : [
                { modality: "text", units: 2_000_000, count: 4 },
                { modality: "image", units: 50, count: 3 },
                { modality: "voice", units: 1_800, count: 2 },
              ];

      for (const item of workload) {
        const policy = MODALITY_POLICIES[u.plan][item.modality];
        for (let c = 0; c < item.count; c++) {
          const bucket = stats[u.plan][item.modality];
          try {
            await aiLimiter.enforce({
              userId: u.userId,
              resource: item.modality,
              tokens: item.units,
              policyOverride: policy,
            });

            const res = await ai.execute({
              modality: item.modality,
              prompt: `${item.modality}-${c}`,
              units: item.units,
              failPrimary: (idx + c) % 10 === 0,
            });

            await aiLimiter.reconcile({
              userId: u.userId,
              resource: item.modality,
              reservedTokens: item.units,
              actualTokens: res.data.actualUnits,
              policyOverride: policy,
            });

            bucket.allowed += 1;
            bucket.unitsUsed += res.data.actualUnits;
            if (res.fallbackUsed) bucket.fallbacks += 1;
          } catch (err) {
            if (err instanceof RateLimitExceededError) {
              bucket.denied += 1;
              bucket.extraUnitsBlocked += item.units;
            } else {
              throw err;
            }
          }
        }
      }
    })
  );

  const totalWallMs = Number((performance.now() - wallStart).toFixed(2));
  console.log(
    JSON.stringify(
      {
        totalUsers: users.length,
        breakdownByPlan: { free: 100, pro: 80, enterprise: 20 },
        totalWallMs,
        stats,
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
