/**
 * IstmX Interfaces — Model Provider Fallback
 * Source-first, standalone implementation designed to live at `utils/fallback-provider.ts`.
 *
 * Patterns used:
 * - Chain of Responsibility + O(1) lookup maps for error classification
 * - State Pattern for per-provider circuit-breaker health tracking
 * - Strategy Pattern + Binary Min-Heap for backoff and adaptive routing
 */

/** Disposition returned by an error classifier. */
export type ErrorDisposition = "retry" | "fallback" | "fatal";

export interface ClassifiedError {
  disposition: ErrorDisposition;
  retryAfterMs?: number;
  reason: string;
}

export interface ProviderContext<TConfig = Record<string, unknown>> {
  providerId: string;
  model: string;
  attempt: number;
  signal: AbortSignal;
  config?: TConfig;
}

export interface ProviderDefinition<
  TInput,
  TOutput,
  TChunk = unknown,
  TConfig = Record<string, unknown>,
> {
  id: string;
  model: string;
  config?: TConfig;
  timeoutMs?: number;
  maxRetries?: number;
  execute?: (
    input: TInput,
    ctx: ProviderContext<TConfig>
  ) => Promise<TOutput>;
  stream?: (
    input: TInput,
    ctx: ProviderContext<TConfig>
  ) => AsyncIterable<TChunk> | Promise<AsyncIterable<TChunk>>;
}

export interface RetryConfig {
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  backoffFactor?: number;
  jitter?: number;
}

export interface HealthConfig {
  enabled?: boolean;
  failureThreshold?: number;
  cooldownMs?: number;
}

export interface AttemptRecord {
  providerId: string;
  model: string;
  attempt: number;
  durationMs: number;
  success: boolean;
  disposition?: ErrorDisposition;
  reason?: string;
  error?: unknown;
}

export interface FallbackLogger {
  debug?: (obj: Record<string, unknown>, msg?: string) => void;
  info?: (obj: Record<string, unknown>, msg?: string) => void;
  warn?: (obj: Record<string, unknown>, msg?: string) => void;
  error?: (obj: Record<string, unknown>, msg?: string) => void;
}

export interface FallbackHooks {
  onAttemptStart?: (info: {
    providerId: string;
    model: string;
    attempt: number;
  }) => void;
  onAttemptError?: (record: AttemptRecord) => void;
  onFallback?: (info: {
    fromProviderId: string;
    toProviderId: string;
    reason: string;
  }) => void;
  onSuccess?: (info: {
    providerId: string;
    model: string;
    latencyMs: number;
    fallbackUsed: boolean;
  }) => void;
  onCircuitOpen?: (info: { providerId: string; failures: number }) => void;
  onCircuitClose?: (info: { providerId: string }) => void;
}

export interface FallbackOptions<
  TInput,
  TOutput,
  TChunk = unknown,
  TConfig = Record<string, unknown>,
> {
  providers: ProviderDefinition<TInput, TOutput, TChunk, TConfig>[];
  timeoutMs?: number;
  retry?: RetryConfig;
  health?: HealthConfig;
  classifyError?: (error: unknown) => ClassifiedError;
  routingStrategy?: RoutingStrategy<TInput, TOutput, TChunk, TConfig>;
  backoffStrategy?: BackoffStrategy;
  logger?: FallbackLogger;
  hooks?: FallbackHooks;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
}

export interface ExecuteOptions {
  signal?: AbortSignal;
  idempotent?: boolean;
}

export interface FallbackResult<TOutput> {
  data: TOutput;
  providerId: string;
  model: string;
  fallbackUsed: boolean;
  latencyMs: number;
  attempts: AttemptRecord[];
}

export interface StreamEvent<TChunk> {
  chunk: TChunk;
  providerId: string;
  model: string;
}

/** Custom error classes and Chain-of-Responsibility classifier. */
export class FallbackError extends Error {
  readonly code: string;

  constructor(message: string, code: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "FallbackError";
    this.code = code;
  }
}

export class ConfigurationError extends FallbackError {
  constructor(message: string) {
    super(message, "CONFIGURATION_ERROR");
    this.name = "ConfigurationError";
  }
}

export class TimeoutError extends FallbackError {
  readonly timeoutMs: number;
  readonly providerId: string;

  constructor(providerId: string, timeoutMs: number) {
    super(
      `Provider "${providerId}" timed out after ${timeoutMs}ms.`,
      "PROVIDER_TIMEOUT"
    );
    this.name = "TimeoutError";
    this.providerId = providerId;
    this.timeoutMs = timeoutMs;
  }
}

