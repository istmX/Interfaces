from __future__ import annotations

import json
from collections.abc import Callable, Sequence
from typing import Any

from .core import LoadBalancerContext, LoadBalancerTarget, TargetMetrics


class QueryComplexityRouter:
    """Routes queries by complexity or intent across model tiers (e.g. simple queries to
    smaller/cheaper models, complex reasoning to flagship models), with optional load shedding."""

    name = "query-complexity"

    def __init__(
        self,
        *,
        tiers: dict[str, Sequence[str]] | None = None,
        classify: Callable[[Any, LoadBalancerContext | None], str] | None = None,
        default_tier: str = "small",
        large_prompt_threshold: int = 1500,
        overflow_order: Sequence[str] | None = None,
    ) -> None:
        self._tiers = tiers or {}
        self._classify = classify
        self._default_tier = default_tier
        self._large_prompt_threshold = large_prompt_threshold
        self._overflow_order = list(overflow_order) if overflow_order is not None else ["medium", "small"]

    def route(
        self,
        input_data: Any,
        targets: Sequence[LoadBalancerTarget[Any, Any, Any]],
        metrics: dict[str, TargetMetrics],
        context: LoadBalancerContext | None = None,
        is_available: Callable[[LoadBalancerTarget[Any, Any, Any]], bool] | None = None,
    ) -> Sequence[LoadBalancerTarget[Any, Any, Any]]:
        """Selects targets matching the classified tier, or sheds load to overflow tiers."""
        desired_tier = (
            context.tier
            if context and context.tier
            else (
                self._classify(input_data, context)
                if self._classify
                else self._heuristic_classify(input_data)
            )
        )

        tier_matches = self._targets_for_tier(desired_tier, targets)
        if any(is_available(t) if is_available else True for t in tier_matches):
            return tier_matches

        for fallback_tier in self._overflow_order:
            if fallback_tier == desired_tier:
                continue
            fallback_targets = self._targets_for_tier(fallback_tier, targets)
            if any(is_available(t) if is_available else True for t in fallback_targets):
                return fallback_targets

        return tier_matches if tier_matches else targets

    def _targets_for_tier(
        self,
        tier: str,
        targets: Sequence[LoadBalancerTarget[Any, Any, Any]],
    ) -> list[LoadBalancerTarget[Any, Any, Any]]:
        configured_ids = self._tiers.get(tier)
        if configured_ids:
            id_set = set(configured_ids)
            return [t for t in targets if t.id in id_set]
        return [t for t in targets if t.tier == tier]

    def _heuristic_classify(self, input_data: Any) -> str:
        if isinstance(input_data, str):
            return "large" if len(input_data) >= self._large_prompt_threshold else self._default_tier
        if isinstance(input_data, dict):
            tools = input_data.get("tools")
            messages = input_data.get("messages")
            if isinstance(tools, list) and len(tools) > 0:
                return "large"
            if isinstance(messages, list) and len(messages) > 6:
                return "large"
            if len(json.dumps(input_data, default=str)) >= self._large_prompt_threshold:
                return "large"
        return self._default_tier


def create_query_router(
    *,
    tiers: dict[str, Sequence[str]] | None = None,
    classify: Callable[[Any, LoadBalancerContext | None], str] | None = None,
    default_tier: str = "small",
    large_prompt_threshold: int = 1500,
    overflow_order: Sequence[str] | None = None,
) -> QueryComplexityRouter:
    """Creates a :class:`QueryComplexityRouter` for tier-based and load-shedding model routing."""
    return QueryComplexityRouter(
        tiers=tiers,
        classify=classify,
        default_tier=default_tier,
        large_prompt_threshold=large_prompt_threshold,
        overflow_order=overflow_order,
    )
