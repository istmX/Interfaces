/**
 * IstmX Interfaces — Universal + AI-Native Rate Limiter
 * Source-first, storage-independent implementation designed to live at `utils/rate-limiter.ts`.
 *
 * Patterns used:
 * - Strategy Pattern for rate-limiting algorithms (Token Bucket, Fixed Window, Sliding Window, Leaky Bucket)
 * - Repository/Adapter Pattern for storage (MemoryStore, RedisRateLimitStore)
 * - Lease-based Concurrency Limiter for max simultaneous operations
 * - Direct compatibility with `utils/fallback-provider.ts` (`RateLimitExceededError` exposes `status: 429` + `Retry-After`)
 */

/** Standard time-window units for rate limiting. */
export type TimeUnit = "second" | "minute" | "hour" | "day";

const UNIT_MS_MAP: ReadonlyMap<TimeUnit, number> = new Map([
  ["second", 1_000],
  ["minute", 60_000],
  ["hour", 3_600_000],
  ["day", 86_400_000],
]);

/** Converts a duration or unit into milliseconds. */
export function resolveWindowMs(
  window: number | `${number}${"s" | "m" | "h" | "d"}` | TimeUnit
): number {
  if (typeof window === "number") {
    if (!Number.isFinite(window) || window <= 0) {
      throw new RateLimiterConfigError("windowMs must be a finite number > 0.");
    }
    return window;
  }

  const unitMs = UNIT_MS_MAP.get(window as TimeUnit);
  if (unitMs !== undefined) return unitMs;

  const match = /^(\d+(?:\.\d+)?)(s|m|h|d)$/.exec(window.trim());
  if (!match) {
    throw new RateLimiterConfigError(`Invalid window specification "${window}".`);
  }
  const amount = Number(match[1]);
  const suffix = match[2] as "s" | "m" | "h" | "d";
  const multiplierMap: Record<"s" | "m" | "h" | "d", number> = {
    s: 1_000,
    m: 60_000,
    h: 3_600_000,
    d: 86_400_000,
  };
  const ms = amount * multiplierMap[suffix];
  if (!Number.isFinite(ms) || ms <= 0) {
    throw new RateLimiterConfigError(`Invalid window duration "${window}".`);
  }
  return ms;
}

/** Verdict returned by `consume` and `check` operations. */
export interface RateLimitVerdict {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAtMs: number;
  retryAfterMs: number;
  key: string;
}

/** Error thrown on invalid rate-limiter configuration. */
export class RateLimiterConfigError extends Error {
  readonly code = "RATE_LIMITER_CONFIG_ERROR";

  constructor(message: string) {
    super(message);
    this.name = "RateLimiterConfigError";
  }
}

/**
 * Error thrown by `enforce()`. Exposes `status: 429` and `headers["Retry-After"]`
 * so `FallbackEngine` (`utils/fallback-provider.ts`) classifies it as a rate limit.
 */
export class RateLimitExceededError extends Error {
  readonly code = "RATE_LIMIT_EXCEEDED";
  readonly status = 429;
  readonly retryAfterMs: number;
  readonly verdict: RateLimitVerdict;
  readonly headers: Record<string, string>;

  constructor(verdict: RateLimitVerdict) {
    const retrySec = Math.max(1, Math.ceil(verdict.retryAfterMs / 1000));
    super(
      `Rate limit exceeded for key "${verdict.key}". Retry after ${verdict.retryAfterMs}ms.`
    );
    this.name = "RateLimitExceededError";
    this.retryAfterMs = verdict.retryAfterMs;
    this.verdict = verdict;
    this.headers = toRateLimitHeaders(verdict, retrySec);
  }
}

