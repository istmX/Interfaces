"""IstmX Interfaces — Universal Rate Limiter (Python).

Source-first, storage-independent implementation designed to live at `interfaces/rate_limiter.py`.
"""

from __future__ import annotations

import asyncio
import inspect
import json
import math
import re
import time
import uuid
from dataclasses import dataclass
from typing import Any, Awaitable, Callable, Literal, Protocol, TypeVar

T = TypeVar("T")

TimeUnit = Literal["second", "minute", "hour", "day"]

_UNIT_MS_MAP: dict[str, float] = {
    "second": 1_000.0,
    "minute": 60_000.0,
    "hour": 3_600_000.0,
    "day": 86_400_000.0,
}

_SUFFIX_MS_MAP: dict[str, float] = {
    "s": 1_000.0,
    "m": 60_000.0,
    "h": 3_600_000.0,
    "d": 86_400_000.0,
}

_WINDOW_RE = re.compile(r"^(\d+(?:\.\d+)?)(s|m|h|d)$")


class RateLimiterConfigError(ValueError):
    """Raised on invalid rate-limiter configuration or keys."""

    code = "RATE_LIMITER_CONFIG_ERROR"


def resolve_window_ms(window: int | float | str) -> float:
    """Converts a numeric ms duration, unit name, or shorthand ('1m', '30s') into ms."""
    if isinstance(window, (int, float)) and not isinstance(window, bool):
        if not math.isfinite(window) or window <= 0:
            raise RateLimiterConfigError("window_ms must be finite and > 0.")
        return float(window)

    if not isinstance(window, str):
        raise RateLimiterConfigError(f"Invalid window type: {type(window).__name__}")

    trimmed = window.strip()
    if trimmed in _UNIT_MS_MAP:
        return _UNIT_MS_MAP[trimmed]

    match = _WINDOW_RE.match(trimmed)
    if not match:
        raise RateLimiterConfigError(f'Invalid window specification "{window}".')

    amount = float(match.group(1))
    suffix = match.group(2)
    ms = amount * _SUFFIX_MS_MAP[suffix]
    if not math.isfinite(ms) or ms <= 0:
        raise RateLimiterConfigError(f'Invalid window duration "{window}".')
    return ms


@dataclass(slots=True)
class RateLimitVerdict:
    """Result returned by rate-limiter consume/enforce calls."""

    allowed: bool
    limit: float
    remaining: float
    reset_at_ms: float
    retry_after_ms: float
    key: str


def to_rate_limit_headers(
    verdict: RateLimitVerdict,
    retry_after_seconds: int | None = None,
) -> dict[str, str]:
    """Formats standard HTTP `X-RateLimit-*` and `Retry-After` headers."""
    headers = {
        "X-RateLimit-Limit": str(int(verdict.limit)),
        "X-RateLimit-Remaining": str(max(0, math.floor(verdict.remaining))),
        "X-RateLimit-Reset": str(math.ceil(verdict.reset_at_ms / 1000.0)),
    }
    if not verdict.allowed:
        sec = retry_after_seconds if retry_after_seconds is not None else max(1, math.ceil(verdict.retry_after_ms / 1000.0))
        headers["Retry-After"] = str(sec)
    return headers


class RateLimitExceededError(Exception):
    """Raised by `enforce()`. Exposes `status=429` and `headers` for FallbackEngine compatibility."""

    code = "RATE_LIMIT_EXCEEDED"
    status = 429

    def __init__(self, verdict: RateLimitVerdict) -> None:
        retry_sec = max(1, math.ceil(verdict.retry_after_ms / 1000.0))
        super().__init__(
            f'Rate limit exceeded for key "{verdict.key}". Retry after {verdict.retry_after_ms}ms.'
        )
        self.retry_after_ms = verdict.retry_after_ms
        self.verdict = verdict
        self.headers = to_rate_limit_headers(verdict, retry_sec)


