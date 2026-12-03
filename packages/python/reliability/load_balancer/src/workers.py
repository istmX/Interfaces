from __future__ import annotations

import asyncio
from collections.abc import Callable, Sequence
from typing import Any, Generic

from .core import (
    LoadBalancer,
    LoadBalancerContext,
    LoadBalancerExhaustedError,
    LoadBalancerResult,
    LoadBalancerTarget,
    QueryRouter,
    RoutingStrategy,
    TInput,
    TOutput,
    TChunk,
)


class WorkerPoolBalancer(Generic[TInput, TOutput, TChunk]):
    """Concurrency-capped worker pool with bounded waiting queue for MCP tools,
    sandboxes, embedding batches, image/voice workers, and local GPU nodes."""

    def __init__(
        self,
        *,
        targets: Sequence[LoadBalancerTarget[TInput, TOutput, TChunk]],
        strategy: RoutingStrategy | None = None,
        router: QueryRouter | None = None,
        max_queue_size: int = 100,
        queue_timeout_ms: int = 10_000,
        default_cooldown_ms: int = 5_000,
        circuit_breaker_threshold: int = 3,
        circuit_reset_ms: int = 15_000,
        extract_tokens: Callable[[TOutput], int | None] | None = None,
    ) -> None:
        self._lb = LoadBalancer(
            targets=targets,
            strategy=strategy,
            router=router,
            default_cooldown_ms=default_cooldown_ms,
            circuit_breaker_threshold=circuit_breaker_threshold,
            circuit_reset_ms=circuit_reset_ms,
            extract_tokens=extract_tokens,
        )
        self._max_queue_size = max_queue_size
        self._queue_timeout_s = queue_timeout_ms / 1000.0
        self._total_capacity = (
            sum(t.max_concurrency for t in targets if t.max_concurrency is not None)
            if all(t.max_concurrency is not None for t in targets)
            else None
        )
        self._in_flight = 0
        self._waiters: list[asyncio.Future[None]] = []

    async def run(
        self,
        input_data: TInput,
        context: LoadBalancerContext | None = None,
    ) -> LoadBalancerResult[TOutput]:
        """Executes a job on an available worker, queuing briefly if all workers are busy."""
        await self._acquire_slot()
        try:
            return await self._lb.execute(input_data, context)
        finally:
            self._release_slot()

    def get_metrics(self) -> dict[str, Any]:
        """Returns current worker pool metrics alongside queue depth."""
        snap = self._lb.get_metrics()
        return {
            "strategy": snap.strategy,
            "router": snap.router,
            "targets": snap.targets,
            "in_flight": self._in_flight,
            "queued": len(self._waiters),
        }

    async def _acquire_slot(self) -> None:
        if self._total_capacity is None or self._in_flight < self._total_capacity:
            self._in_flight += 1
            return

        if len(self._waiters) >= self._max_queue_size:
            raise LoadBalancerExhaustedError("Worker pool queue is full.", status=429)

        loop = asyncio.get_running_loop()
        fut: asyncio.Future[None] = loop.create_future()
        self._waiters.append(fut)
        try:
            await asyncio.wait_for(fut, timeout=self._queue_timeout_s)
        except TimeoutError as exc:
            if fut in self._waiters:
                self._waiters.remove(fut)
            raise LoadBalancerExhaustedError(
                f"Timed out waiting {int(self._queue_timeout_s * 1000)}ms for an available worker.",
                status=503,
            ) from exc

    def _release_slot(self) -> None:
        self._in_flight = max(0, self._in_flight - 1)
        while self._waiters:
            fut = self._waiters.pop(0)
            if not fut.done():
                self._in_flight += 1
                fut.set_result(None)
                return


def create_worker_pool(
    *,
    targets: Sequence[LoadBalancerTarget[TInput, TOutput, TChunk]],
    strategy: RoutingStrategy | None = None,
    router: QueryRouter | None = None,
    max_queue_size: int = 100,
    queue_timeout_ms: int = 10_000,
) -> WorkerPoolBalancer[TInput, TOutput, TChunk]:
    """Creates a :class:`WorkerPoolBalancer` for concurrency-limited AI worker pools."""
    return WorkerPoolBalancer(
        targets=targets,
        strategy=strategy,
        router=router,
        max_queue_size=max_queue_size,
        queue_timeout_ms=queue_timeout_ms,
    )
