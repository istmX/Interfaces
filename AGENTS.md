# IstmX Interfaces

> Source-first AI engineering implementations, built for developers and AI agents.

## 1. What is IstmX Interfaces?

IstmX Interfaces is an AI engineering ecosystem providing reusable implementations, source code, AI skills, documentation, and MCP tools for building AI-powered applications and backend systems.

The goal is to eliminate repetitive engineering work.

Developers should not have to repeatedly implement the same AI integrations, provider configurations, backend patterns, agent workflows, and infrastructure from scratch.

IstmX Interfaces provides independent implementations that developers can discover, install, inspect, modify, test, and integrate into existing projects.

It is designed for both developers and AI coding agents.

### Core philosophy

**Find → Install → Own → Integrate**

- Find the implementation required for a particular task.
- Install its source code into an existing project.
- Own and modify the implementation.
- Integrate it into the application's existing architecture.

IstmX Interfaces is not intended to become another oversized SDK or hosted black-box platform.

It should provide modular implementations that solve real engineering problems.

## 2. What are Interfaces?

An Interface is a reusable, self-contained implementation of a particular AI engineering or backend capability.

An Interface can contain:

- Source code.
- Required dependencies.
- Configuration and environment variables.
- Type definitions.
- Error handling.
- Tests.
- Usage examples.
- Documentation.
- Integration instructions.

Developers should be able to use an individual Interface without adopting the entire ecosystem.

### Examples of Interfaces

**AI infrastructure**
- Model provider fallback.
- Model routing.
- Rate limiting.
- Token usage limiting.
- Request retries.
- Concurrency management.
- Caching.
- Streaming.

**AI providers**
- Amazon Bedrock.
- OpenAI.
- Anthropic.
- Google Gemini.
- Other supported model providers.

**AI frameworks**
- LangChain.
- LangGraph.
- Other agent frameworks.

**Retrieval and knowledge systems**
- RAG.
- Embedding pipelines.
- Vector search.
- PGVector.
- Qdrant.
- Document processing.

**Backend infrastructure**
- Request validation.
- API implementations.
- Error handling.
- Logging.
- Observability.
- Background processing.
- Authentication integrations.

**Agent infrastructure**
- Agent execution.
- Agent orchestration.
- Tool calling.
- MCP integrations.
- Reusable agent workflows.

These are examples of the intended ecosystem, not a declaration that every implementation already exists.

## 3. AI Kit

AI Kit is a central part of IstmX Interfaces.

It is a collection of resources provided to AI coding agents so they have the necessary source code, knowledge, instructions, documentation, and tools to work with IstmX Interfaces.

AI Kit is not simply another package.

It brings together four major elements.

### A. Source code and implementations

The actual reusable implementations that agents can discover and install.

### B. AI Skills

Agent skills provide structured instructions for understanding and implementing IstmX Interfaces.

They should explain:

- Which implementation to use.
- How to install it.
- Which dependencies are required.
- How to configure it.
- How to integrate it into an existing project.
- How to test the implementation.
- How to troubleshoot problems.

Skills should teach agents how to use the actual implementations, not replace them.

### C. Documentation

Documentation should be available for both developers and AI agents.

It should cover installation, configuration, supported environments, dependencies, limitations, examples, and integration patterns.

### D. MCP

AI Kit will provide MCP capabilities that allow compatible agents to discover and interact with IstmX resources through structured tools.

Potential capabilities:

- Discover Interfaces.
- Search implementations.
- Retrieve documentation.
- Access implementation instructions.
- Discover dependencies.
- Explore integrations.
- Access supported workflows.

### AI Kit composition

**Source Code + AI Skills + Documentation + MCP**

Together, these resources make IstmX Interfaces understandable and usable by both humans and AI agents.

## 4. Shadcn for AI Engineering

IstmX Interfaces follows a source-first distribution philosophy similar to shadcn/ui, adapted for AI engineering and backend development.

Developers should receive actual source code inside their projects instead of being forced to depend on a large monolithic library.

They should be able to:

- Inspect implementations.
- Modify source code.
- Replace providers.
- Change configurations.
- Customize architecture.
- Remove unnecessary functionality.
- Maintain their own code.

The installation experience should be simple and consistent.

Interfaces should integrate into existing projects without requiring developers to migrate their applications.

## 5. Supported Languages and Technologies

The two primary implementation languages are TypeScript and Python.

### TypeScript

Primary ecosystem:
- Node.js.
- Next.js backend environments.
- Existing TypeScript applications.

### Python

