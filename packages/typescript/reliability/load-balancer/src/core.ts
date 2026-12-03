/**
 * Target execution function for a non-streaming or streaming AI endpoint.
 */
export type TargetExecutor<TInput, TOutput> = (
  input: TInput,
  context?: LoadBalancerContext
) => Promise<TOutput>;

/**
 * Streaming execution function returning an async iterable of chunks.
 */
export type TargetStreamExecutor<TInput, TChunk> = (
  input: TInput,
  context?: LoadBalancerContext
) => AsyncIterable<TChunk> | Promise<AsyncIterable<TChunk>>;

/**
 * Represents a single AI target (API key, regional deployment, model tier, or worker).
 */
export interface LoadBalancerTarget<TInput = unknown, TOutput = unknown, TChunk = unknown> {
  /** Unique target identifier (e.g. "openai-key-1", "bedrock-us-east-1", "gpt-4o-mini"). */
  id: string;
  /** Optional model tier label used by QueryRouter (e.g. "small", "medium", "large"). */
  tier?: string;
  /** Relative routing weight for weighted distribution (default: 1). */
  weight?: number;
  /** Maximum simultaneous in-flight requests or active streams allowed on this target. */
  maxConcurrency?: number;
  /** Soft requests-per-minute budget for budget-aware routing. */
  rpmLimit?: number;
  /** Soft tokens-per-minute budget for budget-aware routing. */
  tpmLimit?: number;
  /** Arbitrary metadata (provider, region, costPer1kTokens, etc.). */
  metadata?: Record<string, unknown>;
  /** Executes a single request against this target. */
  run: TargetExecutor<TInput, TOutput>;
  /** Optional streaming executor for this target. */
  stream?: TargetStreamExecutor<TInput, TChunk>;
}

/**
 * Live health and utilization metrics tracked per target.
 */
export interface TargetMetrics {
  id: string;
  activeRequests: number;
  totalRequests: number;
  totalFailures: number;
  consecutiveFailures: number;
  ewmaLatencyMs: number;
  cooldownUntil: number;
  circuitOpenUntil: number;
  rpmUsed: number;
  tpmUsed: number;
  windowResetAt: number;
}

/**
 * Per-request context passed to strategies, routers, and target executors.
 */
export interface LoadBalancerContext {
  /** Conversation or agent session key for sticky/prompt-cache routing. */
  sessionId?: string;
  /** Agent identifier when fanning out across multiple agents. */
  agentId?: string;
  /** User or tenant identifier. */
  userId?: string;
  /** Explicit model tier override (bypasses query classification). */
  tier?: string;
  /** Estimated token footprint for budget-aware routing. */
  estimatedTokens?: number;
  /** Arbitrary request metadata. */
  metadata?: Record<string, unknown>;
}

/**
 * Strategy interface for selecting the next target from healthy candidates.
 */
export interface RoutingStrategy {
  readonly name: string;
  /** Selects one target from the pre-filtered healthy candidates. */
  select<TInput, TOutput, TChunk>(
    candidates: ReadonlyArray<LoadBalancerTarget<TInput, TOutput, TChunk>>,
    metrics: ReadonlyMap<string, TargetMetrics>,
    context?: LoadBalancerContext
  ): LoadBalancerTarget<TInput, TOutput, TChunk> | undefined;
}

/**
 * Router interface for filtering or prioritizing targets based on request content.
 */
export interface QueryRouter {
  readonly name: string;
  /** Filters or orders targets for a given input and context. */
  route<TInput, TOutput, TChunk>(
    input: TInput,
    targets: ReadonlyArray<LoadBalancerTarget<TInput, TOutput, TChunk>>,
    metrics: ReadonlyMap<string, TargetMetrics>,
    context?: LoadBalancerContext,
    isAvailable?: (target: LoadBalancerTarget<TInput, TOutput, TChunk>) => boolean
  ): ReadonlyArray<LoadBalancerTarget<TInput, TOutput, TChunk>>;
}

/**
 * Configuration options for {@link LoadBalancer}.
 */