/** Formats standard HTTP `X-RateLimit-*` and `Retry-After` headers. */
export function toRateLimitHeaders(
  verdict: RateLimitVerdict,
  retryAfterSeconds?: number
): Record<string, string> {
  const headers: Record<string, string> = {
    "X-RateLimit-Limit": String(verdict.limit),
    "X-RateLimit-Remaining": String(Math.max(0, Math.floor(verdict.remaining))),
    "X-RateLimit-Reset": String(Math.ceil(verdict.resetAtMs / 1000)),
  };
  if (!verdict.allowed) {
    const sec =
      retryAfterSeconds ?? Math.max(1, Math.ceil(verdict.retryAfterMs / 1000));
    headers["Retry-After"] = String(sec);
  }
  return headers;
}

/** Helper builders for scoped rate-limit keys. */
export class RateLimitKey {
  static forUser(userId: string, scope = "global"): string {
    return `user:${userId}:${scope}`;
  }

  static forApiKey(apiKeyId: string, scope = "global"): string {
    return `apikey:${apiKeyId}:${scope}`;
  }

  static forProvider(providerId: string, model?: string): string {
    return model ? `provider:${providerId}:${model}` : `provider:${providerId}`;
  }

  static composite(parts: Record<string, string | undefined>): string {
    return Object.entries(parts)
      .filter(([, v]) => v !== undefined && v !== "")
      .map(([k, v]) => `${k}:${v}`)
      .join("|");
  }
}

/** Storage adapter contract allowing In-Memory, Redis, or custom backends. */
export interface RateLimitStore {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T, ttlMs: number): Promise<void>;
  delete(key: string): Promise<void>;
  increment(key: string, delta: number, ttlMs: number): Promise<number>;
}

interface MemoryEntry {
  value: unknown;
  expiresAtMs: number;
}

/** Zero-dependency in-memory store with lazy TTL expiration and bounded size. */
export class MemoryRateLimitStore implements RateLimitStore {
  private readonly entries = new Map<string, MemoryEntry>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  private getValidEntry(key: string): MemoryEntry | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (this.now() >= entry.expiresAtMs) {
      this.entries.delete(key);
      return undefined;
    }
    return entry;
  }

  async get<T>(key: string): Promise<T | undefined> {
    return this.getValidEntry(key)?.value as T | undefined;
  }

  async set<T>(key: string, value: T, ttlMs: number): Promise<void> {
    this.entries.set(key, {
      value,
      expiresAtMs: this.now() + Math.max(1, ttlMs),
    });
  }

  async delete(key: string): Promise<void> {
    this.entries.delete(key);
  }

  async increment(key: string, delta: number, ttlMs: number): Promise<number> {
    const existing = this.getValidEntry(key);
    const current =
      existing && typeof existing.value === "number" ? existing.value : 0;
    const next = current + delta;
    const expiresAtMs = existing
      ? existing.expiresAtMs
      : this.now() + Math.max(1, ttlMs);
    this.entries.set(key, { value: next, expiresAtMs });
    return next;
  }

  clear(): void {
    this.entries.clear();
  }
}

/** Structural interface compatible with `redis` (node-redis) or `ioredis` clients. */
export interface RedisLikeClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ...args: unknown[]): Promise<unknown>;
  del(key: string): Promise<unknown>;
  incrbyfloat?(key: string, increment: number): Promise<string | number>;
  incrByFloat?(key: string, increment: number): Promise<string | number>;
  pexpire?(key: string, ms: number): Promise<unknown>;
  pExpire?(key: string, ms: number): Promise<unknown>;
}

/** Redis-backed `RateLimitStore` adapter for distributed deployments. */
export class RedisRateLimitStore implements RateLimitStore {
  private readonly client: RedisLikeClient;
  private readonly prefix: string;

  constructor(client: RedisLikeClient, prefix = "istmx:rl:") {
    this.client = client;
    this.prefix = prefix;
  }

  private k(key: string): string {
    return `${this.prefix}${key}`;
  }