class RateLimitKey:
    """Helper builders for scoped and composite rate-limit keys."""

    @staticmethod
    def for_user(user_id: str, scope: str = "global") -> str:
        return f"user:{user_id}:{scope}"

    @staticmethod
    def for_api_key(api_key_id: str, scope: str = "global") -> str:
        return f"apikey:{api_key_id}:{scope}"

    @staticmethod
    def for_provider(provider_id: str, model: str | None = None) -> str:
        return f"provider:{provider_id}:{model}" if model else f"provider:{provider_id}"

    @staticmethod
    def composite(parts: dict[str, str | None]) -> str:
        return "|".join(f"{k}:{v}" for k, v in parts.items() if v)


class RateLimitStore(Protocol):
    """Storage adapter contract for Memory, Redis, or custom backends."""

    async def get(self, key: str) -> Any: ...
    async def set(self, key: str, value: Any, ttl_ms: float) -> None: ...
    async def delete(self, key: str) -> None: ...
    async def increment(self, key: str, delta: float, ttl_ms: float) -> float: ...


class MemoryRateLimitStore:
    """Zero-dependency in-memory store with lazy TTL expiration."""

    def __init__(self, now_ms: Callable[[], float] | None = None) -> None:
        self._now = now_ms or (lambda: time.monotonic() * 1000.0)
        self._entries: dict[str, tuple[Any, float]] = {}

    def _get_valid(self, key: str) -> tuple[Any, float] | None:
        entry = self._entries.get(key)
        if entry is None:
            return None
        if self._now() >= entry[1]:
            self._entries.pop(key, None)
            return None
        return entry

    async def get(self, key: str) -> Any:
        entry = self._get_valid(key)
        return entry[0] if entry is not None else None

    async def set(self, key: str, value: Any, ttl_ms: float) -> None:
        self._entries[key] = (value, self._now() + max(1.0, ttl_ms))

    async def delete(self, key: str) -> None:
        self._entries.pop(key, None)

    async def increment(self, key: str, delta: float, ttl_ms: float) -> float:
        existing = self._get_valid(key)
        current = float(existing[0]) if existing is not None and isinstance(existing[0], (int, float)) else 0.0
        nxt = current + delta
        expires = existing[1] if existing is not None else self._now() + max(1.0, ttl_ms)
        self._entries[key] = (nxt, expires)
        return nxt

    def clear(self) -> None:
        self._entries.clear()


class RedisRateLimitStore:
    """Redis-backed `RateLimitStore` compatible with sync or async `redis-py` clients."""

    def __init__(self, client: Any, prefix: str = "istmx:rl:") -> None:
        self._client = client
        self._prefix = prefix

    def _k(self, key: str) -> str:
        return f"{self._prefix}{key}"

    async def _call(self, fn: Callable[..., Any], *args: Any) -> Any:
        res = fn(*args)
        if inspect.isawaitable(res):
            return await res
        return res

    async def get(self, key: str) -> Any:
        raw = await self._call(self._client.get, self._k(key))
        if raw is None:
            return None
        if isinstance(raw, bytes):
            raw = raw.decode("utf-8")
        if isinstance(raw, str):
            try:
                return json.loads(raw)
            except json.JSONDecodeError:
                return raw
        return raw

    async def set(self, key: str, value: Any, ttl_ms: float) -> None:
        ttl = max(1, math.ceil(ttl_ms))
        await self._call(self._client.set, self._k(key), json.dumps(value), px=ttl)

    async def delete(self, key: str) -> None:
        await self._call(self._client.delete, self._k(key))

    async def increment(self, key: str, delta: float, ttl_ms: float) -> float:
        full_key = self._k(key)
        incr_fn = getattr(self._client, "incrbyfloat", None)
        if callable(incr_fn):
            nxt = float(await self._call(incr_fn, full_key, delta))
            pexp = getattr(self._client, "pexpire", None)
            if callable(pexp):
                await self._call(pexp, full_key, max(1, math.ceil(ttl_ms)))
            return nxt

        existing = await self.get(key)
        current = float(existing) if isinstance(existing, (int, float)) else 0.0
        nxt = current + delta
        await self.set(key, nxt, ttl_ms)
        return nxt


