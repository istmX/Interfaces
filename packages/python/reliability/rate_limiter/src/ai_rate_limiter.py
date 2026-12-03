"""IstmX Interfaces — AI-Native Rate Limiter (Python).

Built on top of `interfaces/rate_limiter.py`.
Supports per-plan, per-user, and per-modality (`resource`: text, image, voice) quotas,
external billing/auth API resolution with TTL cache, user overrides, and token reconciliation.
"""

from __future__ import annotations

import inspect
import json
import math
import time
from dataclasses import dataclass
from typing import Any, Awaitable, Callable, Mapping, TypeVar

from .rate_limiter import (
    MemoryRateLimitStore,
    RateLimitExceededError,
    RateLimitKey,
    RateLimitStore,
    RateLimitVerdict,
    RateLimiter,
    RateLimiterConfigError,
    SlidingWindowAlgorithm,
    TokenBucketAlgorithm,
)

T = TypeVar("T")


@dataclass(slots=True)
class QuotaRule:
    """Quota limit and window for requests or tokens."""

    limit: float
    window: int | float | str
    burst_capacity: float | None = None


@dataclass(slots=True)
class AIQuotaPolicy:
    """Quota policy for an AI plan, role, or custom user override."""

    plan: str | None = None
    requests: QuotaRule | None = None
    tokens: QuotaRule | None = None
    cooldown_ms: float = 0.0


@dataclass(slots=True)
class ResolvedUserPlan:
    """Result returned by an external API / DB plan resolver."""

    plan: str
    custom_policy: AIQuotaPolicy | None = None


@dataclass(slots=True)
class AIRateLimitVerdict:
    """Verdict returned by `AIRateLimiter.consume()` / `enforce()`."""

    allowed: bool
    plan: str
    resource: str
    requests: RateLimitVerdict | None = None
    tokens: RateLimitVerdict | None = None
    denied_by: str | None = None


UserPlanResolver = Callable[[str], Awaitable[ResolvedUserPlan] | ResolvedUserPlan]


def _merge_policies(*policies: AIQuotaPolicy | None) -> AIQuotaPolicy:
    merged = AIQuotaPolicy()
    for p in policies:
        if p is None:
            continue
        if p.plan is not None:
            merged.plan = p.plan
        if p.requests is not None:
            merged.requests = p.requests
        if p.tokens is not None:
            merged.tokens = p.tokens
        if p.cooldown_ms:
            merged.cooldown_ms = p.cooldown_ms
    return merged


def _extract_actual_tokens(result: Any) -> float | None:
    if result is None:
        return None
    if isinstance(result, Mapping):
        data = result.get("data")
        if isinstance(data, Mapping) and isinstance(data.get("usage"), Mapping):
            tot = data["usage"].get("total_tokens") or data["usage"].get("totalTokens")
            if isinstance(tot, (int, float)) and math.isfinite(tot):
                return float(tot)
        usage = result.get("usage")
        if isinstance(usage, Mapping):
            tot = usage.get("total_tokens") or usage.get("totalTokens")
            if isinstance(tot, (int, float)) and math.isfinite(tot):
                return float(tot)
        actual = result.get("actual_tokens") or result.get("actualTokens")
        if isinstance(actual, (int, float)) and math.isfinite(actual):
            return float(actual)
        return None

    data_attr = getattr(result, "data", None)
    if data_attr is not None:
        usage_attr = getattr(data_attr, "usage", None)
        if usage_attr is not None:
            tot = getattr(usage_attr, "total_tokens", None)
            if isinstance(tot, (int, float)) and math.isfinite(tot):
                return float(tot)
    usage_attr = getattr(result, "usage", None)
    if usage_attr is not None:
        tot = getattr(usage_attr, "total_tokens", None)
        if isinstance(tot, (int, float)) and math.isfinite(tot):
            return float(tot)
    return None


