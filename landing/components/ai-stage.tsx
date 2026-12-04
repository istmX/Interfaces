"use client";

import * as React from "react";
import { ViewTransition } from "react";
import { motion } from "motion/react";
import {
  IconBolt,
  IconBrandPython,
  IconBrandTypescript,
  IconCheck,
  IconCopy,
  IconRoute,
  IconScale,
  IconShieldCheck,
} from "@tabler/icons-react";
import { cn } from "@/lib/utils";

type PrimitiveId = "load-balancer" | "query-router" | "rate-limiter" | "fallback";
type LangTab = "ts" | "py";

interface PrimitiveExample {
  id: PrimitiveId;
  label: string;
  tagline: string;
  filenameTs: string;
  filenamePy: string;
  tsCode: string;
  pyCode: string;
  outputLabel: string;
  outputJson: string;
  icon: React.ComponentType<{ className?: string; stroke?: number }>;
}

const EXAMPLES: ReadonlyArray<PrimitiveExample> = [
  {
    id: "load-balancer",
    label: "Load Balancing",
    tagline: "Spread traffic across keys, regions, and models with sticky prompt-cache affinity.",
    filenameTs: "ai/pool.ts",
    filenamePy: "ai/pool.py",
    icon: IconScale,
    tsCode: `import { createLoadBalancer, leastLoaded } from "@/interfaces/load-balancer/core";
import { stickySession } from "@/interfaces/load-balancer/sticky";

export const pool = createLoadBalancer({
  strategy: stickySession(),
  defaultCooldownMs: 5_000,
  targets: [
    { id: "openai-us-east", maxConcurrency: 40, run: (req) => callOpenAI("east", req) },
    { id: "openai-us-west", maxConcurrency: 40, run: (req) => callOpenAI("west", req) },
  ],
});

const res = await pool.execute(prompt, { sessionId: "thread_89f" });`,
    pyCode: `from interfaces.load_balancer.core import LoadBalancerTarget, create_load_balancer
from interfaces.load_balancer.sticky import sticky_session

pool = create_load_balancer(
    strategy=sticky_session(),
    default_cooldown_ms=5_000,
    targets=[
        LoadBalancerTarget(id="openai-us-east", max_concurrency=40, run=call_east),
        LoadBalancerTarget(id="openai-us-west", max_concurrency=40, run=call_west),
    ],
)

res = await pool.execute(prompt, LoadBalancerContext(session_id="thread_89f"))`,
    outputLabel: "Execution Result",
    outputJson: `{
  "targetId": "openai-us-east",
  "attempts": 1,
  "latencyMs": 21.4,
  "cache": "warm (session thread_89f)"
}`,
  },
  {
    id: "query-router",
    label: "Query Routing",
    tagline: "Send simple prompts to fast models and shed saturated flagship traffic automatically.",
    filenameTs: "ai/router.ts",
    filenamePy: "ai/router.py",
    icon: IconRoute,
    tsCode: `import { createLoadBalancer, leastLoaded } from "@/interfaces/load-balancer/core";
import { createQueryRouter } from "@/interfaces/load-balancer/query-router";

export const router = createLoadBalancer({
  strategy: leastLoaded(),
  router: createQueryRouter({
    tiers: { small: ["gpt-4o-mini"], large: ["gpt-4o"] },
    classify: (req) => (req.tools?.length ? "large" : "small"),
    overflowOrder: ["small"],
  }),
  targets: [
    { id: "gpt-4o-mini", tier: "small", maxConcurrency: 80, run: callMini },
    { id: "gpt-4o", tier: "large", maxConcurrency: 15, run: callGpt4o },
  ],
});`,
    pyCode: `from interfaces.load_balancer.core import LoadBalancerTarget, create_load_balancer, least_loaded
from interfaces.load_balancer.query_router import create_query_router

router = create_load_balancer(
    strategy=least_loaded(),
    router=create_query_router(
        tiers={"small": ["gpt-4o-mini"], "large": ["gpt-4o"]},
        classify=lambda req, _ctx: "large" if req.get("tools") else "small",
        overflow_order=["small"],
    ),
    targets=[
        LoadBalancerTarget(id="gpt-4o-mini", tier="small", max_concurrency=80, run=call_mini),
        LoadBalancerTarget(id="gpt-4o", tier="large", max_concurrency=15, run=call_gpt4o),
    ],
)`,
    outputLabel: "Routing Decision",
    outputJson: `{
  "classifiedTier": "small",
  "selectedTarget": "gpt-4o-mini",
  "overflowActive": false,
  "estimatedSavings": "84% vs flagship"
}`,
  },
  {
    id: "rate-limiter",
    label: "Quota Control",
    tagline: "Enforce per-user RPM, TPM, and multi-modal budgets across text, image, and voice.",
    filenameTs: "ai/quotas.ts",
    filenamePy: "ai/quotas.py",
    icon: IconShieldCheck,
    tsCode: `import { createAIRateLimiter, RedisRateLimitStore } from "@/interfaces/rate-limiter";

export const quotas = createAIRateLimiter({
  store: new RedisRateLimitStore({ client: redis }),
  plans: {
    free: { requests: { limit: 20, window: "1m" }, tokens: { limit: 25_000, window: "1d" } },
    pro: { requests: { limit: 120, window: "1m" }, tokens: { limit: 2_000_000, window: "1d" } },
  },
  resolveUserPlan: (userId) => billingApi.getPlan(userId),
});

await quotas.guard({ userId: "usr_42", resource: "text", tokens: 600 }, runModel);`,
    pyCode: `from interfaces.rate_limiter import AIQuotaPolicy, QuotaRule, RedisRateLimitStore, create_ai_rate_limiter

quotas = create_ai_rate_limiter(
    store=RedisRateLimitStore(client=redis),
    plans={
        "free": AIQuotaPolicy(requests=QuotaRule(20, "1m"), tokens=QuotaRule(25_000, "1d")),
        "pro": AIQuotaPolicy(requests=QuotaRule(120, "1m"), tokens=QuotaRule(2_000_000, "1d")),
    },
    resolve_user_plan=lambda uid: billing_api.get_plan(uid),
)

await quotas.guard(run_model, user_id="usr_42", resource="text", tokens=600)`,
    outputLabel: "Quota Reconciliation",
    outputJson: `{
  "allowed": true,
  "plan": "pro",
  "resource": "text",
  "reservedTokens": 600,
  "reconciledTokens": 412
}`,
  },
  {
    id: "fallback",
    label: "Provider Resilience",
    tagline: "Recover automatically from 429s, timeouts, and outages without retrying fatal errors.",
    filenameTs: "ai/resilience.ts",
    filenamePy: "ai/resilience.py",
    icon: IconBolt,
    tsCode: `import { createFallback } from "@/interfaces/model-fallback";

export const ai = createFallback({
  providers: [
    { id: "anthropic", model: "claude-sonnet-4", execute: callAnthropic },
    { id: "openai", model: "gpt-4o", execute: callOpenAI },
  ],
  retry: { maxRetries: 2, baseDelayMs: 250 },
});

const result = await ai.execute({ prompt: "Generate incident summary" });`,
    pyCode: `from interfaces.model_fallback import ProviderDefinition, RetryConfig, create_fallback

ai = create_fallback(
    [
        ProviderDefinition(id="anthropic", model="claude-sonnet-4", execute=call_anthropic),
        ProviderDefinition(id="openai", model="gpt-4o", execute=call_openai),
    ],
    retry=RetryConfig(max_retries=2, base_delay_ms=250),
)

result = await ai.execute("Generate incident summary")`,
    outputLabel: "Resilience Telemetry",
    outputJson: `{
  "providerId": "openai",
  "fallbackUsed": true,
  "attempts": [
    { "provider": "anthropic", "reason": "rate_limited_429" },
    { "provider": "openai", "reason": "ok" }
  ]
}`,
  },
];

