from __future__ import annotations

import asyncio
import sys
from pathlib import Path

import pytest

from src import (
    LoadBalancerContext,
    LoadBalancerExhaustedError,
    LoadBalancerTarget,
    budget_aware,
    create_load_balancer,
    create_query_router,
    create_worker_pool,
    least_loaded,
    lowest_latency,
    round_robin,
    sticky_session,
    weighted,
)


class _HttpError(Exception):
    def __init__(self, message: str, status: int, retry_after_ms: int | None = None) -> None:
        super().__init__(message)
        self.status = status
        self.retry_after_ms = retry_after_ms


@pytest.mark.asyncio
async def test_core_strategies_round_robin_weighted_least_loaded_and_latency() -> None:
    with pytest.raises(ValueError):
        create_load_balancer(targets=[])

    rr = create_load_balancer(
        strategy=round_robin(),
        targets=[
            LoadBalancerTarget(id="k1", run=lambda _: "k1"),
            LoadBalancerTarget(id="k2", run=lambda _: "k2"),
            LoadBalancerTarget(id="k3", run=lambda _: "k3"),
        ],
    )
    order = [(await rr.execute("ping")).target_id for _ in range(6)]
    assert order == ["k1", "k2", "k3", "k1", "k2", "k3"]

    w = create_load_balancer(
        strategy=weighted(),
        targets=[
            LoadBalancerTarget(id="heavy", weight=3, run=lambda _: "heavy"),
            LoadBalancerTarget(id="light", weight=1, run=lambda _: "light"),
        ],
    )
    counts = {"heavy": 0, "light": 0}
    for _ in range(8):
        counts[(await w.execute("ping")).target_id] += 1
    assert counts == {"heavy": 6, "light": 2}

    active_hits = {"a": 0, "b": 0}

    async def slow_a(_: str) -> str:
        active_hits["a"] += 1
        await asyncio.sleep(0.02)
        return "a"

    async def slow_b(_: str) -> str:
        active_hits["b"] += 1
        await asyncio.sleep(0.02)
        return "b"

    ll = create_load_balancer(
        strategy=least_loaded(),
        targets=[
            LoadBalancerTarget(id="a", run=slow_a),
            LoadBalancerTarget(id="b", run=slow_b),
        ],
    )
    await asyncio.gather(ll.execute("1"), ll.execute("2"), ll.execute("3"), ll.execute("4"))
    assert active_hits == {"a": 2, "b": 2}

    async def slow_node(_: str) -> str:
        await asyncio.sleep(0.03)
        return "slow"

    async def fast_node(_: str) -> str:
        await asyncio.sleep(0.002)
        return "fast"

    lat = create_load_balancer(
        strategy=lowest_latency(),
        targets=[
            LoadBalancerTarget(id="slow", run=slow_node),
            LoadBalancerTarget(id="fast", run=fast_node),
        ],
    )
    await lat.execute("warm-1")
    await lat.execute("warm-2")
    assert (await lat.execute("next")).target_id == "fast"


@pytest.mark.asyncio
async def test_cooldown_circuit_breaker_client_errors_and_streaming() -> None:
    healthy_calls = 0

    def fail_429(_: str) -> str:
        raise _HttpError("429 Too Many Requests", status=429, retry_after_ms=400)

    def fail_503(_: str) -> str:
        raise _HttpError("503 Unavailable", status=503)

    def ok_target(_: str) -> str:
        nonlocal healthy_calls
        healthy_calls += 1
        return "ok"

    lb = create_load_balancer(
        strategy=round_robin(),
        circuit_breaker_threshold=2,
        circuit_reset_ms=500,
        targets=[
            LoadBalancerTarget(id="rate-limited", run=fail_429),
            LoadBalancerTarget(id="flaky", run=fail_503),
            LoadBalancerTarget(id="healthy", run=ok_target),
        ],
    )

    for _ in range(3):
        assert (await lb.execute("req")).output == "ok"
    assert healthy_calls == 3

    metrics = {m.id: m for m in lb.get_metrics().targets}
    assert metrics["rate-limited"].cooldown_until > 0
    assert metrics["flaky"].circuit_open_until > 0

    bad_req_lb = create_load_balancer(
        targets=[
            LoadBalancerTarget(
                id="primary",
                run=lambda _: (_ for _ in ()).throw(_HttpError("400 Bad Request", status=400)),
            ),
            LoadBalancerTarget(id="secondary", run=lambda _: "should-not-run"),
        ]
    )
    with pytest.raises(_HttpError):
        await bad_req_lb.execute("bad")

    async def broken_stream(_: str):
        raise _HttpError("502 Bad Gateway", status=502)
        yield "never"

    async def good_stream(_: str):
        yield "hello "
        assert (
            next(m for m in stream_lb.get_metrics().targets if m.id == "good-stream").active_requests
            == 1
        )
        yield "world"

    stream_lb = create_load_balancer(
        strategy=round_robin(),
        targets=[
            LoadBalancerTarget(id="broken", run=lambda _: "x", stream=broken_stream),
            LoadBalancerTarget(id="good-stream", run=lambda _: "x", stream=good_stream),
        ],
    )
    chunks = [chunk async for chunk in stream_lb.execute_stream("stream")]
    assert "".join(chunks) == "hello world"
    assert (
        next(m for m in stream_lb.get_metrics().targets if m.id == "good-stream").active_requests
        == 0
    )