export interface LoadBalancerConfig<TInput = unknown, TOutput = unknown, TChunk = unknown> {
  /** Pool of AI targets to balance across. */
  targets: ReadonlyArray<LoadBalancerTarget<TInput, TOutput, TChunk>>;
  /** Target selection strategy (default: least-loaded). */
  strategy?: RoutingStrategy;
  /** Optional query router for tier/model selection and load shedding. */
  router?: QueryRouter;
  /** Retry on another healthy target if the chosen target fails with a transient error (default: true). */
  fallbackOnFailure?: boolean;
  /** Maximum attempts across distinct targets per request (default: targets.length). */
  maxAttempts?: number;
  /** Default cooldown duration in ms after a 429 rate-limit error without Retry-After (default: 5000). */
  defaultCooldownMs?: number;
  /** Consecutive failures required to open a target's circuit breaker (default: 3). */
  circuitBreakerThreshold?: number;
  /** Duration in ms a circuit stays open before half-open recovery (default: 15000). */
  circuitResetMs?: number;
  /** Optional hook to extract token usage from a successful result for budget tracking. */
  extractTokens?: (result: TOutput) => number | undefined;
  /** Optional lifecycle hook invoked when a target is selected. */
  onSelect?: (targetId: string, context?: LoadBalancerContext) => void;
  /** Optional lifecycle hook invoked when a target fails and is penalized. */
  onTargetFailure?: (targetId: string, error: unknown) => void;
}

/**
 * Envelope returned by {@link LoadBalancer.execute}.
 */
export interface LoadBalancerResult<TOutput> {
  output: TOutput;
  targetId: string;
  attempts: number;
  latencyMs: number;
}

/**
 * Snapshot of load balancer state across all targets.
 */
export interface LoadBalancerSnapshot {
  strategy: string;
  router?: string;
  targets: TargetMetrics[];
}

/**
 * Error thrown when no healthy or available target can serve the request.
 */
export class LoadBalancerExhaustedError extends Error {
  readonly status: number;
  readonly retryAfterMs: number;
  readonly attempts: number;
  readonly errors: ReadonlyArray<{ targetId: string; error: unknown }>;

  constructor(
    message: string,
    options: {
      status?: number;
      retryAfterMs?: number;
      attempts?: number;
      errors?: ReadonlyArray<{ targetId: string; error: unknown }>;
    } = {}
  ) {
    super(message);
    this.name = "LoadBalancerExhaustedError";
    this.status = options.status ?? 503;
    this.retryAfterMs = options.retryAfterMs ?? 0;
    this.attempts = options.attempts ?? 0;
    this.errors = options.errors ?? [];
  }
}

const MINUTE_MS = 60_000;
const EWMA_ALPHA = 0.3;

/**
 * Distributes requests sequentially across available targets.
 */
export class RoundRobinStrategy implements RoutingStrategy {
  readonly name = "round-robin";
  private cursor = 0;

  select<TInput, TOutput, TChunk>(
    candidates: ReadonlyArray<LoadBalancerTarget<TInput, TOutput, TChunk>>
  ): LoadBalancerTarget<TInput, TOutput, TChunk> | undefined {
    if (candidates.length === 0) return undefined;
    const index = this.cursor % candidates.length;
    this.cursor = (this.cursor + 1) >>> 0;
    return candidates[index];
  }
}

/**
 * Distributes requests proportionally using each target's configured weight.
 */
export class WeightedStrategy implements RoutingStrategy {
  readonly name = "weighted";
  private currentWeights = new Map<string, number>();

  /**
   * Uses smooth weighted round-robin so heavy targets are interleaved evenly
   * rather than receiving bursts.
   */
  select<TInput, TOutput, TChunk>(
    candidates: ReadonlyArray<LoadBalancerTarget<TInput, TOutput, TChunk>>
  ): LoadBalancerTarget<TInput, TOutput, TChunk> | undefined {
    if (candidates.length === 0) return undefined;

    let totalWeight = 0;
    let best: LoadBalancerTarget<TInput, TOutput, TChunk> | undefined;
    let bestWeight = -Infinity;

    for (const target of candidates) {
      const weight = Math.max(1, target.weight ?? 1);
      totalWeight += weight;
      const next = (this.currentWeights.get(target.id) ?? 0) + weight;
      this.currentWeights.set(target.id, next);
      if (next > bestWeight) {
        bestWeight = next;
        best = target;
      }
    }

    if (best) {
      this.currentWeights.set(best.id, bestWeight - totalWeight);
    }
    return best;
  }
}

/**
 * Selects the healthy target with the fewest active in-flight requests or streams.
 */
export class LeastLoadedStrategy implements RoutingStrategy {
  readonly name = "least-loaded";

