from __future__ import annotations

from collections.abc import Callable, Sequence
from typing import Any

from .core import LoadBalancerContext, LoadBalancerTarget, TargetMetrics


class StickySessionStrategy:
    """Consistent-hashing strategy that pins a conversation or agent session to the same
    healthy target to maximize prompt-cache hit rates and preserve session locality."""

    name = "sticky-session"

    def __init__(
        self,
        key_extractor: Callable[[LoadBalancerContext | None], str | None] | None = None,
    ) -> None:
        self._key_extractor = key_extractor or (
            lambda ctx: (ctx.session_id or ctx.agent_id or ctx.user_id) if ctx else None
        )
        self._fallback_cursor = 0

    def select(
        self,
        candidates: Sequence[LoadBalancerTarget[Any, Any, Any]],
        metrics: dict[str, TargetMetrics],
        context: LoadBalancerContext | None = None,
    ) -> LoadBalancerTarget[Any, Any, Any] | None:
        """Selects the highest-ranked hash-ring candidate for the session key."""
        if not candidates:
            return None

        key = self._key_extractor(context)
        if not key:
            target = candidates[self._fallback_cursor % len(candidates)]
            self._fallback_cursor += 1
            return target

        # Rendezvous hashing keeps remapping minimal when a target becomes unavailable.
        return max(candidates, key=lambda t: _fnv1a(f"{key}:{t.id}"))


def sticky_session(
    key_extractor: Callable[[LoadBalancerContext | None], str | None] | None = None,
) -> StickySessionStrategy:
    """Creates a :class:`StickySessionStrategy` for session and prompt-cache affinity."""
    return StickySessionStrategy(key_extractor=key_extractor)


def _fnv1a(value: str) -> int:
    h = 2166136261
    for ch in value.encode("utf-8"):
        h ^= ch
        h = (h * 16777619) & 0xFFFFFFFF
    return h