@pytest.mark.asyncio
async def test_query_router_sticky_budget_and_worker_pool() -> None:
    async def large_call(_: dict) -> str:
        await asyncio.sleep(0.03)
        return "large-ok"

    tier_lb = create_load_balancer(
        strategy=least_loaded(),
        router=create_query_router(
            tiers={"small": ["gpt-4o-mini"], "large": ["gpt-4o"]},
            classify=lambda inp, _ctx: "large" if inp.get("tools") else "small",
            overflow_order=["small"],
        ),
        targets=[
            LoadBalancerTarget(
                id="gpt-4o-mini", tier="small", max_concurrency=10, run=lambda _: "mini-ok"
            ),
            LoadBalancerTarget(id="gpt-4o", tier="large", max_concurrency=1, run=large_call),
        ],
    )

    assert (await tier_lb.execute({"prompt": "hi"})).target_id == "gpt-4o-mini"
    res1, res2 = await asyncio.gather(
        tier_lb.execute({"prompt": "a", "tools": ["search"]}),
        tier_lb.execute({"prompt": "b", "tools": ["search"]}),
    )
    assert res1.target_id == "gpt-4o"
    assert res2.target_id == "gpt-4o-mini"

    sticky_lb = create_load_balancer(
        strategy=sticky_session(),
        targets=[
            LoadBalancerTarget(id="node-1", run=lambda _: "1"),
            LoadBalancerTarget(id="node-2", run=lambda _: "2"),
            LoadBalancerTarget(id="node-3", run=lambda _: "3"),
        ],
    )
    picks = {
        (await sticky_lb.execute("turn", LoadBalancerContext(session_id="agent-alpha"))).target_id
        for _ in range(10)
    }
    assert len(picks) == 1

    budget_lb = create_load_balancer(
        strategy=budget_aware(),
        extract_tokens=lambda res: res["tokens"],
        targets=[
            LoadBalancerTarget(
                id="small-quota",
                rpm_limit=2,
                tpm_limit=1000,
                run=lambda _: {"text": "a", "tokens": 600},
            ),
            LoadBalancerTarget(
                id="large-quota",
                rpm_limit=100,
                tpm_limit=100_000,
                run=lambda _: {"text": "b", "tokens": 600},
            ),
        ],
    )
    first = await budget_lb.execute("q1")
    second = await budget_lb.execute("q2")
    assert {first.target_id, second.target_id} == {"small-quota", "large-quota"}
    assert (await budget_lb.execute("q3")).target_id == "large-quota"

    async def worker_job(val: int) -> int:
        await asyncio.sleep(0.015)
        return val * 2

    pool = create_worker_pool(
        strategy=least_loaded(),
        max_queue_size=10,
        queue_timeout_ms=1000,
        targets=[LoadBalancerTarget(id="worker-1", max_concurrency=1, run=worker_job)],
    )
    pooled = await asyncio.gather(pool.run(1), pool.run(2), pool.run(3))
    assert [r.output for r in pooled] == [2, 4, 6]


@pytest.mark.asyncio
async def test_integration_with_rate_limiter_and_fallback_engine() -> None:
    import importlib.util

    repo_root = Path(__file__).resolve().parents[5]
    rl_dir = repo_root / "packages" / "python" / "reliability" / "rate_limiter" / "src"
    fb_path = repo_root / "packages" / "python" / "reliability" / "model_fallback" / "src" / "fallback_provider.py"

    rl_spec = importlib.util.spec_from_file_location(
        "istmx_rl_pkg",
        rl_dir / "__init__.py",
        submodule_search_locations=[str(rl_dir)],
    )
    assert rl_spec and rl_spec.loader
    rl_pkg = importlib.util.module_from_spec(rl_spec)
    sys.modules["istmx_rl_pkg"] = rl_pkg
    rl_spec.loader.exec_module(rl_pkg)

    fb_spec = importlib.util.spec_from_file_location("istmx_fb_pkg", fb_path)
    assert fb_spec and fb_spec.loader
    fb_pkg = importlib.util.module_from_spec(fb_spec)
    sys.modules["istmx_fb_pkg"] = fb_pkg
    fb_spec.loader.exec_module(fb_pkg)

    limiter = rl_pkg.create_ai_rate_limiter(
        plans={
            "pro": rl_pkg.AIQuotaPolicy(
                requests=rl_pkg.QuotaRule(limit=50, window="1m"),
                tokens=rl_pkg.QuotaRule(limit=50_000, window="1m"),
            )
        },
        resolve_user_plan=lambda _uid: rl_pkg.ResolvedUserPlan(plan="pro"),
    )

    lb = create_load_balancer(
        strategy=least_loaded(),
        extract_tokens=lambda res: res["usage"]["totalTokens"],
        targets=[
            LoadBalancerTarget(
                id="primary-pool",
                run=lambda _: {"text": "primary-ok", "usage": {"totalTokens": 120}},
            )
        ],
    )

    engine = fb_pkg.create_fallback(
        [
            fb_pkg.ProviderDefinition(
                id="lb-primary",
                model="gpt-4o-mini",
                execute=lambda prompt, _ctx: lb.execute(prompt),
            ),
            fb_pkg.ProviderDefinition(
                id="backup-provider",
                model="gemini-flash",
                execute=lambda _prompt, _ctx: {"text": "backup-ok", "usage": {"totalTokens": 80}},
            ),
        ],
        retry=fb_pkg.RetryConfig(max_retries=0),
    )

    async def execute_guarded():
        res = await engine.execute("hello")
        return res.data.output

    result = await limiter.guard(execute_guarded, user_id="u1", tokens=100)
    assert result["text"] == "primary-ok"
