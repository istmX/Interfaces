"""IstmX Interfaces — Model Provider Fallback (Python).

Source-first, standalone implementation designed to live at `interfaces/fallback_provider.py`.
"""

from __future__ import annotations

import asyncio
import heapq
import inspect
import math
import random
import time
from dataclasses import dataclass, field
from email.utils import parsedate_to_datetime
from typing import (
    Any,
    AsyncGenerator,
    AsyncIterable,
    Awaitable,
    Callable,
    Generic,
    Literal,
    Mapping,
    Protocol,
    Sequence,
    TypeVar,
)

TInput = TypeVar("TInput")
TOutput = TypeVar("TOutput")
TChunk = TypeVar("TChunk")
TConfig = TypeVar("TConfig")

ErrorDisposition = Literal["retry", "fallback", "fatal"]
CircuitState = Literal["closed", "open", "half_open"]


@dataclass(slots=True)
class ClassifiedError:
    """Result of classifying a provider exception."""

    disposition: ErrorDisposition
    reason: str
    retry_after_ms: float | None = None


@dataclass(slots=True)
class ProviderContext(Generic[TConfig]):
    """Execution context passed to each provider handler."""

    provider_id: str
    model: str
    attempt: int
    timeout_s: float
    config: TConfig | None = None


@dataclass(slots=True)
class ProviderDefinition(Generic[TInput, TOutput, TChunk, TConfig]):
    """Configuration and handlers for a single model provider."""

    id: str
    model: str
    execute: Callable[[TInput, ProviderContext[TConfig]], Awaitable[TOutput] | TOutput] | None = None
    stream: Callable[[TInput, ProviderContext[TConfig]], AsyncIterable[TChunk] | Awaitable[AsyncIterable[TChunk]]] | None = None
    config: TConfig | None = None
    timeout_ms: float | None = None
    max_retries: int | None = None


@dataclass(slots=True)
class RetryConfig:
    """Retry and exponential backoff configuration."""

    max_retries: int = 1
    base_delay_ms: float = 200.0
    max_delay_ms: float = 10_000.0
    backoff_factor: float = 2.0
    jitter: float = 0.2


@dataclass(slots=True)
class HealthConfig:
    """Circuit-breaker health tracking configuration."""

    enabled: bool = True
    failure_threshold: int = 3
    cooldown_ms: float = 30_000.0


@dataclass(slots=True)
class AttemptRecord:
    """Telemetry record for a single provider attempt."""

    provider_id: str
    model: str
    attempt: int
    duration_ms: float
    success: bool
    disposition: ErrorDisposition | None = None
    reason: str | None = None
    error: BaseException | None = None


@dataclass(slots=True)
class FallbackHooks:
    """Optional lifecycle callbacks for observability."""

    on_attempt_start: Callable[[str, str, int], None] | None = None
    on_attempt_error: Callable[[AttemptRecord], None] | None = None
    on_fallback: Callable[[str, str, str], None] | None = None
    on_success: Callable[[str, str, float, bool], None] | None = None
    on_circuit_open: Callable[[str, int], None] | None = None
    on_circuit_close: Callable[[str], None] | None = None


@dataclass(slots=True)
class FallbackResult(Generic[TOutput]):
    """Unified response returned by `FallbackEngine.execute`."""

    data: TOutput
    provider_id: str
    model: str
    fallback_used: bool
    latency_ms: float
    attempts: list[AttemptRecord]


@dataclass(slots=True)
class StreamEvent(Generic[TChunk]):
    """Chunk event yielded by `FallbackEngine.stream`."""

    chunk: TChunk
    provider_id: str
    model: str


class FallbackError(Exception):
    """Base exception for all model-fallback errors."""

    def __init__(self, message: str, code: str) -> None:
        super().__init__(message)
        self.code = code


class ConfigurationError(FallbackError):
    """Raised when fallback options or provider definitions are invalid."""

    def __init__(self, message: str) -> None:
        super().__init__(message, "CONFIGURATION_ERROR")


