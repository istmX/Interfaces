import { describe, expect, it, vi } from "vitest";
import {
  AllProvidersFailedError,
  ConfigurationError,
  createFallback,
  parseRetryAfterMs,
} from "../src/fallback-provider";

describe("stress, performance, edge-cases & security", () => {
  it("rejects NaN and Infinity in configuration options", () => {
    expect(() =>
      createFallback({
        timeoutMs: Number.NaN,
        providers: [{ id: "p1", model: "m1", execute: async () => "ok" }],
      })
    ).toThrow(ConfigurationError);

    expect(() =>
      createFallback({
        timeoutMs: Number.POSITIVE_INFINITY,
        providers: [{ id: "p1", model: "m1", execute: async () => "ok" }],
      })
    ).toThrow(ConfigurationError);

    expect(() =>
      createFallback({
        retry: { maxRetries: Number.NaN },
        providers: [{ id: "p1", model: "m1", execute: async () => "ok" }],
      })
    ).toThrow(ConfigurationError);
  });

  it("does not leak raw provider secrets or API keys in AllProvidersFailedError.message", async () => {
    const secret = "AIzaSySecretKeyDoNotLeak12345";
    const engine = createFallback<string, string>({
      sleep: async () => {},
      retry: { maxRetries: 0 },
      providers: [
        {
          id: "gemini",
          model: "gemini-2.5-flash",
          execute: async () => {
            throw Object.assign(new Error(`Upstream error with key=${secret}`), {
              status: 500,
            });
          },
        },
      ],
    });

    try {
      await engine.execute("hi");
      expect.unreachable("Expected AllProvidersFailedError");
    } catch (err) {
      expect(err).toBeInstanceOf(AllProvidersFailedError);
      const message = (err as AllProvidersFailedError).message;
      expect(message).not.toContain(secret);
      expect(message).toContain("gemini#1(server_error_500)");
    }
  });

  it("skips retry when Retry-After exceeds maxDelayMs and ignores malformed/negative values", async () => {
    expect(parseRetryAfterMs("-5")).toBeUndefined();
    expect(parseRetryAfterMs("not-a-date")).toBeUndefined();

    const sleep = vi.fn(async () => {});
    const engine = createFallback<string, string>({
      sleep,
      retry: { maxRetries: 1, maxDelayMs: 2500, jitter: 0 },
      providers: [
        {
          id: "groq",
          model: "qwen/qwen3.8-27b",
          execute: async () => {
            throw Object.assign(new Error("Rate limit"), {
              status: 429,
              headers: { "Retry-After": "999999" },
            });
          },
        },
        {
          id: "backup",
          model: "m2",
          execute: async () => "fallback-ok",
        },
      ],
    });

    const res = await engine.execute("test");
    expect(res.providerId).toBe("backup");
    expect(sleep).not.toHaveBeenCalled();
  });

  it("closes underlying stream iterator cleanly when consumer breaks early", async () => {
    const returnSpy = vi.fn(async () => ({ done: true as const, value: undefined }));

    const engine = createFallback<string, never, string>({
      providers: [
        {
          id: "p1",
          model: "m1",
          stream() {
            return {
              [Symbol.asyncIterator]() {
                let count = 0;
                return {
                  async next() {
                    count += 1;
                    return { done: false, value: `chunk-${count}` };
                  },
                  return: returnSpy,
                };
              },
            };
          },
        },
      ],
    });

    const collected: string[] = [];
    for await (const ev of engine.stream("hello")) {
      collected.push(ev.chunk);
      break;
    }

    expect(collected).toEqual(["chunk-1"]);
    expect(returnSpy).toHaveBeenCalledTimes(1);
  });

  it("fails fast with AllProvidersFailedError when all circuits are open", async () => {
    const exec = vi.fn(async () => {
      throw Object.assign(new Error("Down"), { status: 503 });
    });

    const engine = createFallback<string, string>({
      sleep: async () => {},
      retry: { maxRetries: 0 },
      health: { failureThreshold: 1, cooldownMs: 60_000 },
      providers: [{ id: "p1", model: "m1", execute: exec }],
    });

    await expect(engine.execute("1")).rejects.toBeInstanceOf(
      AllProvidersFailedError
    );
    expect(exec).toHaveBeenCalledTimes(1);

    exec.mockClear();
    await expect(engine.execute("2")).rejects.toBeInstanceOf(
      AllProvidersFailedError
    );
    expect(exec).not.toHaveBeenCalled();
  });

  it("sustains 1,000 concurrent executions with low engine overhead", async () => {
    const engine = createFallback<number, number>({
      providers: [
        {
          id: "fast-mock",
          model: "m1",
          execute: async (n) => n + 1,
        },
      ],
    });

    const start = performance.now();
    const results = await Promise.all(
      Array.from({ length: 1000 }, (_, i) => engine.execute(i))
    );
    const elapsedMs = performance.now() - start;

    expect(results).toHaveLength(1000);
    expect(results[999]?.data).toBe(1000);
    expect(elapsedMs).toBeLessThan(500);
  });
});