class RateLimitAlgorithm(Protocol):
    """Strategy interface implemented by all rate-limiting algorithms."""

    async def consume(
        self,
        store: RateLimitStore,
        key: str,
        cost: float,
        now_ms: float,
    ) -> RateLimitVerdict: ...


class TokenBucketAlgorithm:
    """Token Bucket algorithm supporting bursts and LLM token reconciliation."""

    def __init__(self, *, capacity: float, refill_per_window: float, window: int | float | str) -> None:
        window_ms = resolve_window_ms(window)
        if not math.isfinite(capacity) or capacity <= 0:
            raise RateLimiterConfigError("capacity must be finite and > 0.")
        if not math.isfinite(refill_per_window) or refill_per_window <= 0:
            raise RateLimiterConfigError("refill_per_window must be finite and > 0.")

        self._capacity = float(capacity)
        self._refill_per_ms = float(refill_per_window) / window_ms
        self._ttl_ms = math.ceil(self._capacity / self._refill_per_ms) + window_ms

    async def consume(self, store: RateLimitStore, key: str, cost: float, now_ms: float) -> RateLimitVerdict:
        if not math.isfinite(cost) or cost < 0:
            raise RateLimiterConfigError("cost must be finite and >= 0.")

        skey = f"tb:{key}"
        state = await store.get(skey)
        if not isinstance(state, dict):
            state = {"tokens": self._capacity, "last_refill_ms": now_ms}

        elapsed = max(0.0, now_ms - float(state["last_refill_ms"]))
        refilled = min(self._capacity, float(state["tokens"]) + elapsed * self._refill_per_ms)

        if refilled >= cost:
            remaining = refilled - cost
            await store.set(skey, {"tokens": remaining, "last_refill_ms": now_ms}, self._ttl_ms)
            time_to_full = math.ceil((self._capacity - remaining) / self._refill_per_ms)
            return RateLimitVerdict(
                allowed=True,
                limit=self._capacity,
                remaining=remaining,
                reset_at_ms=now_ms + time_to_full,
                retry_after_ms=0.0,
                key=key,
            )

        await store.set(skey, {"tokens": refilled, "last_refill_ms": now_ms}, self._ttl_ms)
        retry_after = math.ceil((cost - refilled) / self._refill_per_ms)
        return RateLimitVerdict(
            allowed=False,
            limit=self._capacity,
            remaining=refilled,
            reset_at_ms=now_ms + retry_after,
            retry_after_ms=float(retry_after),
            key=key,
        )

    async def reconcile(
        self,
        store: RateLimitStore,
        key: str,
        reserved_cost: float,
        actual_cost: float,
        now_ms: float,
    ) -> None:
        delta = reserved_cost - actual_cost
        if delta == 0:
            return
        skey = f"tb:{key}"
        state = await store.get(skey)
        if not isinstance(state, dict):
            state = {"tokens": self._capacity, "last_refill_ms": now_ms}
        elapsed = max(0.0, now_ms - float(state["last_refill_ms"]))
        refilled = min(self._capacity, float(state["tokens"]) + elapsed * self._refill_per_ms)
        adjusted = max(0.0, min(self._capacity, refilled + delta))
        await store.set(skey, {"tokens": adjusted, "last_refill_ms": now_ms}, self._ttl_ms)


class FixedWindowAlgorithm:
    """Fixed Window algorithm: simple O(1) counter per aligned bucket."""

    def __init__(self, *, limit: float, window: int | float | str) -> None:
        if not math.isfinite(limit) or limit <= 0:
            raise RateLimiterConfigError("limit must be finite and > 0.")
        self._limit = float(limit)
        self._window_ms = resolve_window_ms(window)

    async def consume(self, store: RateLimitStore, key: str, cost: float, now_ms: float) -> RateLimitVerdict:
        if not math.isfinite(cost) or cost < 0:
            raise RateLimiterConfigError("cost must be finite and >= 0.")

        bucket = math.floor(now_ms / self._window_ms)
        reset_at_ms = (bucket + 1) * self._window_ms
        skey = f"fw:{key}:{bucket}"
        raw = await store.get(skey)
        current = float(raw) if isinstance(raw, (int, float)) else 0.0

        if current + cost > self._limit:
            return RateLimitVerdict(
                allowed=False,
                limit=self._limit,
                remaining=max(0.0, self._limit - current),
                reset_at_ms=reset_at_ms,
                retry_after_ms=max(1.0, reset_at_ms - now_ms),
                key=key,
            )

        nxt = await store.increment(skey, cost, reset_at_ms - now_ms)
        return RateLimitVerdict(
            allowed=True,
            limit=self._limit,
            remaining=max(0.0, self._limit - nxt),
            reset_at_ms=reset_at_ms,
            retry_after_ms=0.0,
            key=key,
        )