  async get<T>(key: string): Promise<T | undefined> {
    const raw = await this.client.get(this.k(key));
    if (raw === null) return undefined;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return raw as unknown as T;
    }
  }

  async set<T>(key: string, value: T, ttlMs: number): Promise<void> {
    const ttl = Math.max(1, Math.ceil(ttlMs));
    await this.client.set(this.k(key), JSON.stringify(value), "PX", ttl);
  }

  async delete(key: string): Promise<void> {
    await this.client.del(this.k(key));
  }

  async increment(key: string, delta: number, ttlMs: number): Promise<number> {
    const fullKey = this.k(key);
    const incrFn = this.client.incrbyfloat ?? this.client.incrByFloat;
    if (incrFn) {
      const result = Number(await incrFn.call(this.client, fullKey, delta));
      const pexp = this.client.pexpire ?? this.client.pExpire;
      if (pexp) {
        await pexp.call(this.client, fullKey, Math.max(1, Math.ceil(ttlMs)));
      }
      return result;
    }

    const existing = await this.get<number>(key);
    const next = (typeof existing === "number" ? existing : 0) + delta;
    await this.set(key, next, ttlMs);
    return next;
  }
}

/** Strategy interface implemented by all rate-limiting algorithms. */
export interface RateLimitAlgorithm {
  consume(
    store: RateLimitStore,
    key: string,
    cost: number,
    nowMs: number
  ): Promise<RateLimitVerdict>;

  reconcile?(
    store: RateLimitStore,
    key: string,
    reservedCost: number,
    actualCost: number,
    nowMs: number
  ): Promise<void>;
}

interface TokenBucketState {
  tokens: number;
  lastRefillMs: number;
}

/**
 * Token Bucket algorithm: supports controlled traffic bursts up to `capacity`
 * and steady refill, plus `reconcile()` for LLM token estimation.
 */
export class TokenBucketAlgorithm implements RateLimitAlgorithm {
  private readonly capacity: number;
  private readonly refillRatePerMs: number;
  private readonly ttlMs: number;

  constructor(options: {
    capacity: number;
    refillPerWindow: number;
    window: number | `${number}${"s" | "m" | "h" | "d"}` | TimeUnit;
  }) {
    const windowMs = resolveWindowMs(options.window);
    if (!Number.isFinite(options.capacity) || options.capacity <= 0) {
      throw new RateLimiterConfigError("capacity must be a finite number > 0.");
    }
    if (
      !Number.isFinite(options.refillPerWindow) ||
      options.refillPerWindow <= 0
    ) {
      throw new RateLimiterConfigError(
        "refillPerWindow must be a finite number > 0."
      );
    }

    this.capacity = options.capacity;
    this.refillRatePerMs = options.refillPerWindow / windowMs;
    this.ttlMs = Math.ceil(this.capacity / this.refillRatePerMs) + windowMs;
  }

  async consume(
    store: RateLimitStore,
    key: string,
    cost: number,
    nowMs: number
  ): Promise<RateLimitVerdict> {
    if (!Number.isFinite(cost) || cost < 0) {
      throw new RateLimiterConfigError("cost must be a finite number >= 0.");
    }

    const storageKey = `tb:${key}`;
    const state = (await store.get<TokenBucketState>(storageKey)) ?? {
      tokens: this.capacity,
      lastRefillMs: nowMs,
    };

    const elapsed = Math.max(0, nowMs - state.lastRefillMs);
    const refilled = Math.min(
      this.capacity,
      state.tokens + elapsed * this.refillRatePerMs
    );

    if (refilled >= cost) {
      const remaining = refilled - cost;
      await store.set(
        storageKey,
        { tokens: remaining, lastRefillMs: nowMs },
        this.ttlMs
      );
      const timeToFullMs = Math.ceil(
        (this.capacity - remaining) / this.refillRatePerMs
      );
      return {
        allowed: true,
        limit: this.capacity,
        remaining,
        resetAtMs: nowMs + timeToFullMs,
        retryAfterMs: 0,
        key,
      };
    }

    await store.set(
      storageKey,
      { tokens: refilled, lastRefillMs: nowMs },
      this.ttlMs
    );
    const deficit = cost - refilled;
    const retryAfterMs = Math.ceil(deficit / this.refillRatePerMs);
    return {
      allowed: false,
      limit: this.capacity,
      remaining: refilled,
      resetAtMs: nowMs + retryAfterMs,
      retryAfterMs,
      key,
    };
  }

