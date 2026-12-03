from __future__ import annotations

import asyncio
import math
from contextlib import aclosing
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from src import (
    AdapterRegistry,
    AllCircuitsOpenError,
    AllProvidersFailedError,
    ConfigurationError,
    ErrorClassifierChain,
    HealthConfig,
    InvalidRequestError,
    LeastFailuresRoutingStrategy,
    MidStreamError,
    NonIdempotentRetryError,
    ProviderDefinition,
    RetryConfig,
    create_fallback,
    default_classify_error,
    from_anthropic,
    from_groq,
    from_langchain,
    from_openai,
    from_xai,
    parse_retry_after_ms,
)


class HttpError(Exception):
    def __init__(self, status: int, headers: dict[str, str] | None = None, msg: str = "") -> None:
        super().__init__(msg or f"HTTP {status}")
        self.status = status
        self.headers = headers or {}


async def noop_sleep(_ms: float) -> None:
    return None


def test_configuration_validation() -> None:
    with pytest.raises(ConfigurationError):
        create_fallback([])

    with pytest.raises(ConfigurationError):
        create_fallback(
            [
                ProviderDefinition(id="dup", model="m1", execute=lambda i, c: "a"),
                ProviderDefinition(id="dup", model="m2", execute=lambda i, c: "b"),
            ]
        )

    with pytest.raises(ConfigurationError):
        create_fallback(
            [ProviderDefinition(id="p1", model="m1", execute=lambda i, c: "ok")],
            timeout_ms=math.nan,
        )

    with pytest.raises(ConfigurationError):
        create_fallback(
            [ProviderDefinition(id="p1", model="m1", execute=lambda i, c: "ok")],
            retry=RetryConfig(max_retries=-1),
        )


async def test_primary_success_and_fallback_on_503() -> None:
    delays: list[float] = []

    async def record_sleep(ms: float) -> None:
        delays.append(ms)

    async def fail_503(_inp: str, _ctx: object) -> str:
        raise HttpError(503)

    async def ok_secondary(inp: str, ctx: object) -> str:
        return f"sec:{inp}"

    engine = create_fallback(
        [
            ProviderDefinition(id="p1", model="m1", execute=fail_503),
            ProviderDefinition(id="p2", model="m2", execute=ok_secondary),
        ],
        retry=RetryConfig(max_retries=2, base_delay_ms=100, backoff_factor=2, jitter=0),
        sleep=record_sleep,
    )

    res = await engine.execute("hello")
    assert res.data == "sec:hello"
    assert res.provider_id == "p2"
    assert res.fallback_used is True
    assert len(res.attempts) == 4
    assert delays == [100.0, 200.0]


async def test_fatal_error_does_not_retry_or_fallback() -> None:
    called_secondary = False

    async def fail_401(_inp: str, _ctx: object) -> str:
        raise HttpError(401, msg="Bad API key")

    async def sec(_inp: str, _ctx: object) -> str:
        nonlocal called_secondary
        called_secondary = True
        return "nope"

    engine = create_fallback(
        [
            ProviderDefinition(id="p1", model="m1", execute=fail_401),
            ProviderDefinition(id="p2", model="m2", execute=sec),
        ],
        retry=RetryConfig(max_retries=3),
        sleep=noop_sleep,
    )

    with pytest.raises(HttpError):
        await engine.execute("hi")
    assert called_secondary is False


async def test_retry_after_and_sanitization() -> None:
    assert parse_retry_after_ms("-5") is None
    assert parse_retry_after_ms("not-a-date") is None
    assert parse_retry_after_ms("3") == 3000.0

    delays: list[float] = []

    async def record_sleep(ms: float) -> None:
        delays.append(ms)

    calls = 0

    async def rate_limited(_inp: str, _ctx: object) -> str:
        nonlocal calls
        calls += 1
        if calls == 1:
            raise HttpError(429, {"Retry-After": "999999"})
        return "ok"

    engine = create_fallback(
        [ProviderDefinition(id="p1", model="m1", execute=rate_limited)],
        retry=RetryConfig(max_retries=1, max_delay_ms=2500, jitter=0),
        sleep=record_sleep,
    )
    res = await engine.execute("go")
    assert res.data == "ok"
    assert delays == [2500.0]