class ProviderTimeoutError(FallbackError):
    """Raised when a provider exceeds its configured timeout."""

    def __init__(self, provider_id: str, timeout_ms: float) -> None:
        super().__init__(
            f'Provider "{provider_id}" timed out after {timeout_ms}ms.',
            "PROVIDER_TIMEOUT",
        )
        self.provider_id = provider_id
        self.timeout_ms = timeout_ms


class NonIdempotentRetryError(FallbackError):
    """Raised when retry/fallback is blocked for a non-idempotent operation."""

    def __init__(self, provider_id: str, cause: BaseException) -> None:
        super().__init__(
            f'Aborted retry/fallback after "{provider_id}" failed because operation is non-idempotent.',
            "NON_IDEMPOTENT_ABORT",
        )
        self.provider_id = provider_id
        self.__cause__ = cause


class MidStreamError(FallbackError):
    """Raised when a streaming provider fails after yielding one or more chunks."""

    def __init__(self, provider_id: str, chunks_emitted: int, cause: BaseException) -> None:
        super().__init__(
            f'Provider "{provider_id}" failed mid-stream after emitting {chunks_emitted} chunk(s).',
            "MID_STREAM_ERROR",
        )
        self.provider_id = provider_id
        self.chunks_emitted = chunks_emitted
        self.__cause__ = cause


class InvalidRequestError(FallbackError):
    """Raised when caller input fails validation before or during adapter invocation."""

    def __init__(self, message: str) -> None:
        super().__init__(message, "INVALID_REQUEST")


class AllCircuitsOpenError(FallbackError):
    """Raised when every candidate provider has an open circuit."""

    def __init__(self, remaining_cooldown_ms: float) -> None:
        super().__init__(
            f"All provider circuits are open. Retry after {round(remaining_cooldown_ms)}ms.",
            "ALL_CIRCUITS_OPEN",
        )
        self.remaining_cooldown_ms = remaining_cooldown_ms


class AllProvidersFailedError(FallbackError):
    """Raised when all candidate providers fail or have open circuits."""

    def __init__(self, attempts: list[AttemptRecord]) -> None:
        summary = ", ".join(
            f"{a.provider_id}#{a.attempt}({a.reason or 'failed'})"
            for a in attempts
        )
        super().__init__(
            f"All configured providers failed: {summary or 'no attempts executed'}.",
            "ALL_PROVIDERS_FAILED",
        )
        self.attempts = attempts
        if attempts and attempts[-1].error is not None:
            self.__cause__ = attempts[-1].error


class ErrorClassifier(Protocol):
    """Protocol for Chain-of-Responsibility error classifiers."""

    def classify(self, error: BaseException, now_ms: float) -> ClassifiedError | None: ...


STATUS_DISPOSITION_MAP: dict[int, tuple[ErrorDisposition, str, bool]] = {
    400: ("fatal", "client_error_400", False),
    401: ("fatal", "auth_error_401", False),
    403: ("fatal", "auth_error_403", False),
    404: ("fatal", "client_error_404", False),
    408: ("retry", "server_error_408", True),
    422: ("fatal", "client_error_422", False),
    429: ("retry", "rate_limited_429", True),
}

TRANSIENT_CODE_SET: frozenset[str] = frozenset(
    {
        "ECONNRESET",
        "ECONNREFUSED",
        "ETIMEDOUT",
        "EAI_AGAIN",
        "ENOTFOUND",
        "EPIPE",
        "PROVIDER_TIMEOUT",
    }
)

PROVIDER_ERROR_NAME_MAP: dict[str, tuple[ErrorDisposition, bool]] = {
    "ThrottlingException": ("retry", True),
    "ServiceUnavailableException": ("retry", True),
    "ModelTimeoutException": ("retry", True),
    "RateLimitError": ("retry", True),
    "APITimeoutError": ("retry", True),
    "APIConnectionError": ("retry", True),
    "AccessDeniedException": ("fatal", False),
    "ValidationException": ("fatal", False),
    "AuthenticationError": ("fatal", False),
    "PermissionDeniedError": ("fatal", False),
    "BadRequestError": ("fatal", False),
}


