# IstmX Interfaces

> Source-first AI engineering implementations, built for developers and AI agents.

**Find → Install → Own → Integrate**

IstmX Interfaces provides reusable, self-contained AI engineering and backend implementations in **TypeScript** and **Python**, paired with **AI Kit** (source code, AI skills, documentation, and MCP tooling).

## Repository Structure

```text
istmx-interfaces/
├── AGENTS.md              # Product vision, architecture, and development principles
├── pnpm-workspace.yaml    # pnpm workspace config (packages/typescript/* and landing)
├── packages/
│   ├── typescript/        # Distributable TypeScript implementations
│   └── python/            # Distributable Python implementations
├── ai-kit/                # AI skills, MCP tools, docs, and agent resources
├── docs/                  # Architecture, concepts, and integration docs
├── examples/              # Runnable TypeScript and Python examples
├── tests/                 # Unit, integration, and regression tests
├── landing/               # Minimal Next.js project landing page
└── scripts/               # Development, testing, and validation utilities
```

## Initial Priorities

1. **Model Provider Fallback** — Standalone provider switching, error classification, retries/backoff, timeouts, health tracking, and streaming.
2. **Rate Limiter** — Storage-independent rate-limiting core (Token Bucket, Fixed/Sliding Window, Leaky Bucket, Concurrency) with in-memory and optional Redis adapters.