export class NonIdempotentRetryError extends FallbackError {
  readonly providerId: string;

  constructor(providerId: string, cause: unknown) {
    super(
      `Aborted retry/fallback after "${providerId}" failed because the operation is marked non-idempotent.`,
      "NON_IDEMPOTENT_ABORT",
      { cause }
    );
    this.name = "NonIdempotentRetryError";
    this.providerId = providerId;
  }
}

export class MidStreamError extends FallbackError {
  readonly providerId: string;
  readonly chunksEmitted: number;

  constructor(providerId: string, chunksEmitted: number, cause: unknown) {
    super(
      `Provider "${providerId}" failed mid-stream after emitting ${chunksEmitted} chunk(s).`,
      "MID_STREAM_ERROR",
      { cause }
    );
    this.name = "MidStreamError";
    this.providerId = providerId;
    this.chunksEmitted = chunksEmitted;
  }
}

export class AllProvidersFailedError extends FallbackError {
  readonly attempts: AttemptRecord[];

  constructor(attempts: AttemptRecord[]) {
    const summary = attempts
      .map((a) => `${a.providerId}#${a.attempt}(${a.reason ?? "failed"})`)
      .join(", ");
    super(
      `All configured providers failed: ${summary || "no attempts executed"}.`,
      "ALL_PROVIDERS_FAILED",
      { cause: attempts.at(-1)?.error }
    );
    this.name = "AllProvidersFailedError";
    this.attempts = attempts;
  }
}

export interface ErrorClassifier {
  classify(error: unknown, nowMs: number): ClassifiedError | undefined;
}

const STATUS_DISPOSITION_MAP: ReadonlyMap<
  number,
  { disposition: ErrorDisposition; reason: string; includeRetryAfter?: boolean }
> = new Map([
  [400, { disposition: "fatal", reason: "client_error_400" }],
  [401, { disposition: "fatal", reason: "auth_error_401" }],
  [403, { disposition: "fatal", reason: "auth_error_403" }],
  [404, { disposition: "fatal", reason: "client_error_404" }],
  [408, { disposition: "retry", reason: "server_error_408", includeRetryAfter: true }],
  [422, { disposition: "fatal", reason: "client_error_422" }],
  [429, { disposition: "retry", reason: "rate_limited_429", includeRetryAfter: true }],
]);

const TRANSIENT_CODE_SET: ReadonlySet<string> = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "ENOTFOUND",
  "EPIPE",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
  "PROVIDER_TIMEOUT",
]);

const PROVIDER_ERROR_NAME_MAP: ReadonlyMap<
  string,
  { disposition: ErrorDisposition; includeRetryAfter?: boolean }
> = new Map([
  ["ThrottlingException", { disposition: "retry", includeRetryAfter: true }],
  ["ServiceUnavailableException", { disposition: "retry", includeRetryAfter: true }],
  ["ModelTimeoutException", { disposition: "retry", includeRetryAfter: true }],
  ["AccessDeniedException", { disposition: "fatal" }],
  ["ValidationException", { disposition: "fatal" }],
  ["AuthenticationError", { disposition: "fatal" }],
  ["PermissionDeniedError", { disposition: "fatal" }],
  ["BadRequestError", { disposition: "fatal" }],
]);

export function parseRetryAfterMs(
  value: unknown,
  nowMs: number = Date.now()
): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return value * 1000;
  }
  if (typeof value !== "string") return undefined;

  const trimmed = value.trim();
  if (!trimmed) return undefined;

  const seconds = Number(trimmed);
  if (Number.isFinite(seconds)) {
    return seconds >= 0 ? seconds * 1000 : undefined;
  }

  const dateMs = Date.parse(trimmed);
  return Number.isNaN(dateMs) ? undefined : Math.max(0, dateMs - nowMs);
}

function getHeaderValue(headers: unknown, name: string): string | undefined {
  if (!headers || typeof headers !== "object") return undefined;
  if (typeof (headers as Headers).get === "function") {
    return (headers as Headers).get(name) ?? undefined;
  }

  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers as Record<string, unknown>)) {
    if (key.toLowerCase() === lower && value != null) {
      return Array.isArray(value) ? String(value[0]) : String(value);
    }
  }
  return undefined;
}

