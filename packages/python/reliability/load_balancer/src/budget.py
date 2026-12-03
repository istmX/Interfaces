from __future__ import annotations

from collections.abc import Sequence
from typing import Any

from .core import LoadBalancerContext, LoadBalancerTarget, TargetMetrics


class BudgetAwareStrategy:
    """Selects the healthy target with the highest remaining RPM and TPM headroom.
    Targets whose soft RPM or TPM limits are exhausted are skipped."""

    name = "budget-aware"

    def select(
        self,
        candidates: Sequence[LoadBalancerTarget[Any, Any, Any]],
        metrics: dict[str, TargetMetrics],
        context: LoadBalancerContext | None = None,
    ) -> LoadBalancerTarget[Any, Any, Any] | None:
        """Selects the candidate with the largest remaining RPM/TPM ratio."""
        if not candidates:
            return None

        best: LoadBalancerTarget[Any, Any, Any] | None = None
        best_score = float("-inf")

        for target in candidates:
            m = metrics[target.id]
            rpm_ratio = 1.0 - (m.rpm_used / target.rpm_limit) if target.rpm_limit else 1.0
            tpm_ratio = 1.0 - (m.tpm_used / target.tpm_limit) if target.tpm_limit else 1.0
            if rpm_ratio <= 0.0 or tpm_ratio <= 0.0:
                continue

            score = min(rpm_ratio, tpm_ratio) - (m.active_requests * 0.01)
            if score > best_score:
                best_score = score
                best = target

        return best


def budget_aware() -> BudgetAwareStrategy:
    """Creates a :class:`BudgetAwareStrategy` for RPM/TPM-aware multi-key distribution."""
    return BudgetAwareStrategy()
