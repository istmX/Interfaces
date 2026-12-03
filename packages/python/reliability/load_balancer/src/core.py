from __future__ import annotations

import inspect
import time
from collections.abc import AsyncIterator, Callable, Sequence
from dataclasses import dataclass, field
from typing import Any, Generic, Protocol, TypeVar

TInput = TypeVar("TInput")
TOutput = TypeVar("TOutput")
TChunk = TypeVar("TChunk")

_MINUTE_S = 60.0
_EWMA_ALPHA = 0.3


@dataclass(slots=True)
class LoadBalancerContext:
    """Per-request context passed to strategies, routers, and target executors."""

    session_id: str | None = None
    agent_id: str | None = None
    user_id: str | None = None
    tier: str | None = None
    estimated_tokens: int = 0
    metadata: dict[str, Any] = field(default_factory=dict)


@dataclass(slots=True)
class TargetMetrics:
    """Live health and utilization metrics tracked per target."""

    id: str
    active_requests: int = 0
    total_requests: int = 0
    total_failures: int = 0
    consecutive_failures: int = 0
    ewma_latency_ms: float = 0.0
    cooldown_until: float = 0.0
    circuit_open_until: float = 0.0
    rpm_used: int = 0
    tpm_used: int = 0
    window_reset_at: float = 0.0


@dataclass(slots=True)
class LoadBalancerTarget(Generic[TInput, TOutput, TChunk]):
    """Represents a single AI target (API key, regional deployment, model tier, or worker)."""

    id: str
    run: Callable[..., Any]
    stream: Callable[..., AsyncIterator[TChunk]] | None = None
    tier: str | None = None
    weight: int = 1
    max_concurrency: int | None = None
    rpm_limit: int | None = None
    tpm_limit: int | None = None
    metadata: dict[str, Any] = field(default_factory=dict)


@dataclass(slots=True)
class LoadBalancerResult(Generic[TOutput]):
    """Envelope returned by :meth:`LoadBalancer.execute`."""

    output: TOutput
    target_id: str
    attempts: int
    latency_ms: float


@dataclass(slots=True)
class LoadBalancerSnapshot:
    """Snapshot of load balancer state across all targets."""

    strategy: str
    router: str | None
    targets: list[TargetMetrics]


class RoutingStrategy(Protocol):
    """Strategy protocol for selecting the next target from healthy candidates."""

    @property
    def name(self) -> str: ...

    def select(
        self,
        candidates: Sequence[LoadBalancerTarget[Any, Any, Any]],
        metrics: dict[str, TargetMetrics],
        context: LoadBalancerContext | None = None,
    ) -> LoadBalancerTarget[Any, Any, Any] | None: ...


class QueryRouter(Protocol):
    """Router protocol for filtering or prioritizing targets based on request content."""

    @property
    def name(self) -> str: ...

    def route(
        self,
        input_data: Any,
        targets: Sequence[LoadBalancerTarget[Any, Any, Any]],
        metrics: dict[str, TargetMetrics],
        context: LoadBalancerContext | None = None,
        is_available: Callable[[LoadBalancerTarget[Any, Any, Any]], bool] | None = None,
    ) -> Sequence[LoadBalancerTarget[Any, Any, Any]]: ...


class LoadBalancerExhaustedError(Exception):
    """Error raised when no healthy or available target can serve the request."""

    def __init__(
        self,
        message: str,
        *,
        status: int = 503,
        retry_after_ms: int = 0,
        attempts: int = 0,
        errors: list[tuple[str, Exception]] | None = None,
    ) -> None:
        super().__init__(message)
        self.status = status
        self.retry_after_ms = retry_after_ms
        self.attempts = attempts
        self.errors = errors or []