Primary ecosystem:
- FastAPI.
- Existing Python backends.
- Python AI applications.
- Agent and orchestration systems.

Both languages should receive first-class consideration.

An implementation should have a clearly documented language and compatibility scope.

### AI ecosystem

Potential integrations include:

- Amazon Bedrock.
- OpenAI.
- Anthropic.
- Google Gemini.
- LangChain.
- LangGraph.
- LangSmith.
- MCP.
- Neon.
- PostgreSQL.
- PGVector.
- Qdrant.
- Redis.
- Other relevant AI providers and infrastructure.

Not every Interface needs every dependency. Dependencies must be selected according to the actual implementation requirements.

## 6. How We Will Build IstmX Interfaces

Development will be implementation-driven and source-first.

The repository will not begin as a root React or Next.js application.

We will first establish independent implementations, test them rigorously, and develop the surrounding AI Kit.

### Development principles

1. Build individual implementations independently.
2. Keep source code understandable and customizable.
3. Avoid unnecessary dependencies.
4. Support TypeScript and Python.
5. Test actual behaviour, not just successful examples.
6. Include documentation with implementations.
7. Make resources discoverable by AI agents.
8. Keep the architecture modular.
9. Heavy internals, clean declarative usage surface: keep advanced patterns, concurrency guards, and edge-case safety inside the Interface while exposing a concise, declarative public API with sensible defaults—compact enough to stay effortless (e.g. `createFallback({ providers: [...] })`, `rateLimit({ limit: 60, window: "1m" })`), yet flexible enough for richer configurations without artificial line caps.
10. Balanced, purposeful code: keep implementations clean, well-structured, and properly factored—never bloated with unnecessary abstractions, and never stripped down into fragile toy snippets.
11. Composable interoperability: every Interface must connect naturally with sibling Interfaces (e.g., `RateLimitExceededError` exposes HTTP `status: 429` + `Retry-After` so `FallbackEngine` handles it natively; `AIRateLimiter.guard()` auto-reconciles `usage.totalTokens` from `FallbackEngine` and provider adapters).
12. IstmX-native registry: distribute source-first files via `registry.json` supporting `pnpm`, `npm`, `yarn`, and `bun` for TypeScript and `uv` and `pip` for Python, with zero forced external AI SDK dependencies.
13. Modular design patterns, classes, and interfaces: structure Interfaces into focused, independently installable files backed by explicit TypeScript interfaces / Python Protocols, classes, and standard design patterns (Strategy, Router, Adapter, Pool) so users only copy the modules they need.
14. Docstrings and JSDoc over inline noise: document public classes, interfaces, methods, and functions using JSDoc (`/** ... */`) in TypeScript and docstrings (`"""..."""`) in Python. Never flood code with basic or obvious comments; keep inline comments strictly for non-obvious *why* explanations.

### Testing philosophy

Testing is one of the most important parts of this project.

Every implementation must undergo extensive testing before being considered ready.

Testing should cover:

- Expected functionality.
- Invalid inputs.
- Missing configuration.
- Environment variables.
- Dependency compatibility.
- Error handling.
- Failure scenarios.
- Provider failures.
- Rate limits.
- Retry behaviour.
- Fallback behaviour.
- Concurrency.
- Streaming.
- Integration with existing projects.
- Regression testing.
- Edge cases.

Tests should be reproducible and automated wherever possible.

An implementation should not be considered reliable simply because it works in one successful example.

### Production Reliability Test Matrix

Before any Interface is marked production-ready (in both TypeScript and Python), it must be tested independently and in combination across these 8 core areas:

| Area | Important scenario |
| --- | --- |
| Distributed consistency | Multiple application instances sharing Redis quotas |
| Race conditions | Simultaneous requests reaching the exact quota boundary |
| Reconciliation | Refunds, overages, and duplicate reconciliation calls |
| Provider fallback | Authentication errors, timeouts, `429`s, and malformed responses |
| Streaming | Provider failure halfway through a streamed response |
| Retry safety | Avoid duplicate non-idempotent operations |
| Plan caching | Plan changes, cache expiry, and stale billing information |
| Recovery | Redis outage and provider circuit recovery |

## 7. Initial Development Roadmap

The initial focus is on building the actual Interfaces.

A minimal Next.js hero section will also be created for the project identity, but the website will not become the main development priority.

### Priority 1: Core Interfaces

The first two implementations will be:

#### A. Model Provider Fallback

A reusable implementation that allows an application to switch between configured AI model providers when the primary provider encounters an eligible failure.

Potential functionality:

- Multiple provider configuration.
- Primary and fallback providers.
- Automatic provider switching.
- Timeout handling.
- Configurable retries.
- Exponential backoff.
- Error classification.
- Provider health tracking.
- Model-specific configuration.
- Streaming support.
- Structured response handling.
- Logging and observability.

Important requirements:

- Do not retry permanent errors unnecessarily.
- Distinguish authentication errors from temporary failures.
- Respect provider retry instructions and rate-limit responses.
- Avoid duplicate execution of non-idempotent operations.
- Preserve consistent application-level response handling.
- Support provider-specific capabilities without pretending every provider behaves identically.

The implementation should be independently usable without requiring LangChain or another AI framework.

Optional framework adapters can be added separately.

#### B. Rate Limiter

A reusable implementation for controlling request frequency and resource consumption in AI applications and backend systems.

Potential functionality:

- Requests per second.
- Requests per minute.
- Requests per hour.
- Requests per day.
- Per-user limits.
- Per-API-key limits.
- Per-provider limits.
- Per-model limits.
- Token-based usage limits.
- Concurrent request limits.
- Burst handling.
- Configurable cooldowns.
- Distributed rate limiting.
- Rate-limit response headers.
- Custom error handling.

Potential algorithms:

| Algorithm | Intended use |
|---|---|
| Token Bucket | Controlled traffic bursts |
| Fixed Window | Simple request quotas |
| Sliding Window | More accurate rolling limits |
| Leaky Bucket | Controlled request flow |
| Concurrency Limiter | Maximum simultaneous operations |

Storage options:

- In-memory storage for local and simple deployments.
- Redis for distributed deployments.
- Other storage adapters where appropriate.

The core rate-limiting logic should remain independent of any particular storage provider.

### Priority 2: Additional Interfaces

After the initial implementations, the ecosystem can expand into:

**Provider infrastructure**
- Model provider adapters.
- Provider routing.
- Provider health checks.
- Retry utilities.
- Streaming adapters.
- Structured output handling.
- Embedding integrations.

**AI application infrastructure**
- Prompt management.
- Token usage tracking.
- Cost tracking.
- AI response caching.
- Request validation.
- AI error handling.
- Batch processing.
- Concurrency management.

**Agent infrastructure**
- Agent execution.
- Tool calling.
- Agent memory integrations.
- Workflow orchestration.
- Human-in-the-loop workflows.
- Multi-agent patterns.

**Retrieval infrastructure**
- RAG pipelines.
- Document loaders.
- Chunking utilities.
- Embedding pipelines.
- Vector search.
- Retrieval evaluation.
- Reranking integrations.

**Backend infrastructure**
- API integrations.
- Authentication adapters.
- Background jobs.
- Logging.
- Observability.
- Caching.
- Database integrations.

These are possible development directions, not immediate commitments.

## 8. Technology and Dependency Ecosystem

The following is the planned technology ecosystem to investigate and use where appropriate.

### A. TypeScript dependencies

| Technology | Purpose |
|---|---|
| `@aws-sdk/client-bedrock-runtime` | Amazon Bedrock integration |
| `ai` | Vercel AI SDK primitives |
| `@ai-sdk/amazon-bedrock` | Bedrock provider for AI SDK |
| `@langchain/core` | LangChain core abstractions |
| `@langchain/langgraph` | LangGraph orchestration |
| `@langchain/anthropic` | Anthropic integration |
| `@langchain/openai` | OpenAI integration |
| `@langchain/aws` | AWS integrations |
| `redis` | Redis connectivity |
| `ioredis` | Alternative Redis client |
| `@modelcontextprotocol/sdk` | MCP server/client development |
| `zod` | Runtime schema validation |
| `pino` | Structured logging |
| `vitest` | Testing |
| `tsx` | TypeScript execution |

### B. Python dependencies

| Technology | Purpose |
|---|---|
| `boto3` | Amazon Bedrock and AWS integration |
| `langchain` | LangChain framework |
| `langchain-core` | Core LangChain abstractions |
| `langgraph` | Agent orchestration |
| `langchain-aws` | AWS integrations |
| `langsmith` | Observability and tracing |
| `redis` | Redis connectivity |
| `fastapi` | Backend API integrations |
| `pydantic` | Validation and configuration |
| `mcp` | MCP server/client development |
| `pytest` | Testing |
| `httpx` | HTTP client and testing |

### C. Infrastructure and services

Potential integrations:

- Amazon Bedrock.
- Redis.
- Neon PostgreSQL.
- PostgreSQL.
- PGVector.
- Qdrant.
- LangSmith.
- OpenTelemetry.