def parse_retry_after_ms(value: Any, now_ms: float | None = None) -> float | None:
    """Parses a Retry-After header (seconds or HTTP-date) into milliseconds."""
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return float(value) * 1000.0 if math.isfinite(value) and value >= 0 else None
    if not isinstance(value, str):
        return None

    trimmed = value.strip()
    if not trimmed:
        return None

    try:
        seconds = float(trimmed)
        if math.isfinite(seconds):
            return seconds * 1000.0 if seconds >= 0 else None
    except ValueError:
        pass

    try:
        dt = parsedate_to_datetime(trimmed)
        ref_ms = now_ms if now_ms is not None else time.time() * 1000.0
        return max(0.0, dt.timestamp() * 1000.0 - ref_ms)
    except (TypeError, ValueError):
        return None


def _extract_status(error: BaseException) -> int | None:
    for attr in ("status", "status_code", "http_status"):
        val = getattr(error, attr, None)
        if isinstance(val, int) and not isinstance(val, bool):
            return val
    resp = getattr(error, "response", None)
    if resp is not None:
        for attr in ("status", "status_code"):
            val = getattr(resp, attr, None)
            if isinstance(val, int) and not isinstance(val, bool):
                return val
    return None


def _extract_retry_after_ms(error: BaseException, now_ms: float) -> float | None:
    direct = getattr(error, "retry_after_ms", None)
    if isinstance(direct, (int, float)) and math.isfinite(direct) and direct >= 0:
        return float(direct)

    for source in (error, getattr(error, "response", None)):
        headers = getattr(source, "headers", None)
        if isinstance(headers, Mapping):
            for k, v in headers.items():
                if str(k).lower() == "retry-after":
                    return parse_retry_after_ms(v, now_ms)
    return None


class InstanceErrorClassifier:
    """Classifies invalid request, timeout, and cancellation exceptions."""

    def classify(self, error: BaseException, now_ms: float) -> ClassifiedError | None:
        if isinstance(error, InvalidRequestError):
            return ClassifiedError(disposition="fatal", reason="invalid_request")
        if isinstance(error, (ProviderTimeoutError, asyncio.TimeoutError, TimeoutError)):
            return ClassifiedError(disposition="retry", reason="timeout")
        if isinstance(error, asyncio.CancelledError):
            return ClassifiedError(disposition="fatal", reason="caller_aborted")
        return None


class HttpStatusClassifier:
    """Classifies HTTP status errors via O(1) lookup table."""

    def classify(self, error: BaseException, now_ms: float) -> ClassifiedError | None:
        status = _extract_status(error)
        if status is None:
            return None

        retry_after = _extract_retry_after_ms(error, now_ms)
        mapped = STATUS_DISPOSITION_MAP.get(status)
        if mapped is not None:
            disp, reason, include_ra = mapped
            return ClassifiedError(
                disposition=disp,
                reason=reason,
                retry_after_ms=retry_after if include_ra else None,
            )

        if 500 <= status <= 599:
            return ClassifiedError(
                disposition="retry",
                reason=f"server_error_{status}",
                retry_after_ms=retry_after,
            )
        return None


class ErrorCodeClassifier:
    """Classifies transient network error codes."""

    def classify(self, error: BaseException, now_ms: float) -> ClassifiedError | None:
        code = getattr(error, "code", None)
        if not isinstance(code, str):
            return None
        upper = code.upper()
        if upper in TRANSIENT_CODE_SET:
            return ClassifiedError(
                disposition="retry",
                reason=f"network_{upper.lower()}",
            )
        return None


class ErrorNameClassifier:
    """Classifies known SDK exception class names."""

    def classify(self, error: BaseException, now_ms: float) -> ClassifiedError | None:
        name = type(error).__name__
        rule = PROVIDER_ERROR_NAME_MAP.get(name)
        if rule is None:
            return None
        disp, include_ra = rule
        return ClassifiedError(
            disposition=disp,
            reason=name,
            retry_after_ms=_extract_retry_after_ms(error, now_ms) if include_ra else None,
        )