function extractStatus(record: Record<string, unknown>): number | undefined {
  const direct =
    record.status ??
    record.statusCode ??
    (record.$metadata as Record<string, unknown> | undefined)?.httpStatusCode ??
    (record.response as Record<string, unknown> | undefined)?.status;

  return typeof direct === "number" && Number.isFinite(direct)
    ? direct
    : undefined;
}

function extractRetryAfterMs(
  record: Record<string, unknown>,
  nowMs: number
): number | undefined {
  if (typeof record.retryAfterMs === "number" && record.retryAfterMs >= 0) {
    return record.retryAfterMs;
  }

  const headerVal =
    getHeaderValue(record.headers, "retry-after") ??
    getHeaderValue(
      (record.response as Record<string, unknown> | undefined)?.headers,
      "retry-after"
    );

  return parseRetryAfterMs(headerVal, nowMs);
}

class InstanceErrorClassifier implements ErrorClassifier {
  classify(error: unknown): ClassifiedError | undefined {
    if (error instanceof TimeoutError) {
      return { disposition: "retry", reason: "timeout" };
    }
    if (error instanceof Error && error.name === "AbortError") {
      return { disposition: "fatal", reason: "caller_aborted" };
    }
    return undefined;
  }
}

class HttpStatusClassifier implements ErrorClassifier {
  classify(error: unknown, nowMs: number): ClassifiedError | undefined {
    if (!error || typeof error !== "object") return undefined;
    const record = error as Record<string, unknown>;
    const status = extractStatus(record);
    if (status === undefined) return undefined;

    const retryAfterMs = extractRetryAfterMs(record, nowMs);
    const mapped = STATUS_DISPOSITION_MAP.get(status);
    if (mapped) {
      return {
        disposition: mapped.disposition,
        reason: mapped.reason,
        retryAfterMs: mapped.includeRetryAfter ? retryAfterMs : undefined,
      };
    }

    if (status >= 500 && status <= 599) {
      return {
        disposition: "retry",
        retryAfterMs,
        reason: `server_error_${status}`,
      };
    }

    return undefined;
  }
}

class ErrorCodeClassifier implements ErrorClassifier {
  classify(error: unknown): ClassifiedError | undefined {
    if (!error || typeof error !== "object") return undefined;
    const code = (error as Record<string, unknown>).code;
    if (typeof code !== "string") return undefined;

    const upper = code.toUpperCase();
    return TRANSIENT_CODE_SET.has(upper)
      ? { disposition: "retry", reason: `network_${upper.toLowerCase()}` }
      : undefined;
  }
}

class ErrorNameClassifier implements ErrorClassifier {
  classify(error: unknown, nowMs: number): ClassifiedError | undefined {
    if (!error || typeof error !== "object") return undefined;
    const record = error as Record<string, unknown>;
    const name = typeof record.name === "string" ? record.name : "";
    const rule = PROVIDER_ERROR_NAME_MAP.get(name);
    if (!rule) return undefined;

    return {
      disposition: rule.disposition,
      reason: name,
      retryAfterMs: rule.includeRetryAfter
        ? extractRetryAfterMs(record, nowMs)
        : undefined,
    };
  }
}

export class ErrorClassifierChain implements ErrorClassifier {
  private readonly classifiers: readonly ErrorClassifier[];

  constructor(classifiers: ErrorClassifier[]) {
    this.classifiers = classifiers;
  }

  classify(error: unknown, nowMs: number = Date.now()): ClassifiedError {
    for (const classifier of this.classifiers) {
      const result = classifier.classify(error, nowMs);
      if (result) return result;
    }
    return { disposition: "fallback", reason: "unclassified_error" };
  }
}

export const DEFAULT_CLASSIFIER_CHAIN = new ErrorClassifierChain([
  new InstanceErrorClassifier(),
  new HttpStatusClassifier(),
  new ErrorCodeClassifier(),
  new ErrorNameClassifier(),
]);

export function defaultClassifyError(
  error: unknown,
  nowMs: number = Date.now()
): ClassifiedError {
  return DEFAULT_CLASSIFIER_CHAIN.classify(error, nowMs);
}

/** Backoff strategy interface and exponential jitter implementation. */
export interface BackoffStrategy {
  computeDelayMs(retryIndex: number, retryAfterMs?: number): number;
}

export interface ExponentialBackoffOptions {
  baseDelayMs?: number;
  maxDelayMs?: number;
  backoffFactor?: number;
  jitter?: number;
}

export class ExponentialBackoffStrategy implements BackoffStrategy {
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly backoffFactor: number;
  private readonly jitter: number;