class SlidingWindowAlgorithm:
    """Weighted Sliding Window algorithm: O(1) rolling approximation."""

    def __init__(self, *, limit: float, window: int | float | str) -> None:
        if not math.isfinite(limit) or limit <= 0:
            raise RateLimiterConfigError("limit must be finite and > 0.")
        self._limit = float(limit)
        self._window_ms = resolve_window_ms(window)

    async def consume(self, store: RateLimitStore, key: str, cost: float, now_ms: float) -> RateLimitVerdict:
        if not math.isfinite(cost) or cost < 0:
            raise RateLimiterConfigError("cost must be finite and >= 0.")

        curr_bucket = math.floor(now_ms / self._window_ms)
        window_start = curr_bucket * self._window_ms
        prev_weight = max(0.0, 1.0 - (now_ms - window_start) / self._window_ms)

        prev_raw = await store.get(f"sw:{key}:{curr_bucket - 1}")
        curr_raw = await store.get(f"sw:{key}:{curr_bucket}")
        prev_count = float(prev_raw) if isinstance(prev_raw, (int, float)) else 0.0
        curr_count = float(curr_raw) if isinstance(curr_raw, (int, float)) else 0.0

        weighted = prev_count * prev_weight + curr_count
        reset_at_ms = window_start + self._window_ms

        if weighted + cost > self._limit:
            retry_after = (
                math.ceil(((weighted + cost - self._limit) / prev_count) * self._window_ms)
                if prev_count > 0 and prev_weight > 0
                else reset_at_ms - now_ms
            )
            return RateLimitVerdict(
                allowed=False,
                limit=self._limit,
                remaining=max(0.0, float(math.floor(self._limit - weighted))),
                reset_at_ms=reset_at_ms,
                retry_after_ms=max(1.0, float(retry_after)),
                key=key,
            )

        await store.increment(f"sw:{key}:{curr_bucket}", cost, self._window_ms * 2.0)
        updated = prev_count * prev_weight + (curr_count + cost)
        return RateLimitVerdict(
            allowed=True,
            limit=self._limit,
            remaining=max(0.0, float(math.floor(self._limit - updated))),
            reset_at_ms=reset_at_ms,
            retry_after_ms=0.0,
            key=key,
        )


class LeakyBucketAlgorithm:
    """Leaky Bucket algorithm smoothing bursts into a constant outflow rate."""

    def __init__(self, *, capacity: float, leak_per_window: float, window: int | float | str) -> None:
        window_ms = resolve_window_ms(window)
        if not math.isfinite(capacity) or capacity <= 0:
            raise RateLimiterConfigError("capacity must be finite and > 0.")
        if not math.isfinite(leak_per_window) or leak_per_window <= 0:
            raise RateLimiterConfigError("leak_per_window must be finite and > 0.")

        self._capacity = float(capacity)
        self._leak_per_ms = float(leak_per_window) / window_ms
        self._ttl_ms = math.ceil(self._capacity / self._leak_per_ms) + window_ms

    async def consume(self, store: RateLimitStore, key: str, cost: float, now_ms: float) -> RateLimitVerdict:
        if not math.isfinite(cost) or cost < 0:
            raise RateLimiterConfigError("cost must be finite and >= 0.")

        skey = f"lb:{key}"
        state = await store.get(skey)
        if not isinstance(state, dict):
            state = {"water": 0.0, "last_leak_ms": now_ms}

        elapsed = max(0.0, now_ms - float(state["last_leak_ms"]))
        leaked = max(0.0, float(state["water"]) - elapsed * self._leak_per_ms)

        if leaked + cost <= self._capacity:
            nxt_water = leaked + cost
            await store.set(skey, {"water": nxt_water, "last_leak_ms": now_ms}, self._ttl_ms)
            drain_ms = math.ceil(nxt_water / self._leak_per_ms)
            return RateLimitVerdict(
                allowed=True,
                limit=self._capacity,
                remaining=max(0.0, self._capacity - nxt_water),
                reset_at_ms=now_ms + drain_ms,
                retry_after_ms=0.0,
                key=key,
            )

        await store.set(skey, {"water": leaked, "last_leak_ms": now_ms}, self._ttl_ms)
        retry_after = math.ceil((leaked + cost - self._capacity) / self._leak_per_ms)
        return RateLimitVerdict(
            allowed=False,
            limit=self._capacity,
            remaining=max(0.0, self._capacity - leaked),
            reset_at_ms=now_ms + retry_after,
            retry_after_ms=float(retry_after),
            key=key,
        )


