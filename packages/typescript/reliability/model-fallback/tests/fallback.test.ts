import { describe, expect, it, vi } from "vitest";
import {
  AllProvidersFailedError,
  ConfigurationError,
  ErrorClassifierChain,
  LeastFailuresRoutingStrategy,
  MidStreamError,
  NonIdempotentRetryError,
  TimeoutError,
  createFallback,
  defaultClassifyError,
  parseRetryAfterMs,
} from "../src/index";

function httpError(
  status: number,
  headers?: Record<string, string>,
  message = `HTTP ${status}`
) {
  return Object.assign(new Error(message), { status, headers });
}

describe("model-fallback", () => {
  describe("configuration validation", () => {
    it("rejects empty providers list", () => {
      expect(() => createFallback({ providers: [] })).toThrow(
        ConfigurationError
      );
    });

    it("rejects duplicate provider ids", () => {
      expect(() =>
        createFallback({
          providers: [
            { id: "openai", model: "gpt-4o", execute: async () => "a" },
            { id: "openai", model: "gpt-4o-mini", execute: async () => "b" },
          ],
        })
      ).toThrow(ConfigurationError);
    });

    it("rejects invalid timeout or negative maxRetries", () => {
      expect(() =>
        createFallback({
          timeoutMs: 0,
          providers: [{ id: "p1", model: "m1", execute: async () => "ok" }],
        })
      ).toThrow(ConfigurationError);

      expect(() =>
        createFallback({
          retry: { maxRetries: -1 },
          providers: [{ id: "p1", model: "m1", execute: async () => "ok" }],
        })
      ).toThrow(ConfigurationError);
    });
  });

  describe("execution & fallback", () => {
    it("returns primary response without calling fallback when primary succeeds", async () => {
      const secondaryExec = vi.fn(async () => "secondary");
      const engine = createFallback<string, string>({
        providers: [
          {
            id: "bedrock",
            model: "claude-3-5-sonnet",
            execute: async (prompt, ctx) => `${ctx.model}:${prompt}`,
          },
          { id: "openai", model: "gpt-4o", execute: secondaryExec },
        ],
      });

      const res = await engine.execute("hello");
      expect(res.data).toBe("claude-3-5-sonnet:hello");
      expect(res.providerId).toBe("bedrock");
      expect(res.model).toBe("claude-3-5-sonnet");
      expect(res.fallbackUsed).toBe(false);
      expect(res.attempts).toHaveLength(1);
      expect(secondaryExec).not.toHaveBeenCalled();
    });

    it("retries transient errors and falls back when primary exhausts retries", async () => {
      const sleep = vi.fn(async () => {});
      const primaryExec = vi.fn(async () => {
        throw httpError(503, undefined, "Service Unavailable");
      });
      const secondaryExec = vi.fn(async () => "recovered");

      const onFallback = vi.fn();
      const engine = createFallback<string, string>({
        sleep,
        retry: { maxRetries: 2, baseDelayMs: 100, backoffFactor: 2, jitter: 0 },
        hooks: { onFallback },
        providers: [
          { id: "primary", model: "m1", execute: primaryExec },
          { id: "secondary", model: "m2", execute: secondaryExec },
        ],
      });

      const res = await engine.execute("ping");
      expect(primaryExec).toHaveBeenCalledTimes(3); // 1 initial + 2 retries
      expect(sleep).toHaveBeenNthCalledWith(1, 100, undefined);
      expect(sleep).toHaveBeenNthCalledWith(2, 200, undefined);
      expect(secondaryExec).toHaveBeenCalledTimes(1);
      expect(res.data).toBe("recovered");
      expect(res.providerId).toBe("secondary");
      expect(res.fallbackUsed).toBe(true);
      expect(res.attempts).toHaveLength(4);
      expect(onFallback).toHaveBeenCalledWith({
        fromProviderId: "primary",
        toProviderId: "secondary",
        reason: "server_error_503",
      });
    });

    it("throws AllProvidersFailedError with all attempt records when every provider fails", async () => {
      const engine = createFallback<string, string>({
        sleep: async () => {},
        retry: { maxRetries: 0 },
        providers: [
          {
            id: "p1",
            model: "m1",
            execute: async () => {
              throw httpError(500);
            },
          },
          {
            id: "p2",
            model: "m2",
            execute: async () => {
              throw httpError(502);
            },
          },
        ],
      });

      try {
        await engine.execute("test");
        expect.unreachable("Expected AllProvidersFailedError");
      } catch (err) {
        expect(err).toBeInstanceOf(AllProvidersFailedError);
        const allErr = err as AllProvidersFailedError;
        expect(allErr.cause).toBeUndefined();
        expect(allErr.attempts.map((a) => [a.providerId, a.reason])).toEqual([
          ["p1", "server_error_500"],
          ["p2", "server_error_502"],
        ]);
        expect(allErr.attempts.every((a) => a.error === undefined)).toBe(true);
      }
    });
  });

  describe("error classification & Retry-After", () => {
    it.each([400, 401, 403])(
      "does not retry or fall back on permanent %i error",
      async (status) => {
        const primaryExec = vi.fn(async () => {
          throw httpError(status, undefined, `Permanent ${status}`);
        });
        const secondaryExec = vi.fn(async () => "should-not-run");
        const engine = createFallback<string, string>({
          sleep: async () => {},
          retry: { maxRetries: 3 },
          providers: [
            { id: "primary", model: "m1", execute: primaryExec },
            { id: "secondary", model: "m2", execute: secondaryExec },
          ],
        });

        await expect(engine.execute("hi")).rejects.toThrow(`Permanent ${status}`);
        expect(primaryExec).toHaveBeenCalledTimes(1);
        expect(secondaryExec).not.toHaveBeenCalled();
      }
    );

    it("waits full Retry-After when within maxDelayMs and skips retry when it exceeds maxDelayMs", async () => {
      const sleep = vi.fn(async () => {});
      let calls = 0;

      const engine = createFallback<string, string>({
        sleep,
        retry: { maxRetries: 2, baseDelayMs: 50, maxDelayMs: 5000, jitter: 0 },
        providers: [
          {
            id: "primary",
            model: "m1",
            execute: async () => {
              calls += 1;
              if (calls === 1) throw httpError(429, { "Retry-After": "2" });
              if (calls === 2) throw httpError(429, { "Retry-After": "120" });
              return "unreachable";
            },
          },
          {
            id: "secondary",
            model: "m2",
            execute: async () => "fallback-ok",
          },
        ],
      });

      const res = await engine.execute("rate-limit");
      expect(res.providerId).toBe("secondary");
      expect(res.data).toBe("fallback-ok");
      expect(sleep).toHaveBeenCalledTimes(1);
      expect(sleep).toHaveBeenNthCalledWith(1, 2000, undefined);
    });

    it("parses numeric and HTTP-date Retry-After headers", () => {
      expect(parseRetryAfterMs("3", 1000)).toBe(3000);
      expect(
        parseRetryAfterMs("Thu, 03 Dec 2026 00:00:05 GMT", Date.parse("Thu, 03 Dec 2026 00:00:00 GMT"))
      ).toBe(5000);
      expect(defaultClassifyError(httpError(422)).disposition).toBe("fatal");
    });
  });

  describe("timeouts & idempotency", () => {
    it("aborts a hung provider on timeout and switches to fallback", async () => {
      let aborted = false;
      const engine = createFallback<string, string>({
        timeoutMs: 25,
        retry: { maxRetries: 0 },
        providers: [
          {
            id: "slow",
            model: "m1",
            execute: (_input, ctx) =>
              new Promise((_resolve, reject) => {
                ctx.signal.addEventListener("abort", () => {
                  aborted = true;
                  reject(ctx.signal.reason ?? new TimeoutError("slow", 25));
                });
              }),
          },
          {
            id: "fast",
            model: "m2",
            execute: async () => "fast-ok",
          },
        ],
      });

      const res = await engine.execute("go");
      expect(aborted).toBe(true);
      expect(res.providerId).toBe("fast");
      expect(res.data).toBe("fast-ok");
      expect(res.attempts[0]?.reason).toBe("timeout");
    });

    it("blocks retries and fallback when idempotent is false", async () => {
      const secondaryExec = vi.fn(async () => "duplicate");
      const engine = createFallback<string, string>({
        sleep: async () => {},
        retry: { maxRetries: 2 },
        providers: [
          {
            id: "primary",
            model: "m1",
            execute: async () => {
              throw httpError(503);
            },
          },
          { id: "secondary", model: "m2", execute: secondaryExec },
        ],
      });

      await expect(
        engine.execute("charge-card", { idempotent: false })
      ).rejects.toBeInstanceOf(NonIdempotentRetryError);
      expect(secondaryExec).not.toHaveBeenCalled();
    });
  });

  describe("provider health & circuit breaker", () => {
    it("opens circuit after failureThreshold, skips provider, and recovers after cooldown", async () => {
      let nowMs = 1000;
      let primaryShouldFail = true;

      const primaryExec = vi.fn(async () => {
        if (primaryShouldFail) throw httpError(503);
        return "primary-recovered";
      });
      const secondaryExec = vi.fn(async () => "secondary-ok");
      const onCircuitOpen = vi.fn();
      const onCircuitClose = vi.fn();

      const engine = createFallback<string, string>({
        now: () => nowMs,
        sleep: async () => {},
        retry: { maxRetries: 0 },
        health: { enabled: true, failureThreshold: 2, cooldownMs: 10_000 },
        hooks: { onCircuitOpen, onCircuitClose },
        providers: [
          { id: "primary", model: "m1", execute: primaryExec },
          { id: "secondary", model: "m2", execute: secondaryExec },
        ],
      });

      // Failure 1 -> threshold not reached yet
      await engine.execute("r1");
      expect(engine.getHealthSnapshot()[0]?.state).toBe("closed");

      // Failure 2 -> circuit opens
      await engine.execute("r2");
      expect(engine.getHealthSnapshot()[0]?.state).toBe("open");
      expect(onCircuitOpen).toHaveBeenCalledWith({
        providerId: "primary",
        failures: 2,
      });

      // Request 3 skips primary completely while open
      primaryExec.mockClear();
      const r3 = await engine.execute("r3");
      expect(primaryExec).not.toHaveBeenCalled();
      expect(r3.providerId).toBe("secondary");

      // Advance clock past cooldown -> half-open probe succeeds and closes circuit
      nowMs += 10_001;
      primaryShouldFail = false;
      const r4 = await engine.execute("r4");
      expect(r4.providerId).toBe("primary");
      expect(r4.data).toBe("primary-recovered");
      expect(engine.getHealthSnapshot()[0]?.state).toBe("closed");
      expect(onCircuitClose).toHaveBeenCalledWith({ providerId: "primary" });
    });
  });

  describe("streaming & concurrency", () => {
    it("falls back cleanly when primary fails before yielding any chunk", async () => {
      const engine = createFallback<string, never, string>({
        sleep: async () => {},
        retry: { maxRetries: 0 },
        providers: [
          {
            id: "p1",
            model: "m1",
            async *stream() {
              throw httpError(503);
              yield "never";
            },
          },
          {
            id: "p2",
            model: "m2",
            async *stream() {
              yield "hello ";
              yield "world";
            },
          },
        ],
      });

      const chunks: string[] = [];
      for await (const ev of engine.stream("prompt")) {
        chunks.push(`${ev.providerId}:${ev.chunk}`);
      }
      expect(chunks).toEqual(["p2:hello ", "p2:world"]);
    });

    it("throws MidStreamError without switching providers if failure occurs after chunks are emitted", async () => {
      const secondaryStream = vi.fn(async function* () {
        yield "corrupted";
      });

      const engine = createFallback<string, never, string>({
        sleep: async () => {},
        retry: { maxRetries: 0 },
        providers: [
          {
            id: "p1",
            model: "m1",
            async *stream() {
              yield "partial-";
              throw httpError(503);
            },
          },
          {
            id: "p2",
            model: "m2",
            stream: secondaryStream,
          },
        ],
      });

      const received: string[] = [];
      await expect(async () => {
        for await (const ev of engine.stream("prompt")) {
          received.push(ev.chunk);
        }
      }).rejects.toBeInstanceOf(MidStreamError);

      expect(received).toEqual(["partial-"]);
      expect(secondaryStream).not.toHaveBeenCalled();
    });

    it("handles concurrent executions safely", async () => {
      const engine = createFallback<number, number>({
        providers: [
          {
            id: "p1",
            model: "m1",
            execute: async (n) => n * 2,
          },
        ],
      });

      const results = await Promise.all(
        Array.from({ length: 10 }, (_, i) => engine.execute(i))
      );
      expect(results.map((r) => r.data)).toEqual([
        0, 2, 4, 6, 8, 10, 12, 14, 16, 18,
      ]);
    });
  });

  describe("DSA routing & classifier chain", () => {
    it("prioritizes healthier providers via Min-Heap LeastFailuresRoutingStrategy", async () => {
      const order: string[] = [];
      let failP1 = true;

      const engine = createFallback<string, string>({
        sleep: async () => {},
        retry: { maxRetries: 0 },
        health: { failureThreshold: 5 },
        routingStrategy: new LeastFailuresRoutingStrategy(),
        providers: [
          {
            id: "p1",
            model: "m1",
            execute: async () => {
              order.push("p1");
              if (failP1) throw httpError(503);
              return "from-p1";
            },
          },
          {
            id: "p2",
            model: "m2",
            execute: async () => {
              order.push("p2");
              return "from-p2";
            },
          },
        ],
      });

      // First call: p1 fails (1 failure), falls back to p2 (0 failures)
      await engine.execute("r1");
      // Second call: Min-Heap routes directly to p2 (0 failures < 1 failure)
      order.length = 0;
      const r2 = await engine.execute("r2");
      expect(r2.providerId).toBe("p2");
      expect(order).toEqual(["p2"]);

      failP1 = false;
      expect(failP1).toBe(false);
    });

    it("supports custom ErrorClassifierChain composition", () => {
      const chain = new ErrorClassifierChain([
        {
          classify: (err) =>
            err instanceof Error && err.message.includes("QUOTA_HARD")
              ? { disposition: "fatal", reason: "custom_quota_hard" }
              : undefined,
        },
        {
          classify: (err, nowMs) => defaultClassifyError(err, nowMs),
        },
      ]);

      expect(chain.classify(new Error("QUOTA_HARD"))).toEqual({
        disposition: "fatal",
        reason: "custom_quota_hard",
      });
    });
  });

  describe("review hardening regressions", () => {
    it("allows only one active half-open probe and ignores stale successes when open", async () => {
      let nowMs = 0;
      const engine = createFallback<string, string>({
        now: () => nowMs,
        health: { failureThreshold: 1, cooldownMs: 1000 },
        providers: [{ id: "p1", model: "m1", execute: async () => "ok" }],
      });

      engine.health.recordFailure("p1");
      expect(engine.getHealthSnapshot()[0]?.state).toBe("open");
      expect(engine.health.recordSuccess("p1")).toBe(false);
      expect(engine.getHealthSnapshot()[0]?.state).toBe("open");

      nowMs += 1001;
      const first = engine.health.tryAcquireAttempt("p1");
      const second = engine.health.tryAcquireAttempt("p1");
      expect(first.allowed).toBe(true);
      expect(second.allowed).toBe(false);

      engine.health.releaseProbe("p1", first.generation);
      const third = engine.health.tryAcquireAttempt("p1");
      expect(third.allowed).toBe(true);
    });

    it("skips providers missing execute/stream and throws only if none support the operation", async () => {
      const engine = createFallback<string, string, string>({
        providers: [
          { id: "stream-only", model: "m1", async *stream() { yield "a"; } },
          { id: "exec-only", model: "m2", execute: async () => "exec-ok" },
        ],
      });

      const execRes = await engine.execute("hi");
      expect(execRes.providerId).toBe("exec-only");

      const chunks: string[] = [];
      for await (const ev of engine.stream("hi")) {
        chunks.push(ev.chunk);
      }
      expect(chunks).toEqual(["a"]);

      const noExec = createFallback<string, string, string>({
        providers: [{ id: "s", model: "m1", async *stream() { yield "a"; } }],
      });
      await expect(noExec.execute("hi")).rejects.toBeInstanceOf(ConfigurationError);
    });

    it("does not catch onSuccess hook errors as provider failures", async () => {
      const secondaryExec = vi.fn(async () => "should-not-run");
      const engine = createFallback<string, string>({
        hooks: {
          onSuccess: () => {
            throw new Error("observer_boom");
          },
        },
        providers: [
          { id: "p1", model: "m1", execute: async () => "ok" },
          { id: "p2", model: "m2", execute: secondaryExec },
        ],
      });

      await expect(engine.execute("hi")).rejects.toThrow("observer_boom");
      expect(secondaryExec).not.toHaveBeenCalled();
    });

    it("settles execute immediately on caller abort even if provider ignores ctx.signal", async () => {
      const controller = new AbortController();
      const engine = createFallback<string, string>({
        timeoutMs: 5000,
        providers: [
          {
            id: "unresponsive",
            model: "m1",
            execute: () => new Promise(() => {}),
          },
        ],
      });

      setTimeout(() => controller.abort(new DOMException("Cancelled", "AbortError")), 15);
      await expect(
        engine.execute("hi", { signal: controller.signal })
      ).rejects.toThrow("Cancelled");
    });

    it("rejects timeoutMs beyond 32-bit timer limit", () => {
      expect(() =>
        createFallback({
          timeoutMs: 2_147_483_648,
          providers: [{ id: "p1", model: "m1", execute: async () => "ok" }],
        })
      ).toThrow(ConfigurationError);
    });
  });
});