class RoundRobinStrategy:
    """Distributes requests sequentially across available targets."""

    name = "round-robin"

    def __init__(self) -> None:
        self._cursor = 0

    def select(
        self,
        candidates: Sequence[LoadBalancerTarget[Any, Any, Any]],
        metrics: dict[str, TargetMetrics],
        context: LoadBalancerContext | None = None,
    ) -> LoadBalancerTarget[Any, Any, Any] | None:
        if not candidates:
            return None
        target = candidates[self._cursor % len(candidates)]
        self._cursor += 1
        return target


class WeightedStrategy:
    """Distributes requests proportionally using smooth weighted round-robin."""

    name = "weighted"

    def __init__(self) -> None:
        self._current_weights: dict[str, int] = {}

    def select(
        self,
        candidates: Sequence[LoadBalancerTarget[Any, Any, Any]],
        metrics: dict[str, TargetMetrics],
        context: LoadBalancerContext | None = None,
    ) -> LoadBalancerTarget[Any, Any, Any] | None:
        if not candidates:
            return None

        total_weight = 0
        best: LoadBalancerTarget[Any, Any, Any] | None = None
        best_weight = float("-inf")

        for target in candidates:
            weight = max(1, target.weight)
            total_weight += weight
            next_weight = self._current_weights.get(target.id, 0) + weight
            self._current_weights[target.id] = next_weight
            if next_weight > best_weight:
                best_weight = next_weight
                best = target

        if best is not None:
            self._current_weights[best.id] = int(best_weight) - total_weight
        return best


class LeastLoadedStrategy:
    """Selects the healthy target with the fewest active in-flight requests or streams."""

    name = "least-loaded"

    def select(
        self,
        candidates: Sequence[LoadBalancerTarget[Any, Any, Any]],
        metrics: dict[str, TargetMetrics],
        context: LoadBalancerContext | None = None,
    ) -> LoadBalancerTarget[Any, Any, Any] | None:
        if not candidates:
            return None
        return min(
            candidates,
            key=lambda t: (metrics[t.id].active_requests / max(1, t.weight)),
        )


class LowestLatencyStrategy:
    """Selects the healthy target with the lowest EWMA latency."""

    name = "lowest-latency"

    def select(
        self,
        candidates: Sequence[LoadBalancerTarget[Any, Any, Any]],
        metrics: dict[str, TargetMetrics],
        context: LoadBalancerContext | None = None,
    ) -> LoadBalancerTarget[Any, Any, Any] | None:
        if not candidates:
            return None

        def score(target: LoadBalancerTarget[Any, Any, Any]) -> float:
            m = metrics[target.id]
            latency = m.ewma_latency_ms if m.total_requests > 0 else 0.0
            return latency + m.active_requests * 25.0

        return min(candidates, key=score)


def round_robin() -> RoundRobinStrategy:
    """Creates a round-robin routing strategy."""
    return RoundRobinStrategy()


def weighted() -> WeightedStrategy:
    """Creates a smooth weighted routing strategy."""
    return WeightedStrategy()


def least_loaded() -> LeastLoadedStrategy:
    """Creates a least-loaded routing strategy."""
    return LeastLoadedStrategy()


def lowest_latency() -> LowestLatencyStrategy:
    """Creates a lowest-latency routing strategy."""
    return LowestLatencyStrategy()