class _KeyedLock:
    """Per-key asyncio.Lock registry preventing check-then-act races on same-key concurrency."""

    def __init__(self) -> None:
        self._locks: dict[str, asyncio.Lock] = {}

    def get(self, key: str) -> asyncio.Lock:
        lock = self._locks.get(key)
        if lock is None:
            lock = asyncio.Lock()
            self._locks[key] = lock
        return lock


@dataclass(slots=True)
class ConcurrencyLease:
    """Lease returned by `ConcurrencyLimiter.acquire()`."""

    key: str
    lease_id: str
    _release_fn: Callable[[], Awaitable[None]]

    async def release(self) -> None:
        await self._release_fn()


class ConcurrencyLimiter:
    """Concurrency Limiter with lease TTL expiration so crashed callers never leak slots."""

    def __init__(
        self,
        *,
        max_concurrent: int,
        lease_ttl_ms: float = 30_000.0,
        store: RateLimitStore | None = None,
        now_ms: Callable[[], float] | None = None,
    ) -> None:
        if not math.isfinite(max_concurrent) or max_concurrent <= 0:
            raise RateLimiterConfigError("max_concurrent must be finite and > 0.")
        self._max_concurrent = int(max_concurrent)
        self._lease_ttl_ms = lease_ttl_ms
        self._now = now_ms or (lambda: time.monotonic() * 1000.0)
        self._store = store or MemoryRateLimitStore(self._now)
        self._locks = _KeyedLock()

    @staticmethod
    def _prune(leases: dict[str, float], now_ms: float) -> dict[str, float]:
        return {lid: exp for lid, exp in leases.items() if exp > now_ms}

    async def acquire(self, key: str) -> ConcurrencyLease:
        async with self._locks.get(key):
            now_ms = self._now()
            skey = f"conc:{key}"
            raw = await self._store.get(skey)
            existing = dict(raw) if isinstance(raw, dict) else {}
            active = self._prune(existing, now_ms)

            if len(active) >= self._max_concurrent:
                soonest = min(active.values())
                raise RateLimitExceededError(
                    RateLimitVerdict(
                        allowed=False,
                        limit=float(self._max_concurrent),
                        remaining=0.0,
                        reset_at_ms=soonest,
                        retry_after_ms=max(1.0, soonest - now_ms),
                        key=key,
                    )
                )

            lease_id = uuid.uuid4().hex[:10]
            active[lease_id] = now_ms + self._lease_ttl_ms
            await self._store.set(skey, active, self._lease_ttl_ms * 2.0)

            released = False

            async def _release() -> None:
                nonlocal released
                if released:
                    return
                released = True
                async with self._locks.get(key):
                    latest = await self._store.get(skey)
                    data = dict(latest) if isinstance(latest, dict) else {}
                    data.pop(lease_id, None)
                    await self._store.set(
                        skey,
                        self._prune(data, self._now()),
                        self._lease_ttl_ms * 2.0,
                    )

            return ConcurrencyLease(key=key, lease_id=lease_id, _release_fn=_release)

    async def run(self, key: str, fn: Callable[[], Awaitable[T] | T]) -> T:
        lease = await self.acquire(key)
        try:
            res = fn()
            return await res if inspect.isawaitable(res) else res
        finally:
            await lease.release()


