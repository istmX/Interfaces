# IstmX AI Load Balancer (TypeScript)

Modular, source-first load balancer built specifically for AI and agentic applications. Install only the modules you need—core types and execution logic live together in `src/core.ts`, and each specialized capability is a separate file.

## Modules

| Module | File | Use Case |
|---|---|---|
| Core | `src/core.ts` | Multi-key / multi-region / multi-provider pools, `round-robin`, `weighted`, `least-loaded`, `lowest-latency`, `429` cooldown, circuit breaker, and streaming leases |
| Query Router | `src/query-router.ts` | Route simple queries to smaller/cheaper models and shed load from saturated flagship models |
| Sticky Session | `src/sticky.ts` | Pin conversations or agents (`sessionId` / `agentId`) to the same target for prompt-cache locality |
| Budget Aware | `src/budget.ts` | Distribute requests by remaining RPM/TPM headroom across keys or orgs |
| Worker Pool | `src/workers.ts` | Queued, concurrency-capped pools for MCP tools, sandboxes, embeddings, image/voice workers, and vLLM/Ollama nodes |

---

## 1. Core Load Balancer (Multi-Key / Multi-Region / Streaming)

```ts
import { createLoadBalancer, leastLoaded } from "./interfaces/load-balancer/core";

const lb = createLoadBalancer({
  strategy: leastLoaded(),
  defaultCooldownMs: 5_000,
  circuitBreakerThreshold: 3,
  targets: [
    { id: "openai-key-1", weight: 2, maxConcurrency: 20, run: (prompt) => callOpenAI(key1, prompt) },
    { id: "openai-key-2", weight: 1, maxConcurrency: 10, run: (prompt) => callOpenAI(key2, prompt) },
  ],
});

const { output, targetId, latencyMs } = await lb.execute("Summarize this diff");
```

## 2. Query-Complexity & Overflow-to-Small-Model Router

```ts
import { createLoadBalancer, leastLoaded } from "./interfaces/load-balancer/core";
import { createQueryRouter } from "./interfaces/load-balancer/query-router";

const lb = createLoadBalancer({
  strategy: leastLoaded(),
  router: createQueryRouter({
    tiers: {
      small: ["gpt-4o-mini", "gemini-flash"],
      large: ["gpt-4o", "claude-sonnet"],
    },
    classify: (input) => (input.tools?.length || input.messages.length > 6 ? "large" : "small"),
    overflowOrder: ["small"],
  }),
  targets: [
    { id: "gpt-4o-mini", tier: "small", maxConcurrency: 50, run: (req) => callMini(req) },
    { id: "gpt-4o", tier: "large", maxConcurrency: 10, run: (req) => callLarge(req) },
  ],
});
```

## 3. Sticky Session / Prompt-Cache Affinity

```ts
import { createLoadBalancer } from "./interfaces/load-balancer/core";
import { stickySession } from "./interfaces/load-balancer/sticky";

const lb = createLoadBalancer({
  strategy: stickySession(),
  targets: [
    { id: "anthropic-us-east", run: (req) => callAnthropic("us-east", req) },
    { id: "anthropic-us-west", run: (req) => callAnthropic("us-west", req) },
  ],
});

await lb.execute(messages, { sessionId: "agent-thread-42" });
```

## 4. RPM / TPM Budget-Aware Pool

```ts
import { createLoadBalancer } from "./interfaces/load-balancer/core";
import { budgetAware } from "./interfaces/load-balancer/budget";

const lb = createLoadBalancer({
  strategy: budgetAware(),
  extractTokens: (res) => res.usage.totalTokens,
  targets: [
    { id: "org-a", rpmLimit: 500, tpmLimit: 200_000, run: (req) => callOrgA(req) },
    { id: "org-b", rpmLimit: 500, tpmLimit: 200_000, run: (req) => callOrgB(req) },
  ],
});
```

## 5. Concurrency-Capped Worker Pool (MCP Tools / Image / Voice / Local GPU)

```ts
import { createWorkerPool } from "./interfaces/load-balancer/workers";
import { leastLoaded } from "./interfaces/load-balancer/core";

const imageWorkers = createWorkerPool({
  strategy: leastLoaded(),
  maxQueueSize: 50,
  queueTimeoutMs: 15_000,
  targets: [
    { id: "gpu-node-1", maxConcurrency: 2, run: (job) => renderImage("node-1", job) },
    { id: "gpu-node-2", maxConcurrency: 2, run: (job) => renderImage("node-2", job) },
  ],
});

const result = await imageWorkers.run({ prompt: "minimalist architecture" });
```

## Running Tests

```bash
pnpm --filter @istmx/load-balancer test
```