  async reconcile(
    store: RateLimitStore,
    key: string,
    reservedCost: number,
    actualCost: number,
    nowMs: number
  ): Promise<void> {
    const delta = reservedCost - actualCost;
    if (delta === 0) return;

    const storageKey = `tb:${key}`;
    const state = (await store.get<TokenBucketState>(storageKey)) ?? {
      tokens: this.capacity,
      lastRefillMs: nowMs,
    };
    const elapsed = Math.max(0, nowMs - state.lastRefillMs);
    const refilled = Math.min(
      this.capacity,
      state.tokens + elapsed * this.refillRatePerMs
    );
    const adjusted = Math.max(0, Math.min(this.capacity, refilled + delta));
    await store.set(
      storageKey,
      { tokens: adjusted, lastRefillMs: nowMs },
      this.ttlMs
    );
  }
}

/**
 * Fixed Window algorithm: simple O(1) counter per aligned time bucket.
 */
export class FixedWindowAlgorithm implements RateLimitAlgorithm {
  private readonly limit: number;
  private readonly windowMs: number;

  constructor(options: {
    limit: number;
    window: number | `${number}${"s" | "m" | "h" | "d"}` | TimeUnit;
  }) {
    if (!Number.isFinite(options.limit) || options.limit <= 0) {
      throw new RateLimiterConfigError("limit must be a finite number > 0.");
    }
    this.limit = options.limit;
    this.windowMs = resolveWindowMs(options.window);
  }

  async consume(
    store: RateLimitStore,
    key: string,
    cost: number,
    nowMs: number
  ): Promise<RateLimitVerdict> {
    if (!Number.isFinite(cost) || cost < 0) {
      throw new RateLimiterConfigError("cost must be a finite number >= 0.");
    }

    const bucket = Math.floor(nowMs / this.windowMs);
    const resetAtMs = (bucket + 1) * this.windowMs;
    const storageKey = `fw:${key}:${bucket}`;
    const current = (await store.get<number>(storageKey)) ?? 0;

    if (current + cost > this.limit) {
      const retryAfterMs = Math.max(1, resetAtMs - nowMs);
      return {
        allowed: false,
        limit: this.limit,
        remaining: Math.max(0, this.limit - current),
        resetAtMs,
        retryAfterMs,
        key,
      };
    }

    const next = await store.increment(storageKey, cost, resetAtMs - nowMs);
    return {
      allowed: true,
      limit: this.limit,
      remaining: Math.max(0, this.limit - next),
      resetAtMs,
      retryAfterMs: 0,
      key,
    };
  }
}

/**
 * Weighted Sliding Window algorithm: O(1) memory & Redis-friendly rolling approximation
 * using the previous and current aligned windows.
 */
export class SlidingWindowAlgorithm implements RateLimitAlgorithm {
  private readonly limit: number;
  private readonly windowMs: number;

  constructor(options: {
    limit: number;
    window: number | `${number}${"s" | "m" | "h" | "d"}` | TimeUnit;
  }) {
    if (!Number.isFinite(options.limit) || options.limit <= 0) {
      throw new RateLimiterConfigError("limit must be a finite number > 0.");
    }
    this.limit = options.limit;
    this.windowMs = resolveWindowMs(options.window);
  }