class RateLimiter:
    """Universal storage-independent rate limiter."""

    def __init__(
        self,
        *,
        algorithm: RateLimitAlgorithm,
        store: RateLimitStore | None = None,
        cooldown_ms: float = 0.0,
        now_ms: Callable[[], float] | None = None,
    ) -> None:
        self._algorithm = algorithm
        self._now = now_ms or (lambda: time.monotonic() * 1000.0)
        self._store = store or MemoryRateLimitStore(self._now)
        self._cooldown_ms = cooldown_ms
        self._locks = _KeyedLock()

    async def consume(self, key: str, cost: float = 1.0) -> RateLimitVerdict:
        if not key.strip():
            raise RateLimiterConfigError("Rate-limit key must be non-empty.")

        async with self._locks.get(key):
            now_ms = self._now()
            if self._cooldown_ms > 0:
                cd_until = await self._store.get(f"cd:{key}")
                if isinstance(cd_until, (int, float)) and cd_until > now_ms:
                    return RateLimitVerdict(
                        allowed=False,
                        limit=0.0,
                        remaining=0.0,
                        reset_at_ms=float(cd_until),
                        retry_after_ms=float(cd_until) - now_ms,
                        key=key,
                    )

            verdict = await self._algorithm.consume(self._store, key, cost, now_ms)
            if not verdict.allowed and self._cooldown_ms > 0:
                await self._store.set(f"cd:{key}", now_ms + self._cooldown_ms, self._cooldown_ms)
            return verdict

    async def enforce(self, key: str, cost: float = 1.0) -> RateLimitVerdict:
        verdict = await self.consume(key, cost)
        if not verdict.allowed:
            raise RateLimitExceededError(verdict)
        return verdict

    async def reconcile(self, key: str, reserved_cost: float, actual_cost: float) -> None:
        reconcile_fn = getattr(self._algorithm, "reconcile", None)
        if not callable(reconcile_fn):
            return
        async with self._locks.get(key):
            res = reconcile_fn(self._store, key, reserved_cost, actual_cost, self._now())
            if inspect.isawaitable(res):
                await res


def create_rate_limiter(
    *,
    algorithm: RateLimitAlgorithm,
    store: RateLimitStore | None = None,
    cooldown_ms: float = 0.0,
    now_ms: Callable[[], float] | None = None,
) -> RateLimiter:
    """Factory helper creating a configured `RateLimiter`."""
    return RateLimiter(algorithm=algorithm, store=store, cooldown_ms=cooldown_ms, now_ms=now_ms)


def rate_limit(
    *,
    limit: float,
    window: int | float | str,
    algorithm: Literal["sliding-window", "fixed-window", "token-bucket", "leaky-bucket"] = "sliding-window",
    burst_capacity: float | None = None,
    cooldown_ms: float = 0.0,
    store: RateLimitStore | None = None,
    now_ms: Callable[[], float] | None = None,
) -> RateLimiter:
    """Ergonomic 1-call shorthand for creating a universal `RateLimiter`."""
    algo_map: dict[str, Callable[[], RateLimitAlgorithm]] = {
        "sliding-window": lambda: SlidingWindowAlgorithm(limit=limit, window=window),
        "fixed-window": lambda: FixedWindowAlgorithm(limit=limit, window=window),
        "token-bucket": lambda: TokenBucketAlgorithm(
            capacity=burst_capacity if burst_capacity is not None else limit,
            refill_per_window=limit,
            window=window,
        ),
        "leaky-bucket": lambda: LeakyBucketAlgorithm(
            capacity=burst_capacity if burst_capacity is not None else limit,
            leak_per_window=limit,
            window=window,
        ),
    }
    factory = algo_map.get(algorithm)
    if factory is None:
        raise RateLimiterConfigError(f'Unknown algorithm "{algorithm}".')
    return RateLimiter(algorithm=factory(), store=store, cooldown_ms=cooldown_ms, now_ms=now_ms)
