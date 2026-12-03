from __future__ import annotations

import asyncio
import importlib.util
import math
import sys
from pathlib import Path

import pytest

from src import (
    AIQuotaPolicy,
    ConcurrencyLimiter,
    FixedWindowAlgorithm,
    LeakyBucketAlgorithm,
    MemoryRateLimitStore,
    QuotaRule,
    RateLimitExceededError,
    RateLimitKey,
    RateLimiterConfigError,
    RedisRateLimitStore,
    ResolvedUserPlan,
    SlidingWindowAlgorithm,
    TokenBucketAlgorithm,
    create_ai_rate_limiter,
    create_rate_limiter,
    rate_limit,
    resolve_window_ms,
    to_rate_limit_headers,
)


def _load_python_fallback():
    fb_path = (
        Path(__file__).resolve().parents[2]
        / "model_fallback"
        / "src"
        / "fallback_provider.py"
    )
    spec = importlib.util.spec_from_file_location("istmx_fallback_provider", fb_path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules["istmx_fallback_provider"] = mod
    spec.loader.exec_module(mod)
    return mod


class SharedMockRedis:
    def __init__(self) -> None:
        self.kv: dict[str, str] = {}
        self.down = False

    async def get(self, key: str) -> str | None:
        if self.down:
            raise ConnectionError("ECONNREFUSED: Redis down")
        return self.kv.get(key)

    async def set(self, key: str, value: str, px: int | None = None) -> str:
        if self.down:
            raise ConnectionError("ECONNREFUSED: Redis down")
        self.kv[key] = value
        return "OK"

    async def delete(self, key: str) -> int:
        if self.down:
            raise ConnectionError("ECONNREFUSED: Redis down")
        return 1 if self.kv.pop(key, None) is not None else 0

    async def incrbyfloat(self, key: str, delta: float) -> float:
        if self.down:
            raise ConnectionError("ECONNREFUSED: Redis down")
        nxt = float(self.kv.get(key, "0")) + delta
        self.kv[key] = str(nxt)
        return nxt


def test_config_validation_and_keys() -> None:
    with pytest.raises(RateLimiterConfigError):
        resolve_window_ms("bad")
    with pytest.raises(RateLimiterConfigError):
        resolve_window_ms(math.nan)
    with pytest.raises(RateLimiterConfigError):
        FixedWindowAlgorithm(limit=0, window="1m")

    assert RateLimitKey.for_user("u1", "chat") == "user:u1:chat"
    assert RateLimitKey.for_provider("gemini", "gemini-3.5-flash-lite") == "provider:gemini:gemini-3.5-flash-lite"


async def test_all_five_algorithms_and_shorthand() -> None:
    now = 60_000.0
    tb = create_rate_limiter(
        now_ms=lambda: now,
        algorithm=TokenBucketAlgorithm(capacity=100, refill_per_window=60, window="minute"),
    )
    assert (await tb.consume("u1", 80)).allowed is True
    await tb.reconcile("u1", 80, 30)  # refund 50 -> 70 left
    assert (await tb.consume("u1", 60)).allowed is True
    assert (await tb.consume("u1", 20)).allowed is False

    fw = rate_limit(limit=2, window="1m", algorithm="fixed-window", now_ms=lambda: now)
    assert (await fw.consume("k")).allowed is True
    assert (await fw.consume("k")).allowed is True
    denied = await fw.consume("k")
    assert denied.allowed is False
    assert to_rate_limit_headers(denied)["Retry-After"] == "60"

    sw = rate_limit(limit=4, window="1m", algorithm="sliding-window", now_ms=lambda: now)
    for _ in range(4):
        assert (await sw.consume("sw")).allowed is True
    now = 150_000.0  # 30s into bucket 2 -> 0.5 * 4 = 2.0 weighted
    assert (await sw.consume("sw")).allowed is True
    assert (await sw.consume("sw")).allowed is True
    assert (await sw.consume("sw")).allowed is False

    lb = create_rate_limiter(
        now_ms=lambda: now,
        algorithm=LeakyBucketAlgorithm(capacity=3, leak_per_window=1, window="1s"),
    )
    assert (await lb.consume("lb", 2)).allowed is True
    assert (await lb.consume("lb", 1)).allowed is True
    assert (await lb.consume("lb", 1)).allowed is False

    conc = ConcurrencyLimiter(max_concurrent=2, lease_ttl_ms=500, now_ms=lambda: now)
    l1 = await conc.acquire("a1")
    await conc.acquire("a1")
    with pytest.raises(RateLimitExceededError):
        await conc.acquire("a1")
    await l1.release()
    assert await conc.run("a1", lambda: "ok") == "ok"


async def test_distributed_consistency_race_and_redis_recovery() -> None:
    redis = SharedMockRedis()
    instances = [
        create_rate_limiter(
            store=RedisRateLimitStore(redis),
            algorithm=FixedWindowAlgorithm(limit=10, window="1m"),
        )
        for _ in range(3)
    ]

    # Distributed consistency across 3 instances
    dist_allowed = 0
    for i in range(18):
        if (await instances[i % 3].consume("shared:org")).allowed:
            dist_allowed += 1
    assert dist_allowed == 10

    # Race condition: 100 simultaneous requests hitting exact boundary (limit 10)
    race = rate_limit(limit=10, window="1m", algorithm="fixed-window")
    res = await asyncio.gather(*[race.consume("race:key") for _ in range(100)])
    assert sum(1 for r in res if r.allowed) == 10
    assert sum(1 for r in res if not r.allowed) == 90

    # Redis outage & recovery
    redis.down = True
    with pytest.raises(ConnectionError):
        await instances[0].consume("outage:k")
    redis.down = False
    assert (await instances[0].consume("outage:k")).allowed is True


async def test_ai_rate_limiter_plans_caching_modalities_and_guard() -> None:
    now = 1_000.0
    remote_plan = "free"
    api_calls = 0

    async def resolve_plan(user_id: str) -> ResolvedUserPlan:
        nonlocal api_calls
        api_calls += 1
        return ResolvedUserPlan(plan=remote_plan)

    ai_limiter = create_ai_rate_limiter(
        now_ms=lambda: now,
        plan_cache_ttl_ms=5_000,
        resolve_user_plan=resolve_plan,
        plans={
            "free": AIQuotaPolicy(
                requests=QuotaRule(limit=3, window="1m"),
                tokens=QuotaRule(limit=500, window="1d"),
            ),
            "pro": AIQuotaPolicy(
                requests=QuotaRule(limit=20, window="1m"),
                tokens=QuotaRule(limit=10_000, window="1d"),
            ),
        },
    )

    # guard() auto-reconciles actual usage
    out = await ai_limiter.guard(
        lambda: {"data": {"usage": {"total_tokens": 150}}},
        user_id="u1",
        resource="text",
        tokens=400,
    )
    assert out["data"]["usage"]["total_tokens"] == 150
    assert api_calls == 1

    # Remaining 350 -> 300 allowed, 100 denied by tokens
    assert (await ai_limiter.consume(user_id="u1", resource="text", tokens=300)).allowed is True
    denied = await ai_limiter.consume(user_id="u1", resource="text", tokens=100)
    assert denied.allowed is False and denied.denied_by == "tokens"

    # Plan caching: stale while cached, upgraded after TTL expiry
    remote_plan = "pro"
    assert (await ai_limiter.consume(user_id="u1", resource="text", tokens=100)).allowed is False
    now += 5_001.0
    assert (await ai_limiter.consume(user_id="u1", resource="text", tokens=1000)).allowed is True

    # Multi-modality isolation (image vs voice)
    img = await ai_limiter.consume(
        user_id="u2",
        resource="image",
        tokens=2,
        policy_override=AIQuotaPolicy(tokens=QuotaRule(limit=3, window="1d")),
    )
    voice = await ai_limiter.consume(
        user_id="u2",
        resource="voice",
        tokens=120,
        policy_override=AIQuotaPolicy(tokens=QuotaRule(limit=300, window="1d")),
    )
    assert img.allowed is True and img.resource == "image"
    assert voice.allowed is True and voice.resource == "voice"


async def test_integration_with_python_fallback_engine() -> None:
    fb = _load_python_fallback()
    provider_limiter = rate_limit(limit=1, window="1m", algorithm="fixed-window")

    async def gemini_exec(prompt: str, ctx: object) -> str:
        await provider_limiter.enforce(RateLimitKey.for_provider(ctx.provider_id, ctx.model))
        return f"gemini:{prompt}"

    async def groq_exec(prompt: str, ctx: object) -> str:
        return f"groq:{prompt}"

    engine = fb.create_fallback(
        [
            fb.ProviderDefinition(id="gemini", model="gemini-3.5-flash-lite", execute=gemini_exec),
            fb.ProviderDefinition(id="groq", model="qwen/qwen3.8-27b", execute=groq_exec),
        ],
        retry=fb.RetryConfig(max_retries=0),
    )

    r1 = await engine.execute("one")
    assert r1.provider_id == "gemini"

    # 2nd call hits 429 RateLimitExceededError on gemini -> falls back cleanly to groq
    r2 = await engine.execute("two")
    assert r2.provider_id == "groq"
    assert r2.fallback_used is True
    assert r2.attempts[0].reason == "rate_limited_429"
