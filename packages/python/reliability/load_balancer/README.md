# IstmX AI Load Balancer (Python)

Modular, source-first load balancer built specifically for AI and agentic applications. Core dataclasses, protocols, and execution logic live together in `src/core.py`, and each specialized capability is an independent file.

## Modules

| Module | File | Use Case |
|---|---|---|
| Core | `src/core.py` | Multi-key / multi-region / multi-provider pools, `round_robin`, `weighted`, `least_loaded`, `lowest_latency`, `429` cooldown, circuit breaker, and streaming leases |
| Query Router | `src/query_router.py` | Route simple queries to smaller/cheaper models and shed load from saturated flagship models |
| Sticky Session | `src/sticky.py` | Pin conversations or agents (`session_id` / `agent_id`) to the same target for prompt-cache locality |
| Budget Aware | `src/budget.py` | Distribute requests by remaining RPM/TPM headroom across keys or orgs |
| Worker Pool | `src/workers.py` | Queued, concurrency-capped pools for MCP tools, sandboxes, embeddings, image/voice workers, and vLLM/Ollama nodes |

## Running Tests

```bash
uv run --directory packages/python/reliability/load_balancer pytest -v
```
