/**
 * IstmX Interfaces — AI-Native Rate Limiter
 * Built on top of `utils/rate-limiter.ts`.
 *
 * Gives engineers & applications full control over per-user, per-plan, and
 * per-role token & request quotas, including connecting any external billing/auth API.
 */

import {
  MemoryRateLimitStore,
  RateLimitExceededError,
  RateLimitKey,
  RateLimiter,
  RateLimiterConfigError,
  SlidingWindowAlgorithm,
  TokenBucketAlgorithm,
  type RateLimitStore,
  type RateLimitVerdict,
  type TimeUnit,
} from "./rate-limiter";

/** Quota policy for an AI plan, role, or custom user override. */
export interface AIQuotaPolicy {
  plan?: string;
  requests?: {
    limit: number;
    window: number | `${number}${"s" | "m" | "h" | "d"}` | TimeUnit;
  };
  tokens?: {
    limit: number;
    window: number | `${number}${"s" | "m" | "h" | "d"}` | TimeUnit;
    burstCapacity?: number;
  };
  cooldownMs?: number;
}

/** Result returned by an external API / DB plan resolver. */
export interface ResolvedUserPlan<TPlan extends string = string> {
  plan: TPlan;
  /** Optional per-user custom token/request overrides from your DB or API. */
  customPolicy?: AIQuotaPolicy;
}

export type UserPlanResolver<TPlan extends string = string> = (
  userId: string
) => Promise<ResolvedUserPlan<TPlan>> | ResolvedUserPlan<TPlan>;

export interface AIRateLimiterOptions<TPlan extends string = string> {
  /** Static plan/role policies (e.g. free, pro, startup, enterprise). */
  plans?: Partial<Record<TPlan, AIQuotaPolicy>>;
  /**
   * Optional async resolver connecting any external API or DB (Stripe, Clerk, Postgres, etc.)
   * to look up a user's plan and optional custom token overrides.
   */
  resolveUserPlan?: UserPlanResolver<TPlan>;
  /** TTL (ms) for caching `resolveUserPlan` results in memory. Default: 60_000. */
  planCacheTtlMs?: number;
  store?: RateLimitStore;
  now?: () => number;
}

export interface AIConsumeInput<TPlan extends string = string> {
  userId: string;
  /** Optional explicit plan/role; if omitted, `resolveUserPlan(userId)` is called. */
  plan?: TPlan;
  /** Optional modality/resource scope (e.g. "text", "image", "voice"). Default: "default". */
  resource?: string;
  tokens?: number;
  requests?: number;
  /** Optional per-call override (e.g., admin grant or dynamic cap). */
  policyOverride?: AIQuotaPolicy;
}

export interface AIRateLimitVerdict {
  allowed: boolean;
  plan: string;
  resource: string;
  requests?: RateLimitVerdict;
  tokens?: RateLimitVerdict;
  deniedBy?: "requests" | "tokens";
}

interface CachedPlanEntry<TPlan extends string> {
  resolved: ResolvedUserPlan<TPlan>;
  expiresAtMs: number;
}

/**
 * AI-specific rate limiter supporting static plans, external billing/auth API
 * resolution, per-user custom token overrides, and token reconciliation.
 */
export class AIRateLimiter<TPlan extends string = string> {
  private readonly plans: Map<string, AIQuotaPolicy>;
  private readonly resolveUserPlan?: UserPlanResolver<TPlan>;
  private readonly planCacheTtlMs: number;
  private readonly store: RateLimitStore;
  private readonly now: () => number;
  private readonly userOverrides = new Map<string, AIQuotaPolicy>();
  private readonly planCache = new Map<string, CachedPlanEntry<TPlan>>();
  private readonly limiterCache = new Map<
    string,
    { req?: RateLimiter; tok?: RateLimiter }
  >();

  constructor(options: AIRateLimiterOptions<TPlan>) {
    this.now = options.now ?? Date.now;
    this.store = options.store ?? new MemoryRateLimitStore(this.now);
    this.resolveUserPlan = options.resolveUserPlan;
    this.planCacheTtlMs = options.planCacheTtlMs ?? 60_000;
    this.plans = new Map(
      Object.entries(options.plans ?? {}) as Array<[string, AIQuotaPolicy]>
    );

    if (this.plans.size === 0 && !this.resolveUserPlan) {
      throw new RateLimiterConfigError(
        "AIRateLimiter requires either `plans` or `resolveUserPlan`."
      );
    }
  }