### Dependency policy

Dependencies are implementation-specific.

Do not install every technology into every package.

For example:

- A standalone rate limiter should not require LangChain.
- A provider fallback implementation should not require LangGraph.
- A Bedrock integration should use the appropriate AWS SDK or provider adapter.
- A Redis adapter should be optional for implementations that support in-memory operation.
- LangSmith should be optional observability integration.

Prefer native SDKs where they provide the required functionality.

Avoid unnecessary abstractions and dependency duplication.

The exact dependency versions must be verified when each implementation is developed.

## 9. Landing Page

A minimal Next.js landing page will be created early in development.

The initial scope is deliberately small:

- Basic hero section.
- IstmX Interfaces branding.
- Clear product description.
- Primary navigation.
- A link or call to action for the future documentation.

The landing page is not the initial product itself.

The full website, documentation platform, discovery experience, and other pages will be developed later.

The actual implementations remain the primary focus.

## 10. End-Product Architecture

The intended architecture consists of independent implementation packages connected through a shared AI Kit and distribution system.

### Core components

1. **Interfaces:** Independent source-code implementations.
2. **Packages:** Distributable TypeScript and Python implementations.
3. **Scripts:** Development, testing, validation, generation, and distribution tooling.
4. **AI Kit:** Source code, skills, documentation, and MCP.
5. **Skills:** Instructions and capabilities for AI coding agents.
6. **Documentation:** Human-readable and agent-readable technical resources.
7. **MCP:** Structured discovery and access to supported capabilities.
8. **Landing:** The Next.js website.
9. **Tests:** Automated unit, integration, and regression tests.
10. **Examples:** Runnable integration examples.

### Proposed repository structure

```text
istmx-interfaces/
│
├── AGENTS.md
├── README.md
├── LICENSE
├── .gitignore
│
├── packages/
│   ├── typescript/
│   │   ├── core/
│   │   ├── providers/
│   │   ├── reliability/
│   │   ├── agents/
│   │   ├── frameworks/
│   │   └── backend/
│   │
│   ├── python/
│   │   ├── core/
│   │   ├── providers/
│   │   ├── reliability/
│   │   ├── agents/
│   │   ├── frameworks/
│   │   └── backend/
│   │
│   └── shared/
│
├── scripts/
│   ├── development/
│   ├── testing/
│   ├── validation/
│   ├── generation/
│   └── distribution/
│
├── ai-kit/
│   ├── skills/
│   ├── mcp/
│   ├── docs/
│   ├── instructions/
│   └── resources/
│
├── docs/
│   ├── architecture/
│   ├── concepts/
│   ├── integrations/
│   └── standards/
│
├── examples/
│   ├── typescript/
│   └── python/
│
├── tests/
│   ├── typescript/
│   ├── python/
│   └── integration/
│
├── landing/
│   └── (Future Next.js application)
│
└── istmx-ui/
    └── (Optional integration or reference)
```

This is the intended architecture, not a requirement to create every directory immediately.

The root repository must not be initialized as a React application.

The `packages/` directory contains actual distributable implementations.

The `scripts/` directory contains development and automation utilities.

The `ai-kit/` directory contains agent-facing resources.

The `landing/` directory contains the separate Next.js application.

IstmX UI remains a separate product in the wider IstmX ecosystem. Avoid duplicating its code unnecessarily.

## 11. Commercial Philosophy

Commercial usage is permitted across free and paid implementations, subject to the applicable license.

Developers and startups should be able to use IstmX implementations in commercial products.

The ecosystem should not force users to depend on IstmX-hosted infrastructure.

Potential monetization:

- Premium implementations.
- Expanded MCP access.
- Advanced integrations.
- Additional developer tooling.

The free tier should remain genuinely useful.

Pricing and exact licensing terms will be established separately.

## 12. Long-Term Vision

IstmX Interfaces aims to become a dependable source-first ecosystem for AI engineering.

A developer should be able to bring an existing application, discover the functionality they need, install its source code, and integrate it without rebuilding their entire architecture.

An AI coding agent should be able to understand and work with the same ecosystem using AI Skills, documentation, and MCP.

The long-term objective is to make IstmX Interfaces useful in real commercial AI products, not simply provide demonstration code.

**IstmX Interfaces is where reusable AI engineering implementations meet developer ownership and agent-native development.**

---

*This document defines the product vision, development philosophy, initial priorities, technology ecosystem, and intended end-product architecture. Detailed implementation tasks and current development instructions will be maintained separately.*