  constructor(options: ExponentialBackoffOptions = {}) {
    this.baseDelayMs = options.baseDelayMs ?? 200;
    this.maxDelayMs = options.maxDelayMs ?? 10_000;
    this.backoffFactor = options.backoffFactor ?? 2;
    this.jitter = Math.min(1, Math.max(0, options.jitter ?? 0.2));
  }

  computeDelayMs(retryIndex: number, retryAfterMs?: number): number {
    if (retryAfterMs !== undefined && retryAfterMs >= 0) {
      return Math.min(retryAfterMs, this.maxDelayMs);
    }

    const exp = this.baseDelayMs * this.backoffFactor ** retryIndex;
    const capped = Math.min(exp, this.maxDelayMs);
    if (this.jitter === 0) return capped;

    const jitterOffset = capped * this.jitter * (Math.random() * 2 - 1);
    return Math.max(0, Math.round(capped + jitterOffset));
  }
}

/** Circuit-breaker state machine for per-provider health tracking. */
export type CircuitState = "closed" | "open" | "half_open";

export interface ProviderHealthSnapshot {
  providerId: string;
  state: CircuitState;
  consecutiveFailures: number;
  openedAtMs?: number;
}

interface InternalHealthEntry {
  state: CircuitState;
  consecutiveFailures: number;
  openedAtMs?: number;
}

interface StateTransitionContext {
  failureThreshold: number;
  cooldownMs: number;
  now: () => number;
}

interface CircuitStateHandler {
  canAttempt(entry: InternalHealthEntry, ctx: StateTransitionContext): boolean;
  onFailure(entry: InternalHealthEntry, ctx: StateTransitionContext): boolean;
}

class ClosedStateHandler implements CircuitStateHandler {
  canAttempt(): boolean {
    return true;
  }

  onFailure(entry: InternalHealthEntry, ctx: StateTransitionContext): boolean {
    entry.consecutiveFailures += 1;
    if (entry.consecutiveFailures < ctx.failureThreshold) {
      return false;
    }
    entry.state = "open";
    entry.openedAtMs = ctx.now();
    return true;
  }
}

class OpenStateHandler implements CircuitStateHandler {
  canAttempt(entry: InternalHealthEntry, ctx: StateTransitionContext): boolean {
    const elapsed = ctx.now() - (entry.openedAtMs ?? 0);
    if (elapsed < ctx.cooldownMs) {
      return false;
    }
    entry.state = "half_open";
    return true;
  }

  onFailure(entry: InternalHealthEntry, ctx: StateTransitionContext): boolean {
    entry.consecutiveFailures += 1;
    entry.openedAtMs = ctx.now();
    return false;
  }
}

class HalfOpenStateHandler implements CircuitStateHandler {
  canAttempt(): boolean {
    return true;
  }

  onFailure(entry: InternalHealthEntry, ctx: StateTransitionContext): boolean {
    entry.consecutiveFailures += 1;
    entry.state = "open";
    entry.openedAtMs = ctx.now();
    return true;
  }
}

const STATE_HANDLERS: ReadonlyMap<CircuitState, CircuitStateHandler> = new Map([
  ["closed", new ClosedStateHandler()],
  ["open", new OpenStateHandler()],
  ["half_open", new HalfOpenStateHandler()],
]);

export class ProviderHealthTracker {
  private readonly enabled: boolean;
  private readonly ctx: StateTransitionContext;
  private readonly entries = new Map<string, InternalHealthEntry>();

  constructor(config: HealthConfig = {}, now: () => number = Date.now) {
    this.enabled = config.enabled ?? true;
    this.ctx = {
      failureThreshold: config.failureThreshold ?? 3,
      cooldownMs: config.cooldownMs ?? 30_000,
      now,
    };
  }

  private getOrCreate(providerId: string): InternalHealthEntry {
    let entry = this.entries.get(providerId);
    if (!entry) {
      entry = { state: "closed", consecutiveFailures: 0 };
      this.entries.set(providerId, entry);
    }
    return entry;
  }

  canAttempt(providerId: string): boolean {
    if (!this.enabled) return true;
    const entry = this.getOrCreate(providerId);
    return STATE_HANDLERS.get(entry.state)!.canAttempt(entry, this.ctx);
  }

  recordSuccess(providerId: string): boolean {
    const entry = this.getOrCreate(providerId);
    const wasOpen = entry.state !== "closed";
    entry.state = "closed";
    entry.consecutiveFailures = 0;
    entry.openedAtMs = undefined;
    return wasOpen;
  }