  /** Sets a custom token/request quota override for a specific user. */
  setUserOverride(userId: string, policy: AIQuotaPolicy): this {
    this.userOverrides.set(userId, policy);
    return this;
  }

  /** Removes a per-user quota override. */
  clearUserOverride(userId: string): boolean {
    return this.userOverrides.delete(userId);
  }

  /** Invalidates cached external API plan resolution for a user. */
  invalidatePlanCache(userId?: string): void {
    if (userId) {
      this.planCache.delete(userId);
      return;
    }
    this.planCache.clear();
  }

  private async resolveEffectivePolicy(
    userId: string,
    explicitPlan?: TPlan,
    callOverride?: AIQuotaPolicy
  ): Promise<{ planName: string; policy: AIQuotaPolicy }> {
    const userOverride = this.userOverrides.get(userId);
    let planName: string | undefined = explicitPlan ?? callOverride?.plan ?? userOverride?.plan;
    let resolvedCustom: AIQuotaPolicy | undefined;

    if (!planName && this.resolveUserPlan) {
      const cached = this.planCache.get(userId);
      let resolved: ResolvedUserPlan<TPlan>;
      if (cached && this.now() < cached.expiresAtMs) {
        resolved = cached.resolved;
      } else {
        resolved = await this.resolveUserPlan(userId);
        if (this.planCacheTtlMs > 0) {
          this.planCache.set(userId, {
            resolved,
            expiresAtMs: this.now() + this.planCacheTtlMs,
          });
        }
      }
      planName = resolved.plan;
      resolvedCustom = resolved.customPolicy;
    }

    const basePolicy = planName ? this.plans.get(planName) : undefined;
    const merged: AIQuotaPolicy = {
      ...basePolicy,
      ...resolvedCustom,
      ...userOverride,
      ...callOverride,
    };

    if (!merged.requests && !merged.tokens) {
      throw new RateLimiterConfigError(
        `No AI quota policy found for user "${userId}" (plan: "${planName ?? "none"}").`
      );
    }

    return { planName: planName ?? "custom", policy: merged };
  }

  private getLimitersForPolicy(
    cacheKey: string,
    policy: AIQuotaPolicy
  ): { req?: RateLimiter; tok?: RateLimiter } {
    let pair = this.limiterCache.get(cacheKey);
    if (pair) return pair;

    pair = {
      req: policy.requests
        ? new RateLimiter({
            store: this.store,
            now: this.now,
            cooldownMs: policy.cooldownMs,
            algorithm: new SlidingWindowAlgorithm({
              limit: policy.requests.limit,
              window: policy.requests.window,
            }),
          })
        : undefined,
      tok: policy.tokens
        ? new RateLimiter({
            store: this.store,
            now: this.now,
            cooldownMs: policy.cooldownMs,
            algorithm: new TokenBucketAlgorithm({
              capacity: policy.tokens.burstCapacity ?? policy.tokens.limit,
              refillPerWindow: policy.tokens.limit,
              window: policy.tokens.window,
            }),
          })
        : undefined,
    };
    this.limiterCache.set(cacheKey, pair);
    return pair;
  }