export function AIStage() {
  const [selectedId, setSelectedId] = React.useState<PrimitiveId>("load-balancer");
  const [lang, setLang] = React.useState<LangTab>("ts");
  const [copied, setCopied] = React.useState(false);
  const copyTimerRef = React.useRef<number | null>(null);

  const active = EXAMPLES.find((item) => item.id === selectedId) ?? EXAMPLES[0];
  const currentCode = lang === "ts" ? active.tsCode : active.pyCode;
  const currentFilename = lang === "ts" ? active.filenameTs : active.filenamePy;

  const selectExample = (id: PrimitiveId) => {
    React.startTransition(() => {
      setSelectedId(id);
    });
  };

  const selectLang = (next: LangTab) => {
    React.startTransition(() => {
      setLang(next);
    });
  };

  const handleCopyCode = async () => {
    try {
      await navigator.clipboard.writeText(currentCode);
      setCopied(true);
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  return (
    <section id="showcase" className="w-full bg-background px-6 py-20 sm:py-24">
      <div className="mx-auto w-full max-w-5xl">
        <div className="mb-10 text-center">
          <h2 className="font-display text-2xl font-semibold tracking-[-0.015em] text-foreground sm:text-3xl">
            Clean APIs on the surface. Production rigor underneath.
          </h2>
          <p className="mx-auto mt-2.5 max-w-[56ch] text-sm leading-[1.55] text-foreground-muted sm:text-base">
            Install only the modules you need. Every Interface is written in readable
            TypeScript and Python with zero hidden runtime dependencies.
          </p>
        </div>

        {/* Light, Clean Interactive Tabs */}
        <div className="mb-6 flex flex-wrap items-center justify-center gap-2">
          {EXAMPLES.map((item) => {
            const Icon = item.icon;
            const isActive = item.id === selectedId;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => selectExample(item.id)}
                className={cn(
                  "relative flex cursor-pointer items-center gap-2 rounded-full border px-4 py-2 text-xs font-medium transition-colors",
                  isActive
                    ? "border-primary/35 bg-primary/[0.08] text-primary shadow-xs"
                    : "border-border bg-surface text-foreground-muted hover:border-border hover:bg-background hover:text-foreground"
                )}
              >
                <Icon className="h-3.5 w-3.5" stroke={2} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* Light-Surface Code + Output Split Window (Vercel AI SDK / LangChain style) */}
        <ViewTransition>
          <div
            key={`${active.id}-${lang}`}
            className="overflow-hidden rounded-2xl border border-border bg-background shadow-[0_20px_60px_-20px_rgba(8,22,58,0.1)]"
          >
            {/* Window Header */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-surface px-4 py-3 sm:px-5">
              <div className="flex items-center gap-3">
                <span className="font-mono text-xs font-medium text-foreground">
                  {currentFilename}
                </span>
                <span className="hidden text-xs text-foreground-subtle sm:inline">
                  — {active.tagline}
                </span>
              </div>

              <div className="flex items-center gap-2">
                <div
                  role="tablist"
                  aria-label="Language"
                  className="flex items-center gap-1 rounded-full border border-border bg-background p-0.5"
                >
                  {(
                    [
                      { id: "ts", label: "TypeScript", icon: IconBrandTypescript },
                      { id: "py", label: "Python", icon: IconBrandPython },
                    ] as const
                  ).map((tab) => {
                    const Icon = tab.icon;
                    const isActive = lang === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={isActive}
                        onClick={() => selectLang(tab.id)}
                        className={cn(
                          "relative flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-colors",
                          isActive
                            ? "text-foreground"
                            : "text-foreground-muted hover:text-foreground"
                        )}
                      >
                        {isActive && (
                          <motion.span
                            layoutId="stage-lang-pill"
                            transition={{ type: "spring", stiffness: 420, damping: 32 }}
                            className="absolute inset-0 rounded-full bg-surface shadow-xs"
                          />
                        )}
                        <Icon className="relative z-10 h-3.5 w-3.5" stroke={1.9} />
                        <span className="relative z-10">{tab.label}</span>
                      </button>
                    );
                  })}
                </div>

                <button
                  type="button"
                  onClick={handleCopyCode}
                  aria-label="Copy code snippet"
                  className="inline-flex h-7.5 cursor-pointer items-center gap-1.5 rounded-full border border-border bg-background px-3 text-xs font-medium text-foreground-muted transition-colors hover:text-foreground"
                >
                  {copied ? (
                    <>
                      <IconCheck className="h-3.5 w-3.5 text-emerald-600" stroke={2.2} />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <IconCopy className="h-3.5 w-3.5" stroke={1.8} />
                      <span>Copy</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Split Body: Code on Left, Output Telemetry on Right */}
            <div className="grid lg:grid-cols-[1.45fr_0.85fr]">
              <div className="overflow-x-auto border-b border-border bg-background p-5 lg:border-r lg:border-b-0">
                <pre className="font-mono text-[12.5px] leading-[1.65] text-foreground">
                  <code>{currentCode}</code>
                </pre>
              </div>

              <div className="flex flex-col justify-between bg-surface/65 p-5">
                <div>
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-foreground">
                      {active.outputLabel}
                    </span>
                    <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] font-medium text-emerald-700">
                      200 OK
                    </span>
                  </div>
                  <pre className="mt-3 overflow-x-auto rounded-xl border border-border bg-background p-3.5 font-mono text-[12px] leading-relaxed text-foreground-muted">
                    <code>{active.outputJson}</code>
                  </pre>
                </div>

                <div className="mt-4 flex items-center justify-between border-t border-border pt-3 text-[11px] text-foreground-subtle">
                  <span>Zero external SDK lock-in</span>
                  <span className="font-mono text-primary">registry.json</span>
                </div>
              </div>
            </div>
          </div>
        </ViewTransition>
      </div>
    </section>
  );
}