  recordFailure(providerId: string): boolean {
    if (!this.enabled) return false;
    const entry = this.getOrCreate(providerId);
    return STATE_HANDLERS.get(entry.state)!.onFailure(entry, this.ctx);
  }

  getSnapshot(providerId: string): ProviderHealthSnapshot {
    const entry = this.getOrCreate(providerId);
    return {
      providerId,
      state: entry.state,
      consecutiveFailures: entry.consecutiveFailures,
      openedAtMs: entry.openedAtMs,
    };
  }

  reset(providerId?: string): void {
    if (providerId) {
      this.entries.delete(providerId);
      return;
    }
    this.entries.clear();
  }
}

/** Provider routing strategies including Min-Heap adaptive ordering. */
export interface RoutingStrategy<
  TInput = unknown,
  TOutput = unknown,
  TChunk = unknown,
  TConfig = Record<string, unknown>,
> {
  selectProviders(
    providers: readonly ProviderDefinition<TInput, TOutput, TChunk, TConfig>[],
    health: ProviderHealthTracker
  ): ProviderDefinition<TInput, TOutput, TChunk, TConfig>[];
}

export class OrderedRoutingStrategy<
  TInput = unknown,
  TOutput = unknown,
  TChunk = unknown,
  TConfig = Record<string, unknown>,
> implements RoutingStrategy<TInput, TOutput, TChunk, TConfig>
{
  selectProviders(
    providers: readonly ProviderDefinition<TInput, TOutput, TChunk, TConfig>[],
    health: ProviderHealthTracker
  ): ProviderDefinition<TInput, TOutput, TChunk, TConfig>[] {
    return providers.filter((provider) => health.canAttempt(provider.id));
  }
}

interface HeapNode<T> {
  priority: number;
  order: number;
  value: T;
}

class MinHeap<T> {
  private readonly items: HeapNode<T>[] = [];

  push(node: HeapNode<T>): void {
    this.items.push(node);
    this.bubbleUp(this.items.length - 1);
  }

  pop(): HeapNode<T> | undefined {
    if (this.items.length === 0) return undefined;
    const top = this.items[0];
    const last = this.items.pop()!;
    if (this.items.length > 0) {
      this.items[0] = last;
      this.sinkDown(0);
    }
    return top;
  }

  get size(): number {
    return this.items.length;
  }

  private isLess(a: HeapNode<T>, b: HeapNode<T>): boolean {
    return a.priority !== b.priority
      ? a.priority < b.priority
      : a.order < b.order;
  }

  private bubbleUp(idx: number): void {
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (!this.isLess(this.items[idx]!, this.items[parent]!)) break;
      [this.items[idx], this.items[parent]] = [
        this.items[parent]!,
        this.items[idx]!,
      ];
      idx = parent;
    }
  }

  private sinkDown(idx: number): void {
    const n = this.items.length;
    while (true) {
      let smallest = idx;
      const left = 2 * idx + 1;
      const right = 2 * idx + 2;

      if (left < n && this.isLess(this.items[left]!, this.items[smallest]!)) {
        smallest = left;
      }
      if (right < n && this.isLess(this.items[right]!, this.items[smallest]!)) {
        smallest = right;
      }
      if (smallest === idx) break;
      [this.items[idx], this.items[smallest]] = [
        this.items[smallest]!,
        this.items[idx]!,
      ];
      idx = smallest;
    }
  }
}

export class LeastFailuresRoutingStrategy<
  TInput = unknown,
  TOutput = unknown,
  TChunk = unknown,
  TConfig = Record<string, unknown>,
> implements RoutingStrategy<TInput, TOutput, TChunk, TConfig>
{
  selectProviders(
    providers: readonly ProviderDefinition<TInput, TOutput, TChunk, TConfig>[],
    health: ProviderHealthTracker
  ): ProviderDefinition<TInput, TOutput, TChunk, TConfig>[] {
    const heap = new MinHeap<
      ProviderDefinition<TInput, TOutput, TChunk, TConfig>
    >();

    for (let i = 0; i < providers.length; i++) {
      const provider = providers[i]!;
      if (!health.canAttempt(provider.id)) continue;
      const snap = health.getSnapshot(provider.id);
      heap.push({
        priority: snap.consecutiveFailures,
        order: i,
        value: provider,
      });
    }

    const ordered: ProviderDefinition<TInput, TOutput, TChunk, TConfig>[] = [];
    while (heap.size > 0) {
      ordered.push(heap.pop()!.value);
    }
    return ordered;
  }
}