class ErrorClassifierChain:
    """Chain of Responsibility error classifier."""

    def __init__(self, classifiers: Sequence[ErrorClassifier]) -> None:
        self._classifiers = list(classifiers)

    def classify(self, error: BaseException, now_ms: float | None = None) -> ClassifiedError:
        ref = now_ms if now_ms is not None else time.time() * 1000.0
        for classifier in self._classifiers:
            res = classifier.classify(error, ref)
            if res is not None:
                return res
        return ClassifiedError(disposition="fallback", reason="unclassified_error")


DEFAULT_CLASSIFIER_CHAIN = ErrorClassifierChain(
    [
        InstanceErrorClassifier(),
        HttpStatusClassifier(),
        ErrorCodeClassifier(),
        ErrorNameClassifier(),
    ]
)


def default_classify_error(error: BaseException, now_ms: float | None = None) -> ClassifiedError:
    """Default error classifier using `DEFAULT_CLASSIFIER_CHAIN`."""
    return DEFAULT_CLASSIFIER_CHAIN.classify(error, now_ms)


class BackoffStrategy(Protocol):
    """Strategy interface for retry delay computation."""

    def compute_delay_ms(self, retry_index: int, retry_after_ms: float | None = None) -> float: ...


class ExponentialBackoffStrategy:
    """Exponential backoff with bounded jitter and Retry-After precedence."""

    def __init__(
        self,
        base_delay_ms: float = 200.0,
        max_delay_ms: float = 10_000.0,
        backoff_factor: float = 2.0,
        jitter: float = 0.2,
    ) -> None:
        self._base_delay_ms = base_delay_ms
        self._max_delay_ms = max_delay_ms
        self._backoff_factor = backoff_factor
        self._jitter = min(1.0, max(0.0, jitter))

    def compute_delay_ms(self, retry_index: int, retry_after_ms: float | None = None) -> float:
        if retry_after_ms is not None and retry_after_ms >= 0:
            return min(retry_after_ms, self._max_delay_ms)

        exp = self._base_delay_ms * (self._backoff_factor ** retry_index)
        capped = min(exp, self._max_delay_ms)
        if self._jitter == 0:
            return capped

        offset = capped * self._jitter * (random.random() * 2.0 - 1.0)
        return max(0.0, round(capped + offset, 2))


@dataclass(slots=True)
class ProviderHealthSnapshot:
    """Point-in-time circuit breaker state for a provider."""

    provider_id: str
    state: CircuitState
    consecutive_failures: int
    opened_at_ms: float | None = None


@dataclass(slots=True)
class _HealthEntry:
    state: CircuitState = "closed"
    consecutive_failures: int = 0
    opened_at_ms: float | None = None


class _CircuitStateHandler(Protocol):
    def can_attempt(self, entry: _HealthEntry, threshold: int, cooldown_ms: float, now_ms: float) -> bool: ...
    def on_failure(self, entry: _HealthEntry, threshold: int, cooldown_ms: float, now_ms: float) -> bool: ...


class _ClosedStateHandler:
    def can_attempt(self, entry: _HealthEntry, threshold: int, cooldown_ms: float, now_ms: float) -> bool:
        return True

    def on_failure(self, entry: _HealthEntry, threshold: int, cooldown_ms: float, now_ms: float) -> bool:
        entry.consecutive_failures += 1
        if entry.consecutive_failures < threshold:
            return False
        entry.state = "open"
        entry.opened_at_ms = now_ms
        return True


class _OpenStateHandler:
    def can_attempt(self, entry: _HealthEntry, threshold: int, cooldown_ms: float, now_ms: float) -> bool:
        elapsed = now_ms - (entry.opened_at_ms or 0.0)
        if elapsed < cooldown_ms:
            return False
        entry.state = "half_open"
        return True

    def on_failure(self, entry: _HealthEntry, threshold: int, cooldown_ms: float, now_ms: float) -> bool:
        entry.consecutive_failures += 1
        entry.opened_at_ms = now_ms
        return False


class _HalfOpenStateHandler:
    def can_attempt(self, entry: _HealthEntry, threshold: int, cooldown_ms: float, now_ms: float) -> bool:
        return True

    def on_failure(self, entry: _HealthEntry, threshold: int, cooldown_ms: float, now_ms: float) -> bool:
        entry.consecutive_failures += 1
        entry.state = "open"
        entry.opened_at_ms = now_ms
        return True