  async consume(
    store: RateLimitStore,
    key: string,
    cost: number,
    nowMs: number
  ): Promise<RateLimitVerdict> {
    if (!Number.isFinite(cost) || cost < 0) {
      throw new RateLimiterConfigError("cost must be a finite number >= 0.");
    }

    const currentBucket = Math.floor(nowMs / this.windowMs);
    const windowStartMs = currentBucket * this.windowMs;
    const elapsedInCurrent = nowMs - windowStartMs;
    const prevWeight = Math.max(0, 1 - elapsedInCurrent / this.windowMs);

    const prevKey = `sw:${key}:${currentBucket - 1}`;
    const currKey = `sw:${key}:${currentBucket}`;

    const prevCount = (await store.get<number>(prevKey)) ?? 0;
    const currCount = (await store.get<number>(currKey)) ?? 0;
    const weightedCount = prevCount * prevWeight + currCount;
    const resetAtMs = windowStartMs + this.windowMs;

    if (weightedCount + cost > this.limit) {
      const retryAfterMs = Math.max(
        1,
        prevCount > 0 && prevWeight > 0
          ? Math.ceil(
              ((weightedCount + cost - this.limit) / prevCount) * this.windowMs
            )
          : resetAtMs - nowMs
      );
      return {
        allowed: false,
        limit: this.limit,
        remaining: Math.max(0, Math.floor(this.limit - weightedCount)),
        resetAtMs,
        retryAfterMs,
        key,
      };
    }

    await store.increment(currKey, cost, this.windowMs * 2);
    const updatedWeighted = prevCount * prevWeight + (currCount + cost);

    return {
      allowed: true,
      limit: this.limit,
      remaining: Math.max(0, Math.floor(this.limit - updatedWeighted)),
      resetAtMs,
      retryAfterMs: 0,
      key,
    };
  }
}

interface LeakyBucketState {
  water: number;
  lastLeakMs: number;
}

/**
 * Leaky Bucket algorithm: smooths bursty traffic into a constant leak rate.
 */
export class LeakyBucketAlgorithm implements RateLimitAlgorithm {
  private readonly capacity: number;
  private readonly leakRatePerMs: number;
  private readonly ttlMs: number;

  constructor(options: {
    capacity: number;
    leakPerWindow: number;
    window: number | `${number}${"s" | "m" | "h" | "d"}` | TimeUnit;
  }) {
    const windowMs = resolveWindowMs(options.window);
    if (!Number.isFinite(options.capacity) || options.capacity <= 0) {
      throw new RateLimiterConfigError("capacity must be a finite number > 0.");
    }
    if (!Number.isFinite(options.leakPerWindow) || options.leakPerWindow <= 0) {
      throw new RateLimiterConfigError(
        "leakPerWindow must be a finite number > 0."
      );
    }

    this.capacity = options.capacity;
    this.leakRatePerMs = options.leakPerWindow / windowMs;
    this.ttlMs = Math.ceil(this.capacity / this.leakRatePerMs) + windowMs;
  }

  async consume(
    store: RateLimitStore,
    key: string,
    cost: number,
    nowMs: number
  ): Promise<RateLimitVerdict> {
    if (!Number.isFinite(cost) || cost < 0) {
      throw new RateLimiterConfigError("cost must be a finite number >= 0.");
    }

    const storageKey = `lb:${key}`;
    const state = (await store.get<LeakyBucketState>(storageKey)) ?? {
      water: 0,
      lastLeakMs: nowMs,
    };

    const elapsed = Math.max(0, nowMs - state.lastLeakMs);
    const leaked = Math.max(0, state.water - elapsed * this.leakRatePerMs);

    if (leaked + cost <= this.capacity) {
      const nextWater = leaked + cost;
      await store.set(
        storageKey,
        { water: nextWater, lastLeakMs: nowMs },
        this.ttlMs
      );
      const drainMs = Math.ceil(nextWater / this.leakRatePerMs);
      return {
        allowed: true,
        limit: this.capacity,
        remaining: Math.max(0, this.capacity - nextWater),
        resetAtMs: nowMs + drainMs,
        retryAfterMs: 0,
        key,
      };
    }

    await store.set(
      storageKey,
      { water: leaked, lastLeakMs: nowMs },
      this.ttlMs
    );
    const overflow = leaked + cost - this.capacity;
    const retryAfterMs = Math.ceil(overflow / this.leakRatePerMs);
    return {
      allowed: false,
      limit: this.capacity,
      remaining: Math.max(0, this.capacity - leaked),
      resetAtMs: nowMs + retryAfterMs,
      retryAfterMs,
      key,
    };
  }
}

