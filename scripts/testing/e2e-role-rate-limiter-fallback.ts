import {
  LeastFailuresRoutingStrategy,
  createFallback,
} from "../../packages/typescript/reliability/model-fallback/src/fallback-provider";
import {
  RateLimitExceededError,
  createAIRateLimiter,
  toRateLimitHeaders,
} from "../../packages/typescript/reliability/rate-limiter/src/index";

type Role = "free" | "pro" | "startup" | "enterprise";

interface TestUser {
  userId: string;
  role: Role;
  requests: Array<{
    prompt: string;
    estimatedTokens: number;
    actualTokens: number;
    simulatePrimaryOutage?: boolean;
  }>;
}

const ROLE_POLICIES = {
  free: {
    requests: { limit: 3, window: "1m" as const },
    tokens: { limit: 500, window: "1d" as const },
  },
  pro: {
    requests: { limit: 10, window: "1m" as const },
    tokens: { limit: 2_000, window: "1d" as const },
  },
  startup: {
    requests: { limit: 25, window: "1m" as const },
    tokens: { limit: 5_000, window: "1d" as const },
  },
  enterprise: {
    requests: { limit: 100, window: "1m" as const },
    tokens: { limit: 20_000, window: "1d" as const },
  },
};

async function main() {
  const roleLimiter = createAIRateLimiter<Role>({
    plans: ROLE_POLICIES,
  });

  const ai = createFallback<
    {
      userId: string;
      role: Role;
      prompt: string;
      actualTokens: number;
      simulatePrimaryOutage?: boolean;
    },
    { text: string; actualTokens: number }
  >({
    sleep: async () => {},
    retry: { maxRetries: 1, baseDelayMs: 5, maxDelayMs: 100 },
    health: { enabled: true, failureThreshold: 3, cooldownMs: 5_000 },
    routingStrategy: new LeastFailuresRoutingStrategy(),
    providers: [
      {
        id: "gemini",
        model: "gemini-3.5-flash-lite",
        execute: async (input) => {
          if (input.simulatePrimaryOutage) {
            throw Object.assign(new Error("Simulated Gemini 503"), {
              status: 503,
            });
          }
          return {
            text: `gemini:${input.prompt}`,
            actualTokens: input.actualTokens,
          };
        },
      },
      {
        id: "groq",
        model: "qwen/qwen3.8-27b",
        execute: async (input) => ({
          text: `groq:${input.prompt}`,
          actualTokens: input.actualTokens,
        }),
      },
    ],
  });

  const users: TestUser[] = [
    {
      userId: "alice_free",
      role: "free",
      requests: [
        { prompt: "Hello", estimatedTokens: 300, actualTokens: 180 },
        { prompt: "Summarize", estimatedTokens: 250, actualTokens: 220, simulatePrimaryOutage: true },
        { prompt: "Extra over-quota 1", estimatedTokens: 200, actualTokens: 200 },
        { prompt: "Extra over-quota 2", estimatedTokens: 150, actualTokens: 150 },
      ],
    },
    {
      userId: "bob_pro",
      role: "pro",
      requests: [
        { prompt: "Code review", estimatedTokens: 900, actualTokens: 750 },
        { prompt: "Refactor", estimatedTokens: 800, actualTokens: 650, simulatePrimaryOutage: true },
        { prompt: "Draft docs", estimatedTokens: 500, actualTokens: 450 },
        { prompt: "Extra over-quota", estimatedTokens: 400, actualTokens: 400 },
      ],
    },
    {
      userId: "carol_startup",
      role: "startup",
      requests: [
        { prompt: "Batch 1", estimatedTokens: 2_000, actualTokens: 1_800 },
        { prompt: "Batch 2", estimatedTokens: 2_000, actualTokens: 1_900 },
        { prompt: "Batch 3", estimatedTokens: 1_200, actualTokens: 1_000 },
        { prompt: "Extra over-quota", estimatedTokens: 800, actualTokens: 800 },
      ],
    },
    {
      userId: "dave_enterprise",
      role: "enterprise",
      requests: [
        { prompt: "Pipeline 1", estimatedTokens: 5_000, actualTokens: 4_200 },
        { prompt: "Pipeline 2", estimatedTokens: 6_000, actualTokens: 5_100, simulatePrimaryOutage: true },
        { prompt: "Pipeline 3", estimatedTokens: 4_000, actualTokens: 3_500 },
      ],
    },
  ];

  const userReports = [];

  for (const user of users) {
    const policy = ROLE_POLICIES[user.role];
    let requestsSent = 0;
    let requestsAllowed = 0;
    let requestsDenied = 0;
    let tokensUsedActual = 0;
    let extraTokensAttempted = 0;
    let fallbackCount = 0;
    const providerHits: Record<string, number> = {};
    const deniedDetails: Array<{ prompt: string; deniedBy: string; retryAfterSec?: string }> = [];

    for (const req of user.requests) {
      requestsSent += 1;
      try {
        await roleLimiter.enforce({
          userId: user.userId,
          plan: user.role,
          tokens: req.estimatedTokens,
        });

        requestsAllowed += 1;
        const result = await ai.execute({
          userId: user.userId,
          role: user.role,
          prompt: req.prompt,
          actualTokens: req.actualTokens,
          simulatePrimaryOutage: req.simulatePrimaryOutage,
        });

        await roleLimiter.reconcile({
          userId: user.userId,
          plan: user.role,
          reservedTokens: req.estimatedTokens,
          actualTokens: result.data.actualTokens,
        });

        tokensUsedActual += result.data.actualTokens;
        if (result.fallbackUsed) fallbackCount += 1;
        providerHits[result.providerId] =
          (providerHits[result.providerId] ?? 0) + 1;
      } catch (err) {
        if (err instanceof RateLimitExceededError) {
          requestsDenied += 1;
          extraTokensAttempted += req.estimatedTokens;
          const headers = toRateLimitHeaders(err.verdict);
          deniedDetails.push({
            prompt: req.prompt,
            deniedBy: err.verdict.key.includes(":tok") ? "tokens" : "requests",
            retryAfterSec: headers["Retry-After"],
          });
        } else {
          throw err;
        }
      }
    }

    const postCheck = await roleLimiter.consume({
      userId: user.userId,
      plan: user.role,
      requests: 0,
      tokens: 0,
    });

    userReports.push({
      userId: user.userId,
      role: user.role,
      tokensGiven: policy.tokens.limit,
      requestsLimitPerMin: policy.requests.limit,
      requestsSent,
      requestsAllowed,
      requestsDenied,
      tokensUsedActual,
      tokensRemainingApprox: Math.max(0, policy.tokens.limit - tokensUsedActual),
      extraTokensAttempted,
      fallbackCount,
      providerHits,
      deniedDetails,
      postCheckAllowed: postCheck.allowed,
    });
  }

  console.log(
    JSON.stringify(
      {
        users: userReports,
        engineHealth: ai.getHealthSnapshot(),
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