_STATE_HANDLERS: dict[CircuitState, _CircuitStateHandler] = {
    "closed": _ClosedStateHandler(),
    "open": _OpenStateHandler(),
    "half_open": _HalfOpenStateHandler(),
}


class ProviderHealthTracker:
    """State-pattern circuit breaker tracker per provider."""

    def __init__(self, config: HealthConfig | None = None, now_ms: Callable[[], float] | None = None) -> None:
        cfg = config or HealthConfig()
        self._enabled = cfg.enabled
        self._threshold = cfg.failure_threshold
        self._cooldown_ms = cfg.cooldown_ms
        self._now = now_ms or (lambda: time.monotonic() * 1000.0)
        self._entries: dict[str, _HealthEntry] = {}

    def _get_or_create(self, provider_id: str) -> _HealthEntry:
        entry = self._entries.get(provider_id)
        if entry is None:
            entry = _HealthEntry()
            self._entries[provider_id] = entry
        return entry

    def can_attempt(self, provider_id: str) -> bool:
        if not self._enabled:
            return True
        entry = self._get_or_create(provider_id)
        return _STATE_HANDLERS[entry.state].can_attempt(
            entry, self._threshold, self._cooldown_ms, self._now()
        )

    def record_success(self, provider_id: str) -> bool:
        entry = self._get_or_create(provider_id)
        was_open = entry.state != "closed"
        entry.state = "closed"
        entry.consecutive_failures = 0
        entry.opened_at_ms = None
        return was_open

    def record_failure(self, provider_id: str) -> bool:
        if not self._enabled:
            return False
        entry = self._get_or_create(provider_id)
        return _STATE_HANDLERS[entry.state].on_failure(
            entry, self._threshold, self._cooldown_ms, self._now()
        )

    def get_snapshot(self, provider_id: str) -> ProviderHealthSnapshot:
        entry = self._get_or_create(provider_id)
        return ProviderHealthSnapshot(
            provider_id=provider_id,
            state=entry.state,
            consecutive_failures=entry.consecutive_failures,
            opened_at_ms=entry.opened_at_ms,
        )

    def reset(self, provider_id: str | None = None) -> None:
        if provider_id is not None:
            self._entries.pop(provider_id, None)
            return
        self._entries.clear()


class RoutingStrategy(Protocol[TInput, TOutput, TChunk, TConfig]):
    """Strategy interface for selecting and ordering candidate providers."""

    def select_providers(
        self,
        providers: Sequence[ProviderDefinition[TInput, TOutput, TChunk, TConfig]],
        health: ProviderHealthTracker,
    ) -> list[ProviderDefinition[TInput, TOutput, TChunk, TConfig]]: ...


class OrderedRoutingStrategy(Generic[TInput, TOutput, TChunk, TConfig]):
    """Preserves configured provider order while filtering open circuits."""

    def select_providers(
        self,
        providers: Sequence[ProviderDefinition[TInput, TOutput, TChunk, TConfig]],
        health: ProviderHealthTracker,
    ) -> list[ProviderDefinition[TInput, TOutput, TChunk, TConfig]]:
        return [p for p in providers if health.can_attempt(p.id)]


class LeastFailuresRoutingStrategy(Generic[TInput, TOutput, TChunk, TConfig]):
    """Min-Heap (`heapq`) adaptive router ranking healthy providers by lowest failure count."""

    def select_providers(
        self,
        providers: Sequence[ProviderDefinition[TInput, TOutput, TChunk, TConfig]],
        health: ProviderHealthTracker,
    ) -> list[ProviderDefinition[TInput, TOutput, TChunk, TConfig]]:
        heap: list[tuple[int, int, ProviderDefinition[TInput, TOutput, TChunk, TConfig]]] = []
        for idx, provider in enumerate(providers):
            if not health.can_attempt(provider.id):
                continue
            snap = health.get_snapshot(provider.id)
            heapq.heappush(heap, (snap.consecutive_failures, idx, provider))

        ordered: list[ProviderDefinition[TInput, TOutput, TChunk, TConfig]] = []
        while heap:
            ordered.append(heapq.heappop(heap)[2])
        return ordered