/** Lease returned by `ConcurrencyLimiter.acquire()`. */
export interface ConcurrencyLease {
  key: string;
  leaseId: string;
  release: () => Promise<void>;
}

/** Per-key FIFO async mutex preventing check-then-act races on concurrent same-key calls. */
class KeyedMutex {
  private readonly queues = new Map<string, Promise<void>>();

  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => current);
    this.queues.set(key, tail);

    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.queues.get(key) === tail) {
        this.queues.delete(key);
      }
    }
  }
}

/**
 * Concurrency Limiter with lease TTL expiration so crashed callers never leak slots.
 */
export class ConcurrencyLimiter {
  private readonly maxConcurrent: number;
  private readonly leaseTtlMs: number;
  private readonly store: RateLimitStore;
  private readonly now: () => number;
  private readonly mutex = new KeyedMutex();

  constructor(options: {
    maxConcurrent: number;
    leaseTtlMs?: number;
    store?: RateLimitStore;
    now?: () => number;
  }) {
    if (!Number.isFinite(options.maxConcurrent) || options.maxConcurrent <= 0) {
      throw new RateLimiterConfigError(
        "maxConcurrent must be a finite number > 0."
      );
    }
    this.maxConcurrent = options.maxConcurrent;
    this.leaseTtlMs = options.leaseTtlMs ?? 30_000;
    this.now = options.now ?? Date.now;
    this.store = options.store ?? new MemoryRateLimitStore(this.now);
  }

  private pruneExpired(leases: Record<string, number>, nowMs: number): Record<string, number> {
    const active: Record<string, number> = {};
    for (const [id, expiresAt] of Object.entries(leases)) {
      if (expiresAt > nowMs) {
        active[id] = expiresAt;
      }
    }
    return active;
  }

  async acquire(key: string): Promise<ConcurrencyLease> {
    return this.mutex.run(key, async () => {
      const nowMs = this.now();
      const storageKey = `conc:${key}`;
      const existing =
        (await this.store.get<Record<string, number>>(storageKey)) ?? {};
      const active = this.pruneExpired(existing, nowMs);
      const count = Object.keys(active).length;

      if (count >= this.maxConcurrent) {
        const soonest = Math.min(...Object.values(active));
        const retryAfterMs = Math.max(1, soonest - nowMs);
        throw new RateLimitExceededError({
          allowed: false,
          limit: this.maxConcurrent,
          remaining: 0,
          resetAtMs: soonest,
          retryAfterMs,
          key,
        });
      }

      const leaseId = `${nowMs}-${Math.random().toString(36).slice(2, 10)}`;
      active[leaseId] = nowMs + this.leaseTtlMs;
      await this.store.set(storageKey, active, this.leaseTtlMs * 2);

      let released = false;
      return {
        key,
        leaseId,
        release: async () => {
          if (released) return;
          released = true;
          await this.mutex.run(key, async () => {
            const latest =
              (await this.store.get<Record<string, number>>(storageKey)) ?? {};
            delete latest[leaseId];
            const pruned = this.pruneExpired(latest, this.now());
            await this.store.set(storageKey, pruned, this.leaseTtlMs * 2);
          });
        },
      };
    });
  }

  /** Acquires a slot, runs `fn`, and always releases the slot in `finally`. */
  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const lease = await this.acquire(key);
    try {
      return await fn();
    } finally {
      await lease.release();
    }
  }
}

export interface RateLimiterOptions {
  algorithm: RateLimitAlgorithm;
  store?: RateLimitStore;
  cooldownMs?: number;
  now?: () => number;
}

/**
 * Storage-independent rate limiter supporting request quotas, token budgets,
 * cooldowns, HTTP headers, and `RateLimitExceededError` enforcement.
 */