  select<TInput, TOutput, TChunk>(
    candidates: ReadonlyArray<LoadBalancerTarget<TInput, TOutput, TChunk>>,
    metrics: ReadonlyMap<string, TargetMetrics>
  ): LoadBalancerTarget<TInput, TOutput, TChunk> | undefined {
    if (candidates.length === 0) return undefined;

    let best = candidates[0];
    let bestScore = Infinity;

    for (const target of candidates) {
      const m = metrics.get(target.id);
      const active = m?.activeRequests ?? 0;
      const weight = Math.max(1, target.weight ?? 1);
      const score = active / weight;
      if (score < bestScore) {
        bestScore = score;
        best = target;
      }
    }
    return best;
  }
}

/**
 * Selects the healthy target with the lowest exponentially weighted moving average latency.
 */
export class LowestLatencyStrategy implements RoutingStrategy {
  readonly name = "lowest-latency";

  select<TInput, TOutput, TChunk>(
    candidates: ReadonlyArray<LoadBalancerTarget<TInput, TOutput, TChunk>>,
    metrics: ReadonlyMap<string, TargetMetrics>
  ): LoadBalancerTarget<TInput, TOutput, TChunk> | undefined {
    if (candidates.length === 0) return undefined;

    let best = candidates[0];
    let bestScore = Infinity;

    for (const target of candidates) {
      const m = metrics.get(target.id);
      const latency = m && m.totalRequests > 0 ? m.ewmaLatencyMs : 0;
      const activePenalty = (m?.activeRequests ?? 0) * 25;
      const score = latency + activePenalty;
      if (score < bestScore) {
        bestScore = score;
        best = target;
      }
    }
    return best;
  }
}

/** Creates a round-robin routing strategy. */
export function roundRobin(): RoutingStrategy {
  return new RoundRobinStrategy();
}

/** Creates a smooth weighted routing strategy. */
export function weighted(): RoutingStrategy {
  return new WeightedStrategy();
}

/** Creates a least-loaded routing strategy. */
export function leastLoaded(): RoutingStrategy {
  return new LeastLoadedStrategy();
}

/** Creates a lowest-latency routing strategy. */
export function lowestLatency(): RoutingStrategy {
  return new LowestLatencyStrategy();
}

/**
 * Core AI Load Balancer managing target health, cooldowns, circuit breaking,
 * active concurrency leases, and strategy-driven selection.
 */
export class LoadBalancer<TInput = unknown, TOutput = unknown, TChunk = unknown> {
  private readonly targets: ReadonlyArray<LoadBalancerTarget<TInput, TOutput, TChunk>>;
  private readonly strategy: RoutingStrategy;
  private readonly router?: LoadBalancerConfig<TInput, TOutput, TChunk>["router"];
  private readonly fallbackOnFailure: boolean;
  private readonly maxAttempts: number;
  private readonly defaultCooldownMs: number;
  private readonly circuitBreakerThreshold: number;
  private readonly circuitResetMs: number;
  private readonly extractTokens?: (result: TOutput) => number | undefined;
  private readonly onSelect?: (targetId: string, context?: LoadBalancerContext) => void;
  private readonly onTargetFailure?: (targetId: string, error: unknown) => void;
  private readonly metrics = new Map<string, TargetMetrics>();

  constructor(config: LoadBalancerConfig<TInput, TOutput, TChunk>) {
    if (!config.targets || config.targets.length === 0) {
      throw new Error("LoadBalancer requires at least one target.");
    }

    const seen = new Set<string>();
    for (const target of config.targets) {
      if (!target.id) throw new Error("Every LoadBalancerTarget must have a non-empty id.");
      if (seen.has(target.id)) throw new Error(`Duplicate LoadBalancerTarget id: ${target.id}`);
      seen.add(target.id);
    }

    this.targets = [...config.targets];
    this.strategy = config.strategy ?? new LeastLoadedStrategy();
    this.router = config.router;
    this.fallbackOnFailure = config.fallbackOnFailure ?? true;
    this.maxAttempts = Math.max(1, config.maxAttempts ?? this.targets.length);
    this.defaultCooldownMs = config.defaultCooldownMs ?? 5_000;
    this.circuitBreakerThreshold = config.circuitBreakerThreshold ?? 3;
    this.circuitResetMs = config.circuitResetMs ?? 15_000;
    this.extractTokens = config.extractTokens;
    this.onSelect = config.onSelect;
    this.onTargetFailure = config.onTargetFailure;

    this.resetMetrics();
  }

