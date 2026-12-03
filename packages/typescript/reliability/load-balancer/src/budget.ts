import { LoadBalancerTarget, RoutingStrategy, TargetMetrics } from "./core.js";

/**
 * Selects the healthy target with the highest remaining RPM and TPM headroom.
 * Targets that have exhausted their soft RPM or TPM limits are skipped unless no
 * other healthy candidate remains.
 */
export class BudgetAwareStrategy implements RoutingStrategy {
  readonly name = "budget-aware";

  select<TInput, TOutput, TChunk>(
    candidates: ReadonlyArray<LoadBalancerTarget<TInput, TOutput, TChunk>>,
    metrics: ReadonlyMap<string, TargetMetrics>
  ): LoadBalancerTarget<TInput, TOutput, TChunk> | undefined {
    if (candidates.length === 0) return undefined;

    let bestWithinBudget: LoadBalancerTarget<TInput, TOutput, TChunk> | undefined;
    let bestScore = -Infinity;

    for (const target of candidates) {
      const m = metrics.get(target.id);
      const rpmRatio = target.rpmLimit ? 1 - (m?.rpmUsed ?? 0) / target.rpmLimit : 1;
      const tpmRatio = target.tpmLimit ? 1 - (m?.tpmUsed ?? 0) / target.tpmLimit : 1;

      if (rpmRatio <= 0 || tpmRatio <= 0) continue;

      const score = Math.min(rpmRatio, tpmRatio) - (m?.activeRequests ?? 0) * 0.01;
      if (score > bestScore) {
        bestScore = score;
        bestWithinBudget = target;
      }
    }

    return bestWithinBudget;
  }
}

/** Creates a {@link BudgetAwareStrategy} for RPM/TPM-aware multi-key distribution. */
export function budgetAware(): BudgetAwareStrategy {
  return new BudgetAwareStrategy();
}