/** Core fallback engine and factory helpers. */
function abortReason(signal?: AbortSignal): Error {
  return signal?.reason instanceof Error
    ? signal.reason
    : new DOMException("Aborted", "AbortError");
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) {
    return Promise.reject(abortReason(signal));
  }

  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortReason(signal));
    };

    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);

    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function validateOptions<TInput, TOutput, TChunk, TConfig>(
  options: FallbackOptions<TInput, TOutput, TChunk, TConfig>
): void {
  if (!options.providers || options.providers.length === 0) {
    throw new ConfigurationError("At least one provider must be configured.");
  }

  const seenIds = new Set<string>();
  for (const provider of options.providers) {
    if (!provider.id.trim()) {
      throw new ConfigurationError("Every provider must have a non-empty id.");
    }
    if (!provider.model.trim()) {
      throw new ConfigurationError(
        `Provider "${provider.id}" must specify a non-empty model.`
      );
    }
    if (seenIds.has(provider.id)) {
      throw new ConfigurationError(`Duplicate provider id "${provider.id}".`);
    }
    seenIds.add(provider.id);

    if (
      provider.timeoutMs !== undefined &&
      (!Number.isFinite(provider.timeoutMs) || provider.timeoutMs <= 0)
    ) {
      throw new ConfigurationError(
        `Provider "${provider.id}" timeoutMs must be a finite number greater than 0.`
      );
    }
    if (
      provider.maxRetries !== undefined &&
      (!Number.isFinite(provider.maxRetries) || provider.maxRetries < 0)
    ) {
      throw new ConfigurationError(
        `Provider "${provider.id}" maxRetries cannot be negative.`
      );
    }
  }

  if (
    options.timeoutMs !== undefined &&
    (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0)
  ) {
    throw new ConfigurationError(
      "timeoutMs must be a finite number greater than 0."
    );
  }
  if (
    options.retry?.maxRetries !== undefined &&
    (!Number.isFinite(options.retry.maxRetries) || options.retry.maxRetries < 0)
  ) {
    throw new ConfigurationError("retry.maxRetries cannot be negative.");
  }
}

export class FallbackEngine<
  TInput,
  TOutput,
  TChunk = unknown,
  TConfig = Record<string, unknown>,