  /**
   * Routes and executes a single non-streaming request across healthy targets.
   */
  async execute(input: TInput, context?: LoadBalancerContext): Promise<LoadBalancerResult<TOutput>> {
    const excluded = new Set<string>();
    const errors: Array<{ targetId: string; error: unknown }> = [];
    const routed = this.getRoutedPool(input, context);

    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      const target = this.pickCandidate(routed, excluded, context);
      if (!target) break;

      excluded.add(target.id);
      const m = this.acquire(target, context);
      const started = performance.now();
      this.onSelect?.(target.id, context);

      try {
        const output = await target.run(input, context);
        const latencyMs = Math.max(0, performance.now() - started);
        const usedTokens = this.extractTokens?.(output) ?? context?.estimatedTokens ?? 0;
        this.recordSuccess(m, latencyMs, usedTokens);
        return { output, targetId: target.id, attempts: attempt, latencyMs };
      } catch (error) {
        this.recordFailure(m, error);
        errors.push({ targetId: target.id, error });

        if (!this.fallbackOnFailure || isClientBadRequest(error)) {
          throw error;
        }
      } finally {
        m.activeRequests = Math.max(0, m.activeRequests - 1);
      }
    }

    throw this.buildExhaustedError(errors);
  }

  /**
   * Routes and executes a streaming request, holding the target's concurrency lease
   * until the stream completes, errors, or is cancelled by the consumer.
   */
  async *executeStream(
    input: TInput,
    context?: LoadBalancerContext
  ): AsyncGenerator<TChunk, void, unknown> {
    const excluded = new Set<string>();
    const errors: Array<{ targetId: string; error: unknown }> = [];
    const routed = this.getRoutedPool(input, context).filter((t) => typeof t.stream === "function");

    if (routed.length === 0) {
      throw new LoadBalancerExhaustedError("No targets support streaming.", { status: 503 });
    }

    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      const target = this.pickCandidate(routed, excluded, context);
      if (!target || !target.stream) break;

      excluded.add(target.id);
      const m = this.acquire(target, context);
      const started = performance.now();
      this.onSelect?.(target.id, context);
      let emittedAny = false;

      try {
        const iterable = await target.stream(input, context);
        for await (const chunk of iterable) {
          emittedAny = true;
          yield chunk;
        }
        const latencyMs = Math.max(0, performance.now() - started);
        this.recordSuccess(m, latencyMs, context?.estimatedTokens ?? 0);
        return;
      } catch (error) {
        this.recordFailure(m, error);
        errors.push({ targetId: target.id, error });

        // Do not silently retry mid-stream after chunks have already been delivered to the caller.
        if (emittedAny || !this.fallbackOnFailure || isClientBadRequest(error)) {
          throw error;
        }
      } finally {
        m.activeRequests = Math.max(0, m.activeRequests - 1);
      }
    }

    throw this.buildExhaustedError(errors);
  }

  /** Returns whether a target is currently healthy and below its concurrency cap. */
  isTargetAvailable(target: LoadBalancerTarget<TInput, TOutput, TChunk>, now = Date.now()): boolean {
    const m = this.metrics.get(target.id);
    if (!m) return false;
    if (m.cooldownUntil > now) return false;
    if (m.circuitOpenUntil > now) return false;
    if (target.maxConcurrency !== undefined && m.activeRequests >= target.maxConcurrency) {
      return false;
    }
    return true;
  }

  /** Returns a read-only snapshot of current strategy, router, and per-target metrics. */
  getMetrics(): LoadBalancerSnapshot {
    return {
      strategy: this.strategy.name,
      router: this.router?.name,
      targets: Array.from(this.metrics.values(), (m) => ({ ...m })),
    };
  }

  /** Resets all tracked metrics, cooldowns, and circuit breakers. */
  resetMetrics(): void {
    const now = Date.now();
    this.metrics.clear();
    for (const target of this.targets) {
      this.metrics.set(target.id, {
        id: target.id,
        activeRequests: 0,
        totalRequests: 0,
        totalFailures: 0,
        consecutiveFailures: 0,
        ewmaLatencyMs: 0,
        cooldownUntil: 0,
        circuitOpenUntil: 0,
        rpmUsed: 0,
        tpmUsed: 0,
        windowResetAt: now + MINUTE_MS,
      });
    }
  }

  private getRoutedPool(
    input: TInput,
    context?: LoadBalancerContext
  ): ReadonlyArray<LoadBalancerTarget<TInput, TOutput, TChunk>> {
    if (!this.router) return this.targets;
    return this.router.route(input, this.targets, this.metrics, context, (t) =>
      this.isTargetAvailable(t)
    );
  }

  private pickCandidate(
    pool: ReadonlyArray<LoadBalancerTarget<TInput, TOutput, TChunk>>,
    excluded: ReadonlySet<string>,
    context?: LoadBalancerContext
  ): LoadBalancerTarget<TInput, TOutput, TChunk> | undefined {
    const now = Date.now();
    for (const m of this.metrics.values()) {
      if (now >= m.windowResetAt) {
        m.rpmUsed = 0;
        m.tpmUsed = 0;
        m.windowResetAt = now + MINUTE_MS;
      }
    }

    const candidates = pool.filter((t) => !excluded.has(t.id) && this.isTargetAvailable(t, now));
    return this.strategy.select(candidates, this.metrics, context);
  }

  private acquire(
    target: LoadBalancerTarget<TInput, TOutput, TChunk>,
    context?: LoadBalancerContext
  ): TargetMetrics {
    const m = this.metrics.get(target.id)!;
    m.activeRequests += 1;
    m.totalRequests += 1;
    m.rpmUsed += 1;
    if (context?.estimatedTokens) {
      m.tpmUsed += context.estimatedTokens;
    }
    return m;
  }

  private recordSuccess(m: TargetMetrics, latencyMs: number, tokens: number): void {
    m.consecutiveFailures = 0;
    m.circuitOpenUntil = 0;
    m.cooldownUntil = 0;
    m.ewmaLatencyMs =
      m.ewmaLatencyMs === 0 ? latencyMs : EWMA_ALPHA * latencyMs + (1 - EWMA_ALPHA) * m.ewmaLatencyMs;
    if (tokens > 0) {
      m.tpmUsed += tokens;
    }
  }

  private recordFailure(m: TargetMetrics, error: unknown): void {
    m.totalFailures += 1;
    m.consecutiveFailures += 1;
    this.onTargetFailure?.(m.id, error);

    const status = getErrorStatus(error);
    if (status === 429) {
      const retryAfterMs = getRetryAfterMs(error) ?? this.defaultCooldownMs;
      m.cooldownUntil = Date.now() + retryAfterMs;
      return;
    }

    if (!isClientBadRequest(error) && m.consecutiveFailures >= this.circuitBreakerThreshold) {
      m.circuitOpenUntil = Date.now() + this.circuitResetMs;
    }
  }

  private buildExhaustedError(
    errors: ReadonlyArray<{ targetId: string; error: unknown }>
  ): LoadBalancerExhaustedError {
    const now = Date.now();
    const retryAfterMs = Array.from(this.metrics.values()).reduce((min, m) => {
      const until = Math.max(m.cooldownUntil, m.circuitOpenUntil);
      if (until > now) {
        const delta = until - now;
        return min === 0 ? delta : Math.min(min, delta);
      }
      return min;
    }, 0);

    const allRateLimited =
      errors.length > 0 && errors.every((e) => getErrorStatus(e.error) === 429);

    return new LoadBalancerExhaustedError(
      errors.length > 0
        ? `All ${errors.length} attempted load-balancer targets failed.`
        : "No healthy or available load-balancer targets.",
      {
        status: allRateLimited ? 429 : 503,
        retryAfterMs,
        attempts: errors.length,
        errors,
      }
    );
  }
}

/** Creates a configured {@link LoadBalancer} instance. */
export function createLoadBalancer<TInput = unknown, TOutput = unknown, TChunk = unknown>(
  config: LoadBalancerConfig<TInput, TOutput, TChunk>
): LoadBalancer<TInput, TOutput, TChunk> {
  return new LoadBalancer(config);
}

function getErrorStatus(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const record = error as Record<string, unknown>;
  if (typeof record.status === "number") return record.status;
  if (typeof record.statusCode === "number") return record.statusCode;
  return undefined;
}

function getRetryAfterMs(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const record = error as Record<string, unknown>;
  if (typeof record.retryAfterMs === "number" && record.retryAfterMs > 0) {
    return record.retryAfterMs;
  }
  const headers = record.headers as Record<string, string> | undefined;
  const header = headers?.["retry-after"] ?? headers?.["Retry-After"];
  if (!header) return undefined;
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined;
}

function isClientBadRequest(error: unknown): boolean {
  const status = getErrorStatus(error);
  return status === 400 || status === 422;
}
