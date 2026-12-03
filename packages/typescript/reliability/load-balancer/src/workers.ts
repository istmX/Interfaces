import {
  LoadBalancer,
  LoadBalancerConfig,
  LoadBalancerContext,
  LoadBalancerExhaustedError,
  LoadBalancerResult,
  createLoadBalancer,
} from "./core.js";

/**
 * Configuration options for {@link WorkerPoolBalancer}.
 */
export interface WorkerPoolConfig<TInput = unknown, TOutput = unknown, TChunk = unknown>
  extends LoadBalancerConfig<TInput, TOutput, TChunk> {
  /** Maximum number of callers allowed to wait when all workers are saturated (default: 100). */
  maxQueueSize?: number;
  /** Maximum time in ms a queued task waits for a free worker slot (default: 10000). */
  queueTimeoutMs?: number;
}

/**
 * Concurrency-capped worker pool with bounded waiting queue for MCP tools,
 * sandboxes, embedding batches, image/voice workers, and local GPU nodes.
 */
export class WorkerPoolBalancer<TInput = unknown, TOutput = unknown, TChunk = unknown> {
  private readonly lb: LoadBalancer<TInput, TOutput, TChunk>;
  private readonly maxQueueSize: number;
  private readonly queueTimeoutMs: number;
  private readonly waiters: Array<() => void> = [];
  private readonly totalCapacity: number;
  private inFlight = 0;

  constructor(config: WorkerPoolConfig<TInput, TOutput, TChunk>) {
    this.lb = createLoadBalancer(config);
    this.maxQueueSize = config.maxQueueSize ?? 100;
    this.queueTimeoutMs = config.queueTimeoutMs ?? 10_000;
    this.totalCapacity = config.targets.reduce(
      (sum, t) => sum + (t.maxConcurrency ?? Number.POSITIVE_INFINITY),
      0
    );
  }

  /**
   * Executes a job on an available worker, queuing briefly if all workers are busy.
   */
  async run(input: TInput, context?: LoadBalancerContext): Promise<LoadBalancerResult<TOutput>> {
    await this.acquireSlot();
    try {
      return await this.lb.execute(input, context);
    } finally {
      this.releaseSlot();
    }
  }

  /** Returns current worker pool metrics alongside queue depth. */
  getMetrics() {
    return {
      ...this.lb.getMetrics(),
      inFlight: this.inFlight,
      queued: this.waiters.length,
    };
  }

  private async acquireSlot(): Promise<void> {
    if (this.inFlight < this.totalCapacity) {
      this.inFlight += 1;
      return;
    }

    if (this.waiters.length >= this.maxQueueSize) {
      throw new LoadBalancerExhaustedError("Worker pool queue is full.", { status: 429 });
    }

    await new Promise<void>((resolve, reject) => {
      const onGrant = () => {
        clearTimeout(timer);
        this.inFlight += 1;
        resolve();
      };

      const timer = setTimeout(() => {
        const idx = this.waiters.indexOf(onGrant);
        if (idx !== -1) this.waiters.splice(idx, 1);
        reject(
          new LoadBalancerExhaustedError(
            `Timed out waiting ${this.queueTimeoutMs}ms for an available worker.`,
            { status: 503 }
          )
        );
      }, this.queueTimeoutMs);

      this.waiters.push(onGrant);
    });
  }

  private releaseSlot(): void {
    this.inFlight = Math.max(0, this.inFlight - 1);
    const next = this.waiters.shift();
    if (next) next();
  }
}

/** Creates a {@link WorkerPoolBalancer} for concurrency-limited AI worker pools. */
export function createWorkerPool<TInput = unknown, TOutput = unknown, TChunk = unknown>(
  config: WorkerPoolConfig<TInput, TOutput, TChunk>
): WorkerPoolBalancer<TInput, TOutput, TChunk> {
  return new WorkerPoolBalancer(config);
}