def _validate_options(
    providers: Sequence[ProviderDefinition[Any, Any, Any, Any]],
    timeout_ms: float,
    retry: RetryConfig,
) -> None:
    if not providers:
        raise ConfigurationError("At least one provider must be configured.")

    seen_ids: set[str] = set()
    for p in providers:
        if not p.id.strip():
            raise ConfigurationError("Every provider must have a non-empty id.")
        if not p.model.strip():
            raise ConfigurationError(f'Provider "{p.id}" must specify a non-empty model.')
        if p.id in seen_ids:
            raise ConfigurationError(f'Duplicate provider id "{p.id}".')
        seen_ids.add(p.id)

        if p.timeout_ms is not None and (not math.isfinite(p.timeout_ms) or p.timeout_ms <= 0):
            raise ConfigurationError(f'Provider "{p.id}" timeout_ms must be finite and > 0.')
        if p.max_retries is not None and p.max_retries < 0:
            raise ConfigurationError(f'Provider "{p.id}" max_retries cannot be negative.')

    if not math.isfinite(timeout_ms) or timeout_ms <= 0:
        raise ConfigurationError("timeout_ms must be finite and > 0.")
    if retry.max_retries < 0:
        raise ConfigurationError("retry.max_retries cannot be negative.")


class FallbackEngine(Generic[TInput, TOutput, TChunk, TConfig]):
    """Standalone async model provider fallback engine."""

    def __init__(
        self,
        providers: Sequence[ProviderDefinition[TInput, TOutput, TChunk, TConfig]],
        *,
        timeout_ms: float = 30_000.0,
        retry: RetryConfig | None = None,
        health: HealthConfig | None = None,
        classify_error: Callable[[BaseException], ClassifiedError] | None = None,
        routing_strategy: RoutingStrategy[TInput, TOutput, TChunk, TConfig] | None = None,
        backoff_strategy: BackoffStrategy | None = None,
        hooks: FallbackHooks | None = None,
        sleep: Callable[[float], Awaitable[None]] | None = None,
        now_ms: Callable[[], float] | None = None,
    ) -> None:
        retry_cfg = retry or RetryConfig()
        _validate_options(providers, timeout_ms, retry_cfg)

        self._providers = list(providers)
        self._default_timeout_ms = timeout_ms
        self._default_max_retries = retry_cfg.max_retries
        self._now = now_ms or (lambda: time.monotonic() * 1000.0)
        self._classify_error = classify_error or default_classify_error
        self._backoff = backoff_strategy or ExponentialBackoffStrategy(
            base_delay_ms=retry_cfg.base_delay_ms,
            max_delay_ms=retry_cfg.max_delay_ms,
            backoff_factor=retry_cfg.backoff_factor,
            jitter=retry_cfg.jitter,
        )
        self._router = routing_strategy or OrderedRoutingStrategy()
        self._hooks = hooks
        self._sleep = sleep or (lambda ms: asyncio.sleep(ms / 1000.0))
        self.health = ProviderHealthTracker(health, self._now)

    def _record_failure(self, provider_id: str) -> None:
        if self.health.record_failure(provider_id) and self._hooks and self._hooks.on_circuit_open:
            snap = self.health.get_snapshot(provider_id)
            self._hooks.on_circuit_open(provider_id, snap.consecutive_failures)

    def _record_success(self, provider_id: str) -> None:
        if self.health.record_success(provider_id) and self._hooks and self._hooks.on_circuit_close:
            self._hooks.on_circuit_close(provider_id)

    def get_health_snapshot(self) -> list[ProviderHealthSnapshot]:
        """Returns current circuit-breaker snapshots for all configured providers."""
        return [self.health.get_snapshot(p.id) for p in self._providers]

    async def execute(
        self,
        input_data: TInput,
        *,
        idempotent: bool = True,
    ) -> FallbackResult[TOutput]:
        """Executes `input_data` across providers with retries, timeouts, and fallback."""
        overall_start = self._now()
        attempts: list[AttemptRecord] = []
        primary_id = self._providers[0].id
        candidates = self._router.select_providers(self._providers, self.health)
        if not candidates:
            remaining = min(
                (
                    max(0.0, self.health._cooldown_ms - (self._now() - (self.health.get_snapshot(p.id).opened_at_ms or 0.0)))
                    for p in self._providers
                ),
                default=0.0,
            )
            raise AllCircuitsOpenError(remaining)

        for p_index, provider in enumerate(candidates):
            if provider.execute is None:
                raise ConfigurationError(f'Provider "{provider.id}" does not implement execute().')

            max_retries = provider.max_retries if provider.max_retries is not None else self._default_max_retries
            timeout_ms = provider.timeout_ms if provider.timeout_ms is not None else self._default_timeout_ms
            timeout_s = timeout_ms / 1000.0

            for retry_idx in range(max_retries + 1):
                attempt_num = retry_idx + 1
                attempt_start = self._now()
                if self._hooks and self._hooks.on_attempt_start:
                    self._hooks.on_attempt_start(provider.id, provider.model, attempt_num)

                try:
                    ctx = ProviderContext(
                        provider_id=provider.id,
                        model=provider.model,
                        attempt=attempt_num,
                        timeout_s=timeout_s,
                        config=provider.config,
                    )
                    maybe_coro = provider.execute(input_data, ctx)
                    if inspect.isawaitable(maybe_coro):
                        data = await asyncio.wait_for(maybe_coro, timeout=timeout_s)
                    else:
                        data = maybe_coro

                    self._record_success(provider.id)
                    attempts.append(
                        AttemptRecord(
                            provider_id=provider.id,
                            model=provider.model,
                            attempt=attempt_num,
                            duration_ms=self._now() - attempt_start,
                            success=True,
                        )
                    )
                    total_ms = self._now() - overall_start
                    fallback_used = provider.id != primary_id
                    if self._hooks and self._hooks.on_success:
                        self._hooks.on_success(provider.id, provider.model, total_ms, fallback_used)

                    return FallbackResult(
                        data=data,
                        provider_id=provider.id,
                        model=provider.model,
                        fallback_used=fallback_used,
                        latency_ms=total_ms,
                        attempts=attempts,
                    )
                except BaseException as exc:
                    if isinstance(exc, (KeyboardInterrupt, SystemExit, asyncio.CancelledError)):
                        raise
                    classified = self._classify_error(exc)
                    record = AttemptRecord(
                        provider_id=provider.id,
                        model=provider.model,
                        attempt=attempt_num,
                        duration_ms=self._now() - attempt_start,
                        success=False,
                        disposition=classified.disposition,
                        reason=classified.reason,
                        error=exc,
                    )
                    attempts.append(record)
                    if self._hooks and self._hooks.on_attempt_error:
                        self._hooks.on_attempt_error(record)

                    if classified.disposition == "fatal":
                        raise
                    if not idempotent:
                        raise NonIdempotentRetryError(provider.id, exc) from exc

                    self._record_failure(provider.id)

                    if classified.disposition == "retry" and retry_idx < max_retries:
                        delay_ms = self._backoff.compute_delay_ms(retry_idx, classified.retry_after_ms)
                        await self._sleep(delay_ms)
                        continue

                    if p_index + 1 < len(candidates) and self._hooks and self._hooks.on_fallback:
                        self._hooks.on_fallback(provider.id, candidates[p_index + 1].id, classified.reason)
                    break

        raise AllProvidersFailedError(attempts)

    async def stream(
        self,
        input_data: TInput,
        *,
        idempotent: bool = True,
    ) -> AsyncGenerator[StreamEvent[TChunk], None]:
        """Streams chunks across providers; falls back only before any chunk is emitted."""
        attempts: list[AttemptRecord] = []
        candidates = self._router.select_providers(self._providers, self.health)
        if not candidates:
            remaining = min(
                (
                    max(0.0, self.health._cooldown_ms - (self._now() - (self.health.get_snapshot(p.id).opened_at_ms or 0.0)))
                    for p in self._providers
                ),
                default=0.0,
            )
            raise AllCircuitsOpenError(remaining)

        for p_index, provider in enumerate(candidates):
            if provider.stream is None:
                raise ConfigurationError(f'Provider "{provider.id}" does not implement stream().')

            max_retries = provider.max_retries if provider.max_retries is not None else self._default_max_retries
            timeout_ms = provider.timeout_ms if provider.timeout_ms is not None else self._default_timeout_ms
            timeout_s = timeout_ms / 1000.0

            for retry_idx in range(max_retries + 1):
                attempt_num = retry_idx + 1
                attempt_start = self._now()
                chunks_emitted = 0
                iterator: Any = None

                if self._hooks and self._hooks.on_attempt_start:
                    self._hooks.on_attempt_start(provider.id, provider.model, attempt_num)

                try:
                    ctx = ProviderContext(
                        provider_id=provider.id,
                        model=provider.model,
                        attempt=attempt_num,
                        timeout_s=timeout_s,
                        config=provider.config,
                    )
                    iterable = provider.stream(input_data, ctx)
                    if inspect.isawaitable(iterable):
                        iterable = await asyncio.wait_for(iterable, timeout=timeout_s)
                    iterator = iterable.__aiter__()

                    while True:
                        try:
                            chunk = await asyncio.wait_for(iterator.__anext__(), timeout=timeout_s)
                        except StopAsyncIteration:
                            break
                        chunks_emitted += 1
                        yield StreamEvent(
                            chunk=chunk,
                            provider_id=provider.id,
                            model=provider.model,
                        )

                    self._record_success(provider.id)
                    return
                except BaseException as exc:
                    if isinstance(exc, (GeneratorExit, asyncio.CancelledError, KeyboardInterrupt, SystemExit)):
                        raise
                    if chunks_emitted > 0:
                        self._record_failure(provider.id)
                        raise MidStreamError(provider.id, chunks_emitted, exc) from exc

                    classified = self._classify_error(exc)
                    record = AttemptRecord(
                        provider_id=provider.id,
                        model=provider.model,
                        attempt=attempt_num,
                        duration_ms=self._now() - attempt_start,
                        success=False,
                        disposition=classified.disposition,
                        reason=classified.reason,
                        error=exc,
                    )
                    attempts.append(record)
                    if self._hooks and self._hooks.on_attempt_error:
                        self._hooks.on_attempt_error(record)

                    if classified.disposition == "fatal":
                        raise
                    if not idempotent:
                        raise NonIdempotentRetryError(provider.id, exc) from exc

                    self._record_failure(provider.id)

                    if classified.disposition == "retry" and retry_idx < max_retries:
                        delay_ms = self._backoff.compute_delay_ms(retry_idx, classified.retry_after_ms)
                        await self._sleep(delay_ms)
                        continue

                    if p_index + 1 < len(candidates) and self._hooks and self._hooks.on_fallback:
                        self._hooks.on_fallback(provider.id, candidates[p_index + 1].id, classified.reason)
                    break
                finally:
                    aclose = getattr(iterator, "aclose", None)
                    if callable(aclose):
                        try:
                            await aclose()
                        except BaseException:
                            pass

        raise AllProvidersFailedError(attempts)


def create_fallback(
    providers: Sequence[ProviderDefinition[TInput, TOutput, TChunk, TConfig]],
    *,
    timeout_ms: float = 30_000.0,
    retry: RetryConfig | None = None,
    health: HealthConfig | None = None,
    classify_error: Callable[[BaseException], ClassifiedError] | None = None,
    routing_strategy: RoutingStrategy[TInput, TOutput, TChunk, TConfig] | None = None,
    backoff_strategy: BackoffStrategy | None = None,
    hooks: FallbackHooks | None = None,
    sleep: Callable[[float], Awaitable[None]] | None = None,
    now_ms: Callable[[], float] | None = None,
) -> FallbackEngine[TInput, TOutput, TChunk, TConfig]:
    """Factory helper creating a configured `FallbackEngine`."""
    return FallbackEngine(
        providers=providers,
        timeout_ms=timeout_ms,
        retry=retry,
        health=health,
        classify_error=classify_error,
        routing_strategy=routing_strategy,
        backoff_strategy=backoff_strategy,
        hooks=hooks,
        sleep=sleep,
        now_ms=now_ms,
    )