class LoadBalancer(Generic[TInput, TOutput, TChunk]):
    """Core AI Load Balancer managing target health, cooldowns, circuit breaking,
    active concurrency leases, and strategy-driven selection."""

    def __init__(
        self,
        *,
        targets: Sequence[LoadBalancerTarget[TInput, TOutput, TChunk]],
        strategy: RoutingStrategy | None = None,
        router: QueryRouter | None = None,
        fallback_on_failure: bool = True,
        max_attempts: int | None = None,
        default_cooldown_ms: int = 5_000,
        circuit_breaker_threshold: int = 3,
        circuit_reset_ms: int = 15_000,
        extract_tokens: Callable[[TOutput], int | None] | None = None,
        on_select: Callable[[str, LoadBalancerContext | None], None] | None = None,
        on_target_failure: Callable[[str, Exception], None] | None = None,
    ) -> None:
        if not targets:
            raise ValueError("LoadBalancer requires at least one target.")

        seen: set[str] = set()
        for target in targets:
            if not target.id:
                raise ValueError("Every LoadBalancerTarget must have a non-empty id.")
            if target.id in seen:
                raise ValueError(f"Duplicate LoadBalancerTarget id: {target.id}")
            seen.add(target.id)

        self._targets = list(targets)
        self._strategy: RoutingStrategy = strategy or LeastLoadedStrategy()
        self._router = router
        self._fallback_on_failure = fallback_on_failure
        self._max_attempts = max(1, max_attempts or len(self._targets))
        self._default_cooldown_ms = default_cooldown_ms
        self._circuit_breaker_threshold = circuit_breaker_threshold
        self._circuit_reset_ms = circuit_reset_ms
        self._extract_tokens = extract_tokens
        self._on_select = on_select
        self._on_target_failure = on_target_failure
        self._metrics: dict[str, TargetMetrics] = {}
        self.reset_metrics()

    async def execute(
        self,
        input_data: TInput,
        context: LoadBalancerContext | None = None,
    ) -> LoadBalancerResult[TOutput]:
        """Routes and executes a single non-streaming request across healthy targets."""
        excluded: set[str] = set()
        errors: list[tuple[str, Exception]] = []
        pool = self._get_routed_pool(input_data, context)

        for attempt in range(1, self._max_attempts + 1):
            target = self._pick_candidate(pool, excluded, context)
            if target is None:
                break

            excluded.add(target.id)
            m = self._acquire(target, context)
            started = time.perf_counter()
            if self._on_select:
                self._on_select(target.id, context)

            try:
                output = await _invoke(target.run, input_data, context)
                latency_ms = max(0.0, (time.perf_counter() - started) * 1000.0)
                used_tokens = (
                    self._extract_tokens(output) if self._extract_tokens else None
                ) or (context.estimated_tokens if context else 0)
                self._record_success(m, latency_ms, used_tokens)
                return LoadBalancerResult(
                    output=output,
                    target_id=target.id,
                    attempts=attempt,
                    latency_ms=latency_ms,
                )
            except Exception as exc:
                self._record_failure(m, exc)
                errors.append((target.id, exc))
                if not self._fallback_on_failure or _is_client_bad_request(exc):
                    raise
            finally:
                m.active_requests = max(0, m.active_requests - 1)

        raise self._build_exhausted_error(errors)

    async def execute_stream(
        self,
        input_data: TInput,
        context: LoadBalancerContext | None = None,
    ) -> AsyncIterator[TChunk]:
        """Routes and executes a streaming request, holding the concurrency lease until completion."""
        excluded: set[str] = set()
        errors: list[tuple[str, Exception]] = []
        pool = [t for t in self._get_routed_pool(input_data, context) if t.stream is not None]

        if not pool:
            raise LoadBalancerExhaustedError("No targets support streaming.", status=503)

        for _ in range(1, self._max_attempts + 1):
            target = self._pick_candidate(pool, excluded, context)
            if target is None or target.stream is None:
                break

            excluded.add(target.id)
            m = self._acquire(target, context)
            started = time.perf_counter()
            if self._on_select:
                self._on_select(target.id, context)
            emitted_any = False

            try:
                stream = _invoke_sync_or_async(target.stream, input_data, context)
                if inspect.isawaitable(stream):
                    stream = await stream
                async for chunk in stream:
                    emitted_any = True
                    yield chunk
                latency_ms = max(0.0, (time.perf_counter() - started) * 1000.0)
                self._record_success(m, latency_ms, context.estimated_tokens if context else 0)
                return
            except Exception as exc:
                self._record_failure(m, exc)
                errors.append((target.id, exc))
                # Do not silently retry mid-stream after chunks have already been delivered.
                if emitted_any or not self._fallback_on_failure or _is_client_bad_request(exc):
                    raise
            finally:
                m.active_requests = max(0, m.active_requests - 1)

        raise self._build_exhausted_error(errors)

    def is_target_available(
        self,
        target: LoadBalancerTarget[Any, Any, Any],
        now: float | None = None,
    ) -> bool:
        """Returns whether a target is healthy and below its concurrency cap."""
        now = time.monotonic() if now is None else now
        m = self._metrics.get(target.id)
        if m is None:
            return False
        if m.cooldown_until > now or m.circuit_open_until > now:
            return False
        if target.max_concurrency is not None and m.active_requests >= target.max_concurrency:
            return False
        return True

    def get_metrics(self) -> LoadBalancerSnapshot:
        """Returns a snapshot of current strategy, router, and per-target metrics."""
        return LoadBalancerSnapshot(
            strategy=self._strategy.name,
            router=self._router.name if self._router else None,
            targets=[
                TargetMetrics(
                    id=m.id,
                    active_requests=m.active_requests,
                    total_requests=m.total_requests,
                    total_failures=m.total_failures,
                    consecutive_failures=m.consecutive_failures,
                    ewma_latency_ms=m.ewma_latency_ms,
                    cooldown_until=m.cooldown_until,
                    circuit_open_until=m.circuit_open_until,
                    rpm_used=m.rpm_used,
                    tpm_used=m.tpm_used,
                    window_reset_at=m.window_reset_at,
                )
                for m in self._metrics.values()
            ],
        )

    def reset_metrics(self) -> None:
        """Resets all tracked metrics, cooldowns, and circuit breakers."""
        now = time.monotonic()
        self._metrics = {
            t.id: TargetMetrics(id=t.id, window_reset_at=now + _MINUTE_S)
            for t in self._targets
        }

    def _get_routed_pool(
        self,
        input_data: TInput,
        context: LoadBalancerContext | None,
    ) -> Sequence[LoadBalancerTarget[TInput, TOutput, TChunk]]:
        if self._router is None:
            return self._targets
        return self._router.route(
            input_data,
            self._targets,
            self._metrics,
            context,
            self.is_target_available,
        )

    def _pick_candidate(
        self,
        pool: Sequence[LoadBalancerTarget[TInput, TOutput, TChunk]],
        excluded: set[str],
        context: LoadBalancerContext | None,
    ) -> LoadBalancerTarget[TInput, TOutput, TChunk] | None:
        now = time.monotonic()
        for m in self._metrics.values():
            if now >= m.window_reset_at:
                m.rpm_used = 0
                m.tpm_used = 0
                m.window_reset_at = now + _MINUTE_S

        candidates = [
            t for t in pool if t.id not in excluded and self.is_target_available(t, now)
        ]
        return self._strategy.select(candidates, self._metrics, context)

    def _acquire(
        self,
        target: LoadBalancerTarget[TInput, TOutput, TChunk],
        context: LoadBalancerContext | None,
    ) -> TargetMetrics:
        m = self._metrics[target.id]
        m.active_requests += 1
        m.total_requests += 1
        m.rpm_used += 1
        if context and context.estimated_tokens > 0:
            m.tpm_used += context.estimated_tokens
        return m

    def _record_success(self, m: TargetMetrics, latency_ms: float, tokens: int) -> None:
        m.consecutive_failures = 0
        m.circuit_open_until = 0.0
        m.cooldown_until = 0.0
        m.ewma_latency_ms = (
            latency_ms
            if m.ewma_latency_ms == 0.0
            else _EWMA_ALPHA * latency_ms + (1.0 - _EWMA_ALPHA) * m.ewma_latency_ms
        )
        if tokens > 0:
            m.tpm_used += tokens

    def _record_failure(self, m: TargetMetrics, exc: Exception) -> None:
        m.total_failures += 1
        m.consecutive_failures += 1
        if self._on_target_failure:
            self._on_target_failure(m.id, exc)

        status = _get_error_status(exc)
        if status == 429:
            retry_after_ms = _get_retry_after_ms(exc) or self._default_cooldown_ms
            m.cooldown_until = time.monotonic() + (retry_after_ms / 1000.0)
            return

        if (
            not _is_client_bad_request(exc)
            and m.consecutive_failures >= self._circuit_breaker_threshold
        ):
            m.circuit_open_until = time.monotonic() + (self._circuit_reset_ms / 1000.0)

    def _build_exhausted_error(
        self,
        errors: list[tuple[str, Exception]],
    ) -> LoadBalancerExhaustedError:
        now = time.monotonic()
        waits = [
            int((max(m.cooldown_until, m.circuit_open_until) - now) * 1000)
            for m in self._metrics.values()
            if max(m.cooldown_until, m.circuit_open_until) > now
        ]
        retry_after_ms = min(waits) if waits else 0
        all_rate_limited = bool(errors) and all(_get_error_status(e) == 429 for _, e in errors)
        return LoadBalancerExhaustedError(
            f"All {len(errors)} attempted load-balancer targets failed."
            if errors
            else "No healthy or available load-balancer targets.",
            status=429 if all_rate_limited else 503,
            retry_after_ms=retry_after_ms,
            attempts=len(errors),
            errors=errors,
        )