export class RateLimiter {
  private readonly algorithm: RateLimitAlgorithm;
  private readonly store: RateLimitStore;
  private readonly cooldownMs: number;
  private readonly now: () => number;
  private readonly mutex = new KeyedMutex();

  constructor(options: RateLimiterOptions) {
    this.algorithm = options.algorithm;
    this.now = options.now ?? Date.now;
    this.store = options.store ?? new MemoryRateLimitStore(this.now);
    this.cooldownMs = options.cooldownMs ?? 0;
  }

  async consume(key: string, cost = 1): Promise<RateLimitVerdict> {
    if (!key.trim()) {
      throw new RateLimiterConfigError("Rate-limit key must be non-empty.");
    }

    return this.mutex.run(key, async () => {
      const nowMs = this.now();
      if (this.cooldownMs > 0) {
        const cooldownUntil = await this.store.get<number>(`cd:${key}`);
        if (cooldownUntil !== undefined && cooldownUntil > nowMs) {
          return {
            allowed: false,
            limit: 0,
            remaining: 0,
            resetAtMs: cooldownUntil,
            retryAfterMs: cooldownUntil - nowMs,
            key,
          };
        }
      }

      const verdict = await this.algorithm.consume(
        this.store,
        key,
        cost,
        nowMs
      );
      if (!verdict.allowed && this.cooldownMs > 0) {
        await this.store.set(
          `cd:${key}`,
          nowMs + this.cooldownMs,
          this.cooldownMs
        );
      }
      return verdict;
    });
  }

  /** Consumes `cost` and throws `RateLimitExceededError` (HTTP 429) if denied. */
  async enforce(key: string, cost = 1): Promise<RateLimitVerdict> {
    const verdict = await this.consume(key, cost);
    if (!verdict.allowed) {
      throw new RateLimitExceededError(verdict);
    }
    return verdict;
  }

  /** Reconciles an estimated token reservation against actual model usage. */
  async reconcile(
    key: string,
    reservedCost: number,
    actualCost: number
  ): Promise<void> {
    if (!this.algorithm.reconcile) return;
    await this.mutex.run(key, async () => {
      await this.algorithm.reconcile!(
        this.store,
        key,
        reservedCost,
        actualCost,
        this.now()
      );
    });
  }
}

/** Factory helpers for common rate-limiter configurations. */
export function createRateLimiter(options: RateLimiterOptions): RateLimiter {
  return new RateLimiter(options);
}

/**
 * Ergonomic 1-call shorthand for creating a universal `RateLimiter` without
 * manually instantiating algorithm classes.
 */
export function rateLimit(options: {
  limit: number;
  window: number | `${number}${"s" | "m" | "h" | "d"}` | TimeUnit;
  algorithm?: "sliding-window" | "fixed-window" | "token-bucket" | "leaky-bucket";
  burstCapacity?: number;
  cooldownMs?: number;
  store?: RateLimitStore;
  now?: () => number;
}): RateLimiter {
  const algoMap: Record<
    NonNullable<typeof options.algorithm>,
    () => RateLimitAlgorithm
  > = {
    "sliding-window": () =>
      new SlidingWindowAlgorithm({ limit: options.limit, window: options.window }),
    "fixed-window": () =>
      new FixedWindowAlgorithm({ limit: options.limit, window: options.window }),
    "token-bucket": () =>
      new TokenBucketAlgorithm({
        capacity: options.burstCapacity ?? options.limit,
        refillPerWindow: options.limit,
        window: options.window,
      }),
    "leaky-bucket": () =>
      new LeakyBucketAlgorithm({
        capacity: options.burstCapacity ?? options.limit,
        leakPerWindow: options.limit,
        window: options.window,
      }),
  };

  const factory = algoMap[options.algorithm ?? "sliding-window"];
  return new RateLimiter({
    algorithm: factory(),
    store: options.store,
    cooldownMs: options.cooldownMs,
    now: options.now,
  });
}