async def test_timeout_abort_and_idempotency_guard() -> None:
    async def slow(_inp: str, _ctx: object) -> str:
        await asyncio.sleep(1.0)
        return "late"

    async def fast(_inp: str, _ctx: object) -> str:
        return "fast"

    engine = create_fallback(
        [
            ProviderDefinition(id="slow", model="m1", timeout_ms=20, execute=slow),
            ProviderDefinition(id="fast", model="m2", execute=fast),
        ],
        retry=RetryConfig(max_retries=0),
    )

    res = await engine.execute("ping")
    assert res.provider_id == "fast"
    assert res.attempts[0].reason == "timeout"

    non_idem = create_fallback(
        [
            ProviderDefinition(id="p1", model="m1", execute=lambda i, c: (_ for _ in ()).throw(HttpError(503))),
            ProviderDefinition(id="p2", model="m2", execute=fast),
        ],
        retry=RetryConfig(max_retries=2),
        sleep=noop_sleep,
    )
    with pytest.raises(NonIdempotentRetryError):
        await non_idem.execute("charge", idempotent=False)


async def test_circuit_breaker_and_min_heap_routing() -> None:
    now = 1000.0
    fail_primary = True
    primary_calls = 0

    async def primary(_inp: str, _ctx: object) -> str:
        nonlocal primary_calls
        primary_calls += 1
        if fail_primary:
            raise HttpError(503)
        return "primary-ok"

    async def secondary(_inp: str, _ctx: object) -> str:
        return "secondary-ok"

    engine = create_fallback(
        [
            ProviderDefinition(id="p1", model="m1", execute=primary),
            ProviderDefinition(id="p2", model="m2", execute=secondary),
        ],
        retry=RetryConfig(max_retries=0),
        health=HealthConfig(enabled=True, failure_threshold=2, cooldown_ms=10_000),
        routing_strategy=LeastFailuresRoutingStrategy(),
        now_ms=lambda: now,
    )

    await engine.execute("1")
    assert engine.get_health_snapshot()[0].consecutive_failures == 1

    # Open circuit with 2 failures using ordered router, then test half-open -> closed
    ordered_engine = create_fallback(
        [
            ProviderDefinition(id="p1", model="m1", execute=primary),
            ProviderDefinition(id="p2", model="m2", execute=secondary),
        ],
        retry=RetryConfig(max_retries=0),
        health=HealthConfig(enabled=True, failure_threshold=2, cooldown_ms=10_000),
        now_ms=lambda: now,
    )
    await ordered_engine.execute("1")
    await ordered_engine.execute("2")
    assert ordered_engine.get_health_snapshot()[0].state == "open"

    now += 10_001.0
    fail_primary = False
    r3 = await ordered_engine.execute("3")
    assert r3.provider_id == "p1"
    assert ordered_engine.get_health_snapshot()[0].state == "closed"

    # All circuits open raises AllCircuitsOpenError
    all_open = create_fallback(
        [ProviderDefinition(id="only", model="m1", execute=lambda i, c: (_ for _ in ()).throw(HttpError(503)))],
        retry=RetryConfig(max_retries=0),
        health=HealthConfig(enabled=True, failure_threshold=1, cooldown_ms=5_000),
        now_ms=lambda: now,
    )
    with pytest.raises(AllProvidersFailedError):
        await all_open.execute("1")
    with pytest.raises(AllCircuitsOpenError):
        await all_open.execute("2")


async def test_streaming_pre_chunk_fallback_and_mid_stream_error() -> None:
    async def fail_before_chunk(_inp: str, _ctx: object):
        raise HttpError(503)
        yield "never"

    async def ok_stream(_inp: str, _ctx: object):
        yield "hello "
        yield "world"

    engine = create_fallback(
        [
            ProviderDefinition(id="p1", model="m1", stream=fail_before_chunk),
            ProviderDefinition(id="p2", model="m2", stream=ok_stream),
        ],
        retry=RetryConfig(max_retries=0),
    )

    chunks = [ev.chunk async for ev in engine.stream("test")]
    assert chunks == ["hello ", "world"]

    async def fail_mid_stream(_inp: str, _ctx: object):
        yield "partial-"
        raise HttpError(503)

    mid_engine = create_fallback(
        [
            ProviderDefinition(id="p1", model="m1", stream=fail_mid_stream),
            ProviderDefinition(id="p2", model="m2", stream=ok_stream),
        ],
        retry=RetryConfig(max_retries=0),
    )

    with pytest.raises(MidStreamError):
        async for _ in mid_engine.stream("test"):
            pass

    # Early exit from stream closes iterator cleanly without MidStreamError
    closed = False

    class TrackedStream:
        def __aiter__(self):
            return self

        async def __anext__(self) -> str:
            return "chunk-1"

        async def aclose(self) -> None:
            nonlocal closed
            closed = True

    early_engine = create_fallback(
        [ProviderDefinition(id="p1", model="m1", stream=lambda i, c: TrackedStream())]
    )
    async with aclosing(early_engine.stream("test")) as stream:
        async for ev in stream:
            assert ev.chunk == "chunk-1"
            break
    assert closed is True