  async consume(input: AIConsumeInput<TPlan>): Promise<AIRateLimitVerdict> {
    const { planName, policy } = await this.resolveEffectivePolicy(
      input.userId,
      input.plan,
      input.policyOverride
    );
    const sig = JSON.stringify({
      r: policy.requests,
      t: policy.tokens,
      c: policy.cooldownMs,
    });
    const limiters = this.getLimitersForPolicy(`${planName}:${sig}`, policy);

    const reqCost = input.requests ?? 1;
    const tokCost = input.tokens ?? 0;

    const resource = input.resource ?? "default";
    const hasOverride = Boolean(
      this.userOverrides.has(input.userId) || input.policyOverride
    );
    const scopePrefix = hasOverride
      ? `${planName}:${resource}:override`
      : `${planName}:${resource}`;

    let reqVerdict: RateLimitVerdict | undefined;
    if (limiters.req && reqCost > 0) {
      reqVerdict = await limiters.req.consume(
        RateLimitKey.forUser(input.userId, `${scopePrefix}:req`),
        reqCost
      );
      if (!reqVerdict.allowed) {
        return {
          allowed: false,
          plan: planName,
          resource,
          requests: reqVerdict,
          deniedBy: "requests",
        };
      }
    }

    let tokVerdict: RateLimitVerdict | undefined;
    if (limiters.tok && tokCost > 0) {
      tokVerdict = await limiters.tok.consume(
        RateLimitKey.forUser(input.userId, `${scopePrefix}:tok`),
        tokCost
      );
      if (!tokVerdict.allowed) {
        return {
          allowed: false,
          plan: planName,
          resource,
          requests: reqVerdict,
          tokens: tokVerdict,
          deniedBy: "tokens",
        };
      }
    }

    return {
      allowed: true,
      plan: planName,
      resource,
      requests: reqVerdict,
      tokens: tokVerdict,
    };
  }

  async enforce(input: AIConsumeInput<TPlan>): Promise<AIRateLimitVerdict> {
    const verdict = await this.consume(input);
    if (!verdict.allowed) {
      const failed =
        verdict.deniedBy === "tokens" ? verdict.tokens! : verdict.requests!;
      throw new RateLimitExceededError(failed);
    }
    return verdict;
  }

  async reconcile(input: {
    userId: string;
    plan?: TPlan;
    resource?: string;
    reservedTokens: number;
    actualTokens: number;
    policyOverride?: AIQuotaPolicy;
  }): Promise<void> {
    const { planName, policy } = await this.resolveEffectivePolicy(
      input.userId,
      input.plan,
      input.policyOverride
    );
    const sig = JSON.stringify({
      r: policy.requests,
      t: policy.tokens,
      c: policy.cooldownMs,
    });
    const limiters = this.getLimitersForPolicy(`${planName}:${sig}`, policy);
    if (!limiters.tok) return;

    const resource = input.resource ?? "default";
    const hasOverride = Boolean(
      this.userOverrides.has(input.userId) || input.policyOverride
    );
    const scopePrefix = hasOverride
      ? `${planName}:${resource}:override`
      : `${planName}:${resource}`;

    await limiters.tok.reconcile(
      RateLimitKey.forUser(input.userId, `${scopePrefix}:tok`),
      input.reservedTokens,
      input.actualTokens
    );
  }

  /**
   * 1-line wrapper: enforces quota before `fn()`, runs `fn()`, and automatically
   * reconciles actual tokens if `fn()` returns `{ data: { usage: { totalTokens } } }`
   * or `{ usage: { totalTokens } }` or `{ actualTokens }`.
   */
  async guard<T>(
    input: AIConsumeInput<TPlan>,
    fn: () => Promise<T>
  ): Promise<T> {
    await this.enforce(input);
    const result = await fn();

    if (input.tokens && input.tokens > 0 && result && typeof result === "object") {
      const rec = result as Record<string, unknown>;
      const dataUsage = (rec.data as Record<string, unknown> | undefined)?.usage as
        | { totalTokens?: number }
        | undefined;
      const directUsage = rec.usage as { totalTokens?: number } | undefined;
      const actual =
        dataUsage?.totalTokens ??
        directUsage?.totalTokens ??
        (typeof rec.actualTokens === "number" ? rec.actualTokens : undefined);

      if (typeof actual === "number" && Number.isFinite(actual)) {
        await this.reconcile({
          userId: input.userId,
          plan: input.plan,
          resource: input.resource,
          reservedTokens: input.tokens,
          actualTokens: actual,
          policyOverride: input.policyOverride,
        });
      }
    }

    return result;
  }
}

export function createAIRateLimiter<TPlan extends string = string>(
  options: AIRateLimiterOptions<TPlan>
): AIRateLimiter<TPlan> {
  return new AIRateLimiter(options);
}
