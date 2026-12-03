import { LoadBalancerContext, LoadBalancerTarget, RoutingStrategy, TargetMetrics } from "./core.js";

/**
 * Configuration options for {@link StickySessionStrategy}.
 */
export interface StickySessionConfig {
  /** Custom function to derive the affinity key from request context. */
  keyExtractor?: (context?: LoadBalancerContext) => string | undefined;
}

/**
 * Consistent-hashing strategy that pins a conversation or agent session to the same
 * healthy target to maximize prompt-cache hit rates and preserve session locality.
 */
export class StickySessionStrategy implements RoutingStrategy {
  readonly name = "sticky-session";
  private readonly keyExtractor: (context?: LoadBalancerContext) => string | undefined;
  private fallbackCursor = 0;

  constructor(config: StickySessionConfig = {}) {
    this.keyExtractor =
      config.keyExtractor ?? ((ctx) => ctx?.sessionId ?? ctx?.agentId ?? ctx?.userId);
  }

  select<TInput, TOutput, TChunk>(
    candidates: ReadonlyArray<LoadBalancerTarget<TInput, TOutput, TChunk>>,
    _metrics: ReadonlyMap<string, TargetMetrics>,
    context?: LoadBalancerContext
  ): LoadBalancerTarget<TInput, TOutput, TChunk> | undefined {
    if (candidates.length === 0) return undefined;

    const key = this.keyExtractor(context);
    if (!key) {
      const index = this.fallbackCursor % candidates.length;
      this.fallbackCursor = (this.fallbackCursor + 1) >>> 0;
      return candidates[index];
    }

    // Rendezvous (Highest Random Weight) hashing keeps remapping minimal when a target drops out.
    let best = candidates[0];
    let bestHash = -1;

    for (const target of candidates) {
      const score = fnv1a(`${key}:${target.id}`);
      if (score > bestHash) {
        bestHash = score;
        best = target;
      }
    }
    return best;
  }
}

/** Creates a {@link StickySessionStrategy} for session and prompt-cache affinity. */
export function stickySession(config: StickySessionConfig = {}): StickySessionStrategy {
  return new StickySessionStrategy(config);
}

function fnv1a(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}