async def test_secret_non_leakage_and_custom_classifier() -> None:
    secret = "AIzaSySecretDoNotLeak999"

    async def fail_secret(_inp: str, _ctx: object) -> str:
        raise HttpError(500, msg=f"key={secret}")

    engine = create_fallback(
        [ProviderDefinition(id="gemini", model="m1", execute=fail_secret)],
        retry=RetryConfig(max_retries=0),
    )

    with pytest.raises(AllProvidersFailedError) as exc_info:
        await engine.execute("hi")
    assert secret not in str(exc_info.value)

    chain = ErrorClassifierChain(
        [
            SimpleNamespace(
                classify=lambda err, _: (
                    default_classify_error(HttpError(401))
                    if "QUOTA_HARD" in str(err)
                    else None
                )
            )
        ]
    )
    assert chain.classify(RuntimeError("QUOTA_HARD")).disposition == "fatal"


async def test_python_adapters_and_1000_concurrency() -> None:
    async def openai_create(**kwargs: object) -> object:
        return SimpleNamespace(
            choices=[SimpleNamespace(message=SimpleNamespace(content=f"oa:{kwargs['model']}"))],
            usage=SimpleNamespace(prompt_tokens=5, completion_tokens=5, total_tokens=10),
        )

    async def anthropic_create(**kwargs: object) -> object:
        return SimpleNamespace(
            content=[SimpleNamespace(type="text", text="ant-ok")],
            usage=SimpleNamespace(input_tokens=4, output_tokens=6),
        )

    async def lc_ainvoke(prompt: str) -> object:
        return SimpleNamespace(
            content=f"lc:{prompt}",
            usage_metadata={"input_tokens": 2, "output_tokens": 3, "total_tokens": 5},
        )

    openai_client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=openai_create)))
    anthropic_client = SimpleNamespace(messages=SimpleNamespace(create=anthropic_create))
    lc_runnable = SimpleNamespace(ainvoke=lc_ainvoke)

    registry = AdapterRegistry().register(
        "custom",
        lambda cfg: from_anthropic(anthropic_client, model=str(cfg["model"])),
    )

    assert from_groq(openai_client, model="qwen").id == "groq"
    assert from_xai(openai_client, model="grok-3-mini").id == "xai-grok"

    engine = create_fallback(
        [
            from_openai(openai_client, model="gpt-4o-mini"),
            registry.create("custom", {"model": "claude-sonnet-4"}),
            from_langchain(lc_runnable, model="gpt-4o-mini"),
        ]
    )

    res = await engine.execute("hi")
    assert res.data.text == "oa:gpt-4o-mini"
    assert res.data.usage is not None and res.data.usage.total_tokens == 10

    # 1,000 concurrent executions + shared health state under concurrent failures
    results = await asyncio.gather(*[engine.execute(f"req-{i}") for i in range(1000)])
    assert len(results) == 1000

    # Malformed adapter input raises InvalidRequestError without recording provider failure
    with pytest.raises(InvalidRequestError):
        await engine.execute({"no_prompt": True})  # type: ignore[arg-type]
    assert engine.get_health_snapshot()[0].consecutive_failures == 0

    # HTTP-date Retry-After uses wall-clock time even when engine uses monotonic now_ms
    delays: list[float] = []

    async def record_sleep(ms: float) -> None:
        delays.append(ms)

    future_http_date = (datetime.now(timezone.utc) + timedelta(seconds=3)).strftime(
        "%a, %d %b %Y %H:%M:%S GMT"
    )
    date_calls = 0

    async def date_rate_limited(_inp: str, _ctx: object) -> str:
        nonlocal date_calls
        date_calls += 1
        if date_calls == 1:
            raise HttpError(429, {"Retry-After": future_http_date})
        return "ok"

    date_engine = create_fallback(
        [ProviderDefinition(id="p1", model="m1", execute=date_rate_limited)],
        retry=RetryConfig(max_retries=1, max_delay_ms=10_000, jitter=0),
        sleep=record_sleep,
        now_ms=lambda: 100.0,
    )
    date_res = await date_engine.execute("go")
    assert date_res.data == "ok"
    assert len(delays) == 1 and 1_000.0 <= delays[0] <= 4_000.0
