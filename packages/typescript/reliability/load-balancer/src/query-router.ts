import { LoadBalancerContext, LoadBalancerTarget, QueryRouter, TargetMetrics } from "./core.js";

/**
 * Configuration options for {@link QueryComplexityRouter}.
 */
export interface QueryRouterConfig<TInput = unknown> {
  /** Maps tier names (e.g. "small", "large") to target IDs or relies on `target.tier`. */
  tiers?: Record<string, ReadonlyArray<string>>;
  /** Custom classifier returning the desired tier name for an input. */
  classify?: (input: TInput, context?: LoadBalancerContext) => string;
  /** Default tier when classification is inconclusive (default: "small"). */
  defaultTier?: string;
  /** Character threshold above which heuristic classification promotes to "large" (default: 1500). */
  largePromptThreshold?: number;
  /** Automatically shed load to smaller/fallback tiers when the primary tier has no available targets (default: true). */
  overflowOrder?: ReadonlyArray<string>;
}

/**
 * Routes queries by complexity or intent across model tiers (e.g. simple queries to
 * smaller/cheaper models, complex reasoning to flagship models), with optional load shedding.
 */
export class QueryComplexityRouter<TInput = unknown> implements QueryRouter {
  readonly name = "query-complexity";
  private readonly tiers: Record<string, ReadonlyArray<string>>;
  private readonly classifyFn?: (input: TInput, context?: LoadBalancerContext) => string;
  private readonly defaultTier: string;
  private readonly largePromptThreshold: number;
  private readonly overflowOrder: ReadonlyArray<string>;

  constructor(config: QueryRouterConfig<TInput> = {}) {
    this.tiers = config.tiers ?? {};
    this.classifyFn = config.classify;
    this.defaultTier = config.defaultTier ?? "small";
    this.largePromptThreshold = config.largePromptThreshold ?? 1500;
    this.overflowOrder = config.overflowOrder ?? ["medium", "small"];
  }

  route<TI, TO, TC>(
    input: TI,
    targets: ReadonlyArray<LoadBalancerTarget<TI, TO, TC>>,
    _metrics: ReadonlyMap<string, TargetMetrics>,
    context?: LoadBalancerContext,
    isAvailable?: (target: LoadBalancerTarget<TI, TO, TC>) => boolean
  ): ReadonlyArray<LoadBalancerTarget<TI, TO, TC>> {
    const desiredTier =
      context?.tier ??
      (this.classifyFn
        ? this.classifyFn(input as unknown as TInput, context)
        : this.heuristicClassify(input));

    const tierMatches = this.targetsForTier(desiredTier, targets);
    const hasAvailable = tierMatches.some((t) => (isAvailable ? isAvailable(t) : true));

    if (hasAvailable) {
      return tierMatches;
    }

    for (const fallbackTier of this.overflowOrder) {
      if (fallbackTier === desiredTier) continue;
      const fallbackTargets = this.targetsForTier(fallbackTier, targets);
      if (fallbackTargets.some((t) => (isAvailable ? isAvailable(t) : true))) {
        return fallbackTargets;
      }
    }

    return tierMatches.length > 0 ? tierMatches : targets;
  }

  private targetsForTier<TI, TO, TC>(
    tier: string,
    targets: ReadonlyArray<LoadBalancerTarget<TI, TO, TC>>
  ): ReadonlyArray<LoadBalancerTarget<TI, TO, TC>> {
    const configuredIds = this.tiers[tier];
    if (configuredIds && configuredIds.length > 0) {
      const idSet = new Set(configuredIds);
      return targets.filter((t) => idSet.has(t.id));
    }
    return targets.filter((t) => t.tier === tier);
  }

  private heuristicClassify(input: unknown): string {
    if (typeof input === "string") {
      return input.length >= this.largePromptThreshold ? "large" : this.defaultTier;
    }
    if (typeof input === "object" && input !== null) {
      const record = input as Record<string, unknown>;
      if (Array.isArray(record.tools) && record.tools.length > 0) return "large";
      if (Array.isArray(record.messages) && record.messages.length > 6) return "large";
      const serialized = JSON.stringify(record);
      if (serialized.length >= this.largePromptThreshold) return "large";
    }
    return this.defaultTier;
  }
}

/** Creates a {@link QueryComplexityRouter} for tier-based and load-shedding model routing. */
export function createQueryRouter<TInput = unknown>(
  config: QueryRouterConfig<TInput> = {}
): QueryComplexityRouter<TInput> {
  return new QueryComplexityRouter(config);
}