class AIRateLimiter:
    """AI-specific rate limiter supporting static plans, external API resolution, and overrides."""

    def __init__(
        self,
        *,
        plans: Mapping[str, AIQuotaPolicy] | None = None,
        resolve_user_plan: UserPlanResolver | None = None,
        plan_cache_ttl_ms: float = 60_000.0,
        store: RateLimitStore | None = None,
        now_ms: Callable[[], float] | None = None,
    ) -> None:
        self._now = now_ms or (lambda: time.monotonic() * 1000.0)
        self._store = store or MemoryRateLimitStore(self._now)
        self._plans = dict(plans or {})
        self._resolve_user_plan = resolve_user_plan
        self._plan_cache_ttl_ms = plan_cache_ttl_ms
        self._user_overrides: dict[str, AIQuotaPolicy] = {}
        self._plan_cache: dict[str, tuple[ResolvedUserPlan, float]] = {}
        self._limiter_cache: dict[str, tuple[RateLimiter | None, RateLimiter | None]] = {}

        if not self._plans and self._resolve_user_plan is None:
            raise RateLimiterConfigError("AIRateLimiter requires either `plans` or `resolve_user_plan`.")

    def set_user_override(self, user_id: str, policy: AIQuotaPolicy) -> AIRateLimiter:
        self._user_overrides[user_id] = policy
        return self

    def clear_user_override(self, user_id: str) -> bool:
        return self._user_overrides.pop(user_id, None) is not None

    def invalidate_plan_cache(self, user_id: str | None = None) -> None:
        if user_id is not None:
            self._plan_cache.pop(user_id, None)
            return
        self._plan_cache.clear()

    async def _resolve_effective_policy(
        self,
        user_id: str,
        explicit_plan: str | None,
        call_override: AIQuotaPolicy | None,
    ) -> tuple[str, AIQuotaPolicy]:
        user_override = self._user_overrides.get(user_id)
        plan_name = (
            explicit_plan
            or (call_override.plan if call_override else None)
            or (user_override.plan if user_override else None)
        )
        resolved_custom: AIQuotaPolicy | None = None

        if plan_name is None and self._resolve_user_plan is not None:
            cached = self._plan_cache.get(user_id)
            if cached is not None and self._now() < cached[1]:
                resolved = cached[0]
            else:
                res = self._resolve_user_plan(user_id)
                resolved = await res if inspect.isawaitable(res) else res
                if self._plan_cache_ttl_ms > 0:
                    self._plan_cache[user_id] = (resolved, self._now() + self._plan_cache_ttl_ms)
            plan_name = resolved.plan
            resolved_custom = resolved.custom_policy

        base = self._plans.get(plan_name) if plan_name else None
        merged = _merge_policies(base, resolved_custom, user_override, call_override)
        if merged.requests is None and merged.tokens is None:
            raise RateLimiterConfigError(
                f'No AI quota policy found for user "{user_id}" (plan: "{plan_name or "none"}").'
            )
        return (plan_name or "custom"), merged

    def _get_limiters(self, cache_key: str, policy: AIQuotaPolicy) -> tuple[RateLimiter | None, RateLimiter | None]:
        pair = self._limiter_cache.get(cache_key)
        if pair is not None:
            return pair

        req_limiter = (
            RateLimiter(
                store=self._store,
                now_ms=self._now,
                cooldown_ms=policy.cooldown_ms,
                algorithm=SlidingWindowAlgorithm(
                    limit=policy.requests.limit,
                    window=policy.requests.window,
                ),
            )
            if policy.requests is not None
            else None
        )
        tok_limiter = (
            RateLimiter(
                store=self._store,
                now_ms=self._now,
                cooldown_ms=policy.cooldown_ms,
                algorithm=TokenBucketAlgorithm(
                    capacity=policy.tokens.burst_capacity if policy.tokens.burst_capacity is not None else policy.tokens.limit,
                    refill_per_window=policy.tokens.limit,
                    window=policy.tokens.window,
                ),
            )
            if policy.tokens is not None
            else None
        )
        pair = (req_limiter, tok_limiter)
        self._limiter_cache[cache_key] = pair
        return pair

    @staticmethod
    def _policy_sig(plan_name: str, policy: AIQuotaPolicy) -> str:
        return f"{plan_name}:{json.dumps({'r': policy.requests.limit if policy.requests else None, 'rw': str(policy.requests.window) if policy.requests else None, 't': policy.tokens.limit if policy.tokens else None, 'tw': str(policy.tokens.window) if policy.tokens else None, 'c': policy.cooldown_ms})}"

    async def consume(
        self,
        *,
        user_id: str,
        plan: str | None = None,
        resource: str = "default",
        tokens: float = 0.0,
        requests: float = 1.0,
        policy_override: AIQuotaPolicy | None = None,
    ) -> AIRateLimitVerdict:
        plan_name, policy = await self._resolve_effective_policy(user_id, plan, policy_override)
        req_limiter, tok_limiter = self._get_limiters(self._policy_sig(plan_name, policy), policy)

        has_override = user_id in self._user_overrides or policy_override is not None
        scope = f"{plan_name}:{resource}:override" if has_override else f"{plan_name}:{resource}"

        req_verdict: RateLimitVerdict | None = None
        if req_limiter is not None and requests > 0:
            req_verdict = await req_limiter.consume(RateLimitKey.for_user(user_id, f"{scope}:req"), requests)
            if not req_verdict.allowed:
                return AIRateLimitVerdict(
                    allowed=False,
                    plan=plan_name,
                    resource=resource,
                    requests=req_verdict,
                    denied_by="requests",
                )

        tok_verdict: RateLimitVerdict | None = None
        if tok_limiter is not None and tokens > 0:
            tok_verdict = await tok_limiter.consume(RateLimitKey.for_user(user_id, f"{scope}:tok"), tokens)
            if not tok_verdict.allowed:
                return AIRateLimitVerdict(
                    allowed=False,
                    plan=plan_name,
                    resource=resource,
                    requests=req_verdict,
                    tokens=tok_verdict,
                    denied_by="tokens",
                )

        return AIRateLimitVerdict(
            allowed=True,
            plan=plan_name,
            resource=resource,
            requests=req_verdict,
            tokens=tok_verdict,
        )

    async def enforce(
        self,
        *,
        user_id: str,
        plan: str | None = None,
        resource: str = "default",
        tokens: float = 0.0,
        requests: float = 1.0,
        policy_override: AIQuotaPolicy | None = None,
    ) -> AIRateLimitVerdict:
        verdict = await self.consume(
            user_id=user_id,
            plan=plan,
            resource=resource,
            tokens=tokens,
            requests=requests,
            policy_override=policy_override,
        )
        if not verdict.allowed:
            failed = verdict.tokens if verdict.denied_by == "tokens" else verdict.requests
            assert failed is not None
            raise RateLimitExceededError(failed)
        return verdict

    async def reconcile(
        self,
        *,
        user_id: str,
        reserved_tokens: float,
        actual_tokens: float,
        plan: str | None = None,
        resource: str = "default",
        policy_override: AIQuotaPolicy | None = None,
    ) -> None:
        plan_name, policy = await self._resolve_effective_policy(user_id, plan, policy_override)
        _, tok_limiter = self._get_limiters(self._policy_sig(plan_name, policy), policy)
        if tok_limiter is None:
            return
        has_override = user_id in self._user_overrides or policy_override is not None
        scope = f"{plan_name}:{resource}:override" if has_override else f"{plan_name}:{resource}"
        await tok_limiter.reconcile(
            RateLimitKey.for_user(user_id, f"{scope}:tok"),
            reserved_tokens,
            actual_tokens,
        )

    async def guard(
        self,
        fn: Callable[[], Awaitable[T] | T],
        *,
        user_id: str,
        plan: str | None = None,
        resource: str = "default",
        tokens: float = 0.0,
        requests: float = 1.0,
        policy_override: AIQuotaPolicy | None = None,
    ) -> T:
        await self.enforce(
            user_id=user_id,
            plan=plan,
            resource=resource,
            tokens=tokens,
            requests=requests,
            policy_override=policy_override,
        )
        res = fn()
        result = await res if inspect.isawaitable(res) else res

        if tokens > 0:
            actual = _extract_actual_tokens(result)
            if actual is not None:
                await self.reconcile(
                    user_id=user_id,
                    plan=plan,
                    resource=resource,
                    reserved_tokens=tokens,
                    actual_tokens=actual,
                    policy_override=policy_override,
                )
        return result


def create_ai_rate_limiter(
    *,
    plans: Mapping[str, AIQuotaPolicy] | None = None,
    resolve_user_plan: UserPlanResolver | None = None,
    plan_cache_ttl_ms: float = 60_000.0,
    store: RateLimitStore | None = None,
    now_ms: Callable[[], float] | None = None,
) -> AIRateLimiter:
    """Factory helper creating a configured `AIRateLimiter`."""
    return AIRateLimiter(
        plans=plans,
        resolve_user_plan=resolve_user_plan,
        plan_cache_ttl_ms=plan_cache_ttl_ms,
        store=store,
        now_ms=now_ms,
    )