> {
  private readonly providers: ProviderDefinition<
    TInput,
    TOutput,
    TChunk,
    TConfig
  >[];
  private readonly defaultTimeoutMs: number;
  private readonly defaultMaxRetries: number;
  private readonly classifyError: (error: unknown) => ClassifiedError;
  private readonly backoff: BackoffStrategy;
  private readonly router: RoutingStrategy<TInput, TOutput, TChunk, TConfig>;
  private readonly logger?: FallbackLogger;
  private readonly hooks?: FallbackHooks;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly now: () => number;
  readonly health: ProviderHealthTracker;

  constructor(options: FallbackOptions<TInput, TOutput, TChunk, TConfig>) {
    validateOptions(options);

    this.providers = [...options.providers];
    this.defaultTimeoutMs = options.timeoutMs ?? 30_000;
    this.defaultMaxRetries = options.retry?.maxRetries ?? 1;
    this.now = options.now ?? Date.now;
    this.classifyError =
      options.classifyError ?? ((err) => defaultClassifyError(err, this.now()));
    this.backoff =
      options.backoffStrategy ?? new ExponentialBackoffStrategy(options.retry);
    this.router = options.routingStrategy ?? new OrderedRoutingStrategy();
    this.logger = options.logger;
    this.hooks = options.hooks;
    this.sleep = options.sleep ?? defaultSleep;
    this.health = new ProviderHealthTracker(options.health, this.now);
  }

  private createAttemptSignal(
    providerId: string,
    timeoutMs: number,
    externalSignal?: AbortSignal
  ): {
    signal: AbortSignal;
    timeoutPromise: Promise<never>;
    cleanup: () => void;
  } {
    const controller = new AbortController();

    const onExternalAbort = () => {
      controller.abort(externalSignal?.reason);
    };
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort(externalSignal.reason);
      } else {
        externalSignal.addEventListener("abort", onExternalAbort, {
          once: true,
        });
      }
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const timeoutErr = new TimeoutError(providerId, timeoutMs);
        controller.abort(timeoutErr);
        reject(timeoutErr);
      }, timeoutMs);
    });

    const cleanup = () => {
      if (timer !== undefined) clearTimeout(timer);
      externalSignal?.removeEventListener("abort", onExternalAbort);
    };

    return { signal: controller.signal, timeoutPromise, cleanup };
  }

  private recordProviderFailure(providerId: string): void {
    const opened = this.health.recordFailure(providerId);
    if (!opened) return;

    const snap = this.health.getSnapshot(providerId);
    this.logger?.warn?.(
      { providerId, failures: snap.consecutiveFailures },
      "Provider circuit opened"
    );
    this.hooks?.onCircuitOpen?.({
      providerId,
      failures: snap.consecutiveFailures,
    });
  }

  private recordProviderSuccess(providerId: string): void {
    const closed = this.health.recordSuccess(providerId);
    if (!closed) return;

    this.logger?.info?.({ providerId }, "Provider circuit closed");
    this.hooks?.onCircuitClose?.({ providerId });
  }

  getHealthSnapshot(): ProviderHealthSnapshot[] {
    return this.providers.map((p) => this.health.getSnapshot(p.id));
  }

  async execute(
    input: TInput,
    options: ExecuteOptions = {}
  ): Promise<FallbackResult<TOutput>> {
    const overallStart = this.now();
    const idempotent = options.idempotent ?? true;
    const attempts: AttemptRecord[] = [];
    const primaryId = this.providers[0]!.id;
    const candidates = this.router.selectProviders(this.providers, this.health);

    for (let pIndex = 0; pIndex < candidates.length; pIndex++) {
      const provider = candidates[pIndex]!;
      if (!provider.execute) {
        throw new ConfigurationError(
          `Provider "${provider.id}" does not implement execute().`
        );
      }

      const maxRetries = provider.maxRetries ?? this.defaultMaxRetries;
      const timeoutMs = provider.timeoutMs ?? this.defaultTimeoutMs;

      for (let retryIdx = 0; retryIdx <= maxRetries; retryIdx++) {
        if (options.signal?.aborted) {
          throw abortReason(options.signal);
        }

        const attemptNum = retryIdx + 1;
        const attemptStart = this.now();
        this.hooks?.onAttemptStart?.({
          providerId: provider.id,
          model: provider.model,
          attempt: attemptNum,
        });

        const { signal, timeoutPromise, cleanup } = this.createAttemptSignal(
          provider.id,
          timeoutMs,
          options.signal
        );

        try {
          const ctx: ProviderContext<TConfig> = {
            providerId: provider.id,
            model: provider.model,
            attempt: attemptNum,
            signal,
            config: provider.config,
          };

          const data = await Promise.race([
            provider.execute(input, ctx),
            timeoutPromise,
          ]);

          cleanup();
          this.recordProviderSuccess(provider.id);

          attempts.push({
            providerId: provider.id,
            model: provider.model,
            attempt: attemptNum,
            durationMs: this.now() - attemptStart,
            success: true,
          });

          const totalLatencyMs = this.now() - overallStart;
          const fallbackUsed = provider.id !== primaryId;
          this.hooks?.onSuccess?.({
            providerId: provider.id,
            model: provider.model,
            latencyMs: totalLatencyMs,
            fallbackUsed,
          });

          return {
            data,
            providerId: provider.id,
            model: provider.model,
            fallbackUsed,
            latencyMs: totalLatencyMs,
            attempts,
          };
        } catch (error) {
          cleanup();
          const classified = this.classifyError(error);
          const record: AttemptRecord = {
            providerId: provider.id,
            model: provider.model,
            attempt: attemptNum,
            durationMs: this.now() - attemptStart,
            success: false,
            disposition: classified.disposition,
            reason: classified.reason,
            error,
          };
          attempts.push(record);
          this.hooks?.onAttemptError?.(record);

          if (classified.disposition === "fatal") {
            throw error;
          }
          if (!idempotent) {
            throw new NonIdempotentRetryError(provider.id, error);
          }

          this.recordProviderFailure(provider.id);

          if (classified.disposition === "retry" && retryIdx < maxRetries) {
            const delayMs = this.backoff.computeDelayMs(
              retryIdx,
              classified.retryAfterMs
            );
            this.logger?.warn?.(
              {
                providerId: provider.id,
                attempt: attemptNum,
                delayMs,
                reason: classified.reason,
              },
              "Retrying provider after transient failure"
            );
            await this.sleep(delayMs, options.signal);
            continue;
          }

          const nextProvider = candidates[pIndex + 1];
          if (nextProvider) {
            this.hooks?.onFallback?.({
              fromProviderId: provider.id,
              toProviderId: nextProvider.id,
              reason: classified.reason,
            });
            this.logger?.warn?.(
              {
                fromProviderId: provider.id,
                toProviderId: nextProvider.id,
                reason: classified.reason,
              },
              "Switching to fallback provider"
            );
          }
          break;
        }
      }
    }

    throw new AllProvidersFailedError(attempts);
  }

  async *stream(
    input: TInput,
    options: ExecuteOptions = {}
  ): AsyncGenerator<StreamEvent<TChunk>, void, unknown> {
    const idempotent = options.idempotent ?? true;
    const attempts: AttemptRecord[] = [];
    const candidates = this.router.selectProviders(this.providers, this.health);

    for (let pIndex = 0; pIndex < candidates.length; pIndex++) {
      const provider = candidates[pIndex]!;
      if (!provider.stream) {
        throw new ConfigurationError(
          `Provider "${provider.id}" does not implement stream().`
        );
      }

      const maxRetries = provider.maxRetries ?? this.defaultMaxRetries;
      const timeoutMs = provider.timeoutMs ?? this.defaultTimeoutMs;

      for (let retryIdx = 0; retryIdx <= maxRetries; retryIdx++) {
        if (options.signal?.aborted) {
          throw abortReason(options.signal);
        }

        const attemptNum = retryIdx + 1;
        const attemptStart = this.now();
        let chunksEmitted = 0;

        this.hooks?.onAttemptStart?.({
          providerId: provider.id,
          model: provider.model,
          attempt: attemptNum,
        });

        const { signal, timeoutPromise, cleanup } = this.createAttemptSignal(
          provider.id,
          timeoutMs,
          options.signal
        );

        let iterator: AsyncIterator<TChunk> | undefined;
        try {
          const ctx: ProviderContext<TConfig> = {
            providerId: provider.id,
            model: provider.model,
            attempt: attemptNum,
            signal,
            config: provider.config,
          };

          const iterable = await Promise.race([
            Promise.resolve(provider.stream(input, ctx)),
            timeoutPromise,
          ]);
          iterator = iterable[Symbol.asyncIterator]();

          while (true) {
            const nextResult = await Promise.race([
              iterator.next(),
              timeoutPromise,
            ]);
            if (nextResult.done) break;
            chunksEmitted += 1;
            yield {
              chunk: nextResult.value,
              providerId: provider.id,
              model: provider.model,
            };
          }

          this.recordProviderSuccess(provider.id);
          return;
        } catch (error) {
          cleanup();

          if (chunksEmitted > 0) {
            this.recordProviderFailure(provider.id);
            throw new MidStreamError(provider.id, chunksEmitted, error);
          }

          const classified = this.classifyError(error);
          const record: AttemptRecord = {
            providerId: provider.id,
            model: provider.model,
            attempt: attemptNum,
            durationMs: this.now() - attemptStart,
            success: false,
            disposition: classified.disposition,
            reason: classified.reason,
            error,
          };
          attempts.push(record);
          this.hooks?.onAttemptError?.(record);

          if (classified.disposition === "fatal") {
            throw error;
          }
          if (!idempotent) {
            throw new NonIdempotentRetryError(provider.id, error);
          }

          this.recordProviderFailure(provider.id);

          if (classified.disposition === "retry" && retryIdx < maxRetries) {
            const delayMs = this.backoff.computeDelayMs(
              retryIdx,
              classified.retryAfterMs
            );
            await this.sleep(delayMs, options.signal);
            continue;
          }

          const nextProvider = candidates[pIndex + 1];
          if (nextProvider) {
            this.hooks?.onFallback?.({
              fromProviderId: provider.id,
              toProviderId: nextProvider.id,
              reason: classified.reason,
            });
          }
          break;
        } finally {
          cleanup();
          await iterator?.return?.().catch(() => {});
        }
      }
    }

    throw new AllProvidersFailedError(attempts);
  }
}

export function createFallback<
  TInput,
  TOutput,
  TChunk = unknown,
  TConfig = Record<string, unknown>,
>(
  options: FallbackOptions<TInput, TOutput, TChunk, TConfig>
): FallbackEngine<TInput, TOutput, TChunk, TConfig> {
  return new FallbackEngine(options);
}