def create_load_balancer(
    *,
    targets: Sequence[LoadBalancerTarget[TInput, TOutput, TChunk]],
    strategy: RoutingStrategy | None = None,
    router: QueryRouter | None = None,
    fallback_on_failure: bool = True,
    max_attempts: int | None = None,
    default_cooldown_ms: int = 5_000,
    circuit_breaker_threshold: int = 3,
    circuit_reset_ms: int = 15_000,
    extract_tokens: Callable[[TOutput], int | None] | None = None,
    on_select: Callable[[str, LoadBalancerContext | None], None] | None = None,
    on_target_failure: Callable[[str, Exception], None] | None = None,
) -> LoadBalancer[TInput, TOutput, TChunk]:
    """Creates a configured :class:`LoadBalancer` instance."""
    return LoadBalancer(
        targets=targets,
        strategy=strategy,
        router=router,
        fallback_on_failure=fallback_on_failure,
        max_attempts=max_attempts,
        default_cooldown_ms=default_cooldown_ms,
        circuit_breaker_threshold=circuit_breaker_threshold,
        circuit_reset_ms=circuit_reset_ms,
        extract_tokens=extract_tokens,
        on_select=on_select,
        on_target_failure=on_target_failure,
    )


def _invoke_sync_or_async(
    fn: Callable[..., Any],
    input_data: Any,
    context: LoadBalancerContext | None,
) -> Any:
    sig = inspect.signature(fn)
    params = [
        p
        for p in sig.parameters.values()
        if p.kind in (p.POSITIONAL_ONLY, p.POSITIONAL_OR_KEYWORD, p.VAR_POSITIONAL)
    ]
    return fn(input_data, context) if len(params) >= 2 else fn(input_data)


async def _invoke(
    fn: Callable[..., Any],
    input_data: Any,
    context: LoadBalancerContext | None,
) -> Any:
    result = _invoke_sync_or_async(fn, input_data, context)
    if inspect.isawaitable(result):
        return await result
    return result


def _get_error_status(exc: Exception) -> int | None:
    for attr in ("status", "status_code"):
        val = getattr(exc, attr, None)
        if isinstance(val, int):
            return val
    return None


def _get_retry_after_ms(exc: Exception) -> int | None:
    retry_ms = getattr(exc, "retry_after_ms", None) or getattr(exc, "retryAfterMs", None)
    if isinstance(retry_ms, (int, float)) and retry_ms > 0:
        return int(retry_ms)
    headers = getattr(exc, "headers", None)
    if isinstance(headers, dict):
        raw = headers.get("retry-after") or headers.get("Retry-After")
        if raw is not None:
            try:
                sec = float(raw)
                if sec > 0:
                    return int(sec * 1000)
            except ValueError:
                return None
    return None


def _is_client_bad_request(exc: Exception) -> bool:
    return _get_error_status(exc) in (400, 422)
