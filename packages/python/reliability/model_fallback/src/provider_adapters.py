"""IstmX Interfaces — Optional 1-Line Provider Adapters (Python).

Source-first adapters designed to pair with `interfaces/fallback_provider.py`.
Uses duck-typed protocols so adapters work without forcing heavy SDK dependencies.
"""

from __future__ import annotations

import asyncio
import inspect
import json
import os
import urllib.error
import urllib.request
from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import Any, Callable, Mapping

from .fallback_provider import InvalidRequestError, ProviderContext, ProviderDefinition


@dataclass(slots=True)
class NormalizedUsage:
    """Token usage metadata normalized across providers."""

    input_tokens: int | None = None
    output_tokens: int | None = None
    total_tokens: int | None = None


@dataclass(slots=True)
class NormalizedAIResponse:
    """Unified response returned by all built-in Python provider adapters."""

    text: str
    usage: NormalizedUsage | None = None
    raw: Any = None


AdapterInput = str | Mapping[str, Any]
AdapterProvider = ProviderDefinition[AdapterInput, NormalizedAIResponse, Any, Any]


@dataclass(slots=True)
class ResolvedPrompt:
    """Normalized prompt payload extracted from string or mapping input."""

    prompt: str
    system: str | None = None
    max_tokens: int | None = None
    temperature: float | None = None


class BaseProviderAdapter(ABC):
    """Abstract Template-Method base class for Python provider adapters."""

    def __init__(
        self,
        *,
        id: str,
        model: str,
        timeout_ms: float | None = None,
        max_retries: int | None = None,
    ) -> None:
        self._id = id
        self._model = model
        self._timeout_ms = timeout_ms
        self._max_retries = max_retries

    def _resolve_prompt(self, input_data: AdapterInput) -> ResolvedPrompt:
        if isinstance(input_data, str):
            return ResolvedPrompt(prompt=input_data)
        if not isinstance(input_data, Mapping) or "prompt" not in input_data or not isinstance(input_data["prompt"], str):
            raise InvalidRequestError('Adapter input must be a string or a mapping containing a string "prompt".')
        return ResolvedPrompt(
            prompt=input_data["prompt"],
            system=input_data.get("system"),
            max_tokens=input_data.get("max_tokens"),
            temperature=input_data.get("temperature"),
        )

    @abstractmethod
    async def _invoke(
        self,
        input_data: AdapterInput,
        ctx: ProviderContext[Any],
    ) -> NormalizedAIResponse:
        ...

    def to_provider(self) -> AdapterProvider:
        """Converts this adapter into a `ProviderDefinition` for `create_fallback`."""
        return ProviderDefinition(
            id=self._id,
            model=self._model,
            timeout_ms=self._timeout_ms,
            max_retries=self._max_retries,
            execute=self._invoke,
        )


class OpenAICompatibleAdapter(BaseProviderAdapter):
    """Adapter for OpenAI, Groq, and xAI Grok Python SDK clients (sync or async)."""

    def __init__(
        self,
        client: Any,
        *,
        model: str,
        id: str = "openai",
        timeout_ms: float | None = None,
        max_retries: int | None = None,
    ) -> None:
        super().__init__(id=id, model=model, timeout_ms=timeout_ms, max_retries=max_retries)
        self._client = client

    async def _invoke(
        self,
        input_data: AdapterInput,
        ctx: ProviderContext[Any],
    ) -> NormalizedAIResponse:
        resolved = self._resolve_prompt(input_data)
        messages: list[dict[str, str]] = []
        if resolved.system:
            messages.append({"role": "system", "content": resolved.system})
        messages.append({"role": "user", "content": resolved.prompt})

        kwargs: dict[str, Any] = {
            "model": ctx.model,
            "messages": messages,
            "timeout": ctx.timeout_s,
        }
        if resolved.max_tokens is not None:
            kwargs["max_tokens"] = resolved.max_tokens
        if resolved.temperature is not None:
            kwargs["temperature"] = resolved.temperature

        create_fn = self._client.chat.completions.create
        if asyncio.iscoroutinefunction(create_fn):
            raw = await create_fn(**kwargs)
        else:
            raw = await asyncio.to_thread(create_fn, **kwargs)
            if inspect.isawaitable(raw):
                raw = await raw

        text = ""
        choices = getattr(raw, "choices", None)
        if choices:
            msg = getattr(choices[0], "message", None)
            text = getattr(msg, "content", "") or ""

        usage_obj = getattr(raw, "usage", None)
        usage = (
            NormalizedUsage(
                input_tokens=getattr(usage_obj, "prompt_tokens", None),
                output_tokens=getattr(usage_obj, "completion_tokens", None),
                total_tokens=getattr(usage_obj, "total_tokens", None),
            )
            if usage_obj is not None
            else None
        )
        return NormalizedAIResponse(text=text, usage=usage, raw=raw)


class AnthropicAdapter(BaseProviderAdapter):
    """Adapter for Anthropic Python SDK (`anthropic` / `AsyncAnthropic`)."""

    def __init__(
        self,
        client: Any,
        *,
        model: str,
        id: str = "anthropic",
        max_tokens: int = 1024,
        timeout_ms: float | None = None,
        max_retries: int | None = None,
    ) -> None:
        super().__init__(id=id, model=model, timeout_ms=timeout_ms, max_retries=max_retries)
        self._client = client
        self._default_max_tokens = max_tokens

    async def _invoke(
        self,
        input_data: AdapterInput,
        ctx: ProviderContext[Any],
    ) -> NormalizedAIResponse:
        resolved = self._resolve_prompt(input_data)
        kwargs: dict[str, Any] = {
            "model": ctx.model,
            "max_tokens": resolved.max_tokens or self._default_max_tokens,
            "messages": [{"role": "user", "content": resolved.prompt}],
            "timeout": ctx.timeout_s,
        }
        if resolved.system is not None:
            kwargs["system"] = resolved.system
        if resolved.temperature is not None:
            kwargs["temperature"] = resolved.temperature

        create_fn = self._client.messages.create
        if asyncio.iscoroutinefunction(create_fn):
            raw = await create_fn(**kwargs)
        else:
            raw = await asyncio.to_thread(create_fn, **kwargs)
            if inspect.isawaitable(raw):
                raw = await raw

        text = ""
        for block in getattr(raw, "content", []) or []:
            if getattr(block, "type", None) == "text":
                text = getattr(block, "text", "") or ""
                break

        usage_obj = getattr(raw, "usage", None)
        usage = None
        if usage_obj is not None:
            in_tok = getattr(usage_obj, "input_tokens", None)
            out_tok = getattr(usage_obj, "output_tokens", None)
            total = (in_tok + out_tok) if (in_tok is not None and out_tok is not None) else None
            usage = NormalizedUsage(input_tokens=in_tok, output_tokens=out_tok, total_tokens=total)

        return NormalizedAIResponse(text=text, usage=usage, raw=raw)


class _HttpStatusError(Exception):
    def __init__(self, status: int, headers: Mapping[str, str], message: str) -> None:
        super().__init__(message)
        self.status = status
        self.headers = headers


class GeminiRestAdapter(BaseProviderAdapter):
    """Zero-dependency Google Gemini REST adapter using stdlib `urllib`."""

    def __init__(
        self,
        *,
        model: str,
        id: str = "gemini",
        api_key: str | None = None,
        base_url: str = "https://generativelanguage.googleapis.com/v1beta",
        timeout_ms: float | None = None,
        max_retries: int | None = None,
    ) -> None:
        super().__init__(id=id, model=model, timeout_ms=timeout_ms, max_retries=max_retries)
        self._api_key = api_key
        self._base_url = base_url

    def _sync_post(self, url: str, payload: dict[str, Any], api_key: str, timeout_s: float) -> dict[str, Any]:
        req = urllib.request.Request(
            url,
            data=json.dumps(payload).encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "x-goog-api-key": api_key,
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout_s) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as err:
            hdrs = {k: v for k, v in err.headers.items()} if err.headers else {}
            raise _HttpStatusError(err.code, hdrs, f"HTTP {err.code}") from err

    async def _invoke(
        self,
        input_data: AdapterInput,
        ctx: ProviderContext[Any],
    ) -> NormalizedAIResponse:
        key = self._api_key if self._api_key is not None else os.environ.get("GEMINI_API_KEY", "")
        if not key:
            raise _HttpStatusError(401, {}, "Missing GEMINI_API_KEY")

        resolved = self._resolve_prompt(input_data)
        payload: dict[str, Any] = {
            "contents": [{"parts": [{"text": resolved.prompt}]}],
        }
        if resolved.system:
            payload["systemInstruction"] = {"parts": [{"text": resolved.system}]}
        if resolved.max_tokens is not None or resolved.temperature is not None:
            gen_cfg: dict[str, Any] = {}
            if resolved.max_tokens is not None:
                gen_cfg["maxOutputTokens"] = resolved.max_tokens
            if resolved.temperature is not None:
                gen_cfg["temperature"] = resolved.temperature
            payload["generationConfig"] = gen_cfg

        url = f"{self._base_url}/models/{ctx.model}:generateContent"
        raw = await asyncio.to_thread(self._sync_post, url, payload, key, ctx.timeout_s)

        text_parts: list[str] = []
        candidates = raw.get("candidates") or []
        if candidates:
            parts = (candidates[0].get("content") or {}).get("parts") or []
            for part in parts:
                if isinstance(part, Mapping) and not part.get("thought") and isinstance(part.get("text"), str):
                    text_parts.append(part["text"])
        text = "".join(text_parts)

        usage_meta = raw.get("usageMetadata")
        usage = (
            NormalizedUsage(
                input_tokens=usage_meta.get("promptTokenCount"),
                output_tokens=usage_meta.get("candidatesTokenCount"),
                total_tokens=usage_meta.get("totalTokenCount"),
            )
            if isinstance(usage_meta, dict)
            else None
        )
        return NormalizedAIResponse(text=text, usage=usage, raw=raw)


class LangChainAdapter(BaseProviderAdapter):
    """Adapter for LangChain runnables and chat models (`ainvoke` or `invoke`)."""

    def __init__(
        self,
        runnable: Any,
        *,
        model: str,
        id: str = "langchain",
        timeout_ms: float | None = None,
        max_retries: int | None = None,
    ) -> None:
        super().__init__(id=id, model=model, timeout_ms=timeout_ms, max_retries=max_retries)
        self._runnable = runnable

    async def _invoke(
        self,
        input_data: AdapterInput,
        ctx: ProviderContext[Any],
    ) -> NormalizedAIResponse:
        resolved = self._resolve_prompt(input_data)
        composed = f"{resolved.system}\n\n{resolved.prompt}" if resolved.system else resolved.prompt

        ainvoke = getattr(self._runnable, "ainvoke", None)
        if callable(ainvoke):
            raw = await ainvoke(composed)
        else:
            raw = await asyncio.to_thread(self._runnable.invoke, composed)

        content = getattr(raw, "content", raw)
        text = content if isinstance(content, str) else json.dumps(content)
        usage_meta = getattr(raw, "usage_metadata", None)
        usage = (
            NormalizedUsage(
                input_tokens=usage_meta.get("input_tokens"),
                output_tokens=usage_meta.get("output_tokens"),
                total_tokens=usage_meta.get("total_tokens"),
            )
            if isinstance(usage_meta, dict)
            else None
        )
        return NormalizedAIResponse(text=text, usage=usage, raw=raw)


class AdapterRegistry:
    """Registry for custom Python provider adapter factories."""

    def __init__(self) -> None:
        self._factories: dict[str, Callable[[dict[str, Any]], AdapterProvider]] = {}

    def register(
        self,
        name: str,
        factory: Callable[[dict[str, Any]], AdapterProvider],
    ) -> AdapterRegistry:
        self._factories[name] = factory
        return self

    def create(self, name: str, config: dict[str, Any]) -> AdapterProvider:
        factory = self._factories.get(name)
        if factory is None:
            raise KeyError(f'Adapter "{name}" is not registered.')
        return factory(config)


def from_openai(
    client: Any,
    *,
    model: str,
    id: str = "openai",
    timeout_ms: float | None = None,
    max_retries: int | None = None,
) -> AdapterProvider:
    """1-line helper for OpenAI Python SDK clients."""
    return OpenAICompatibleAdapter(
        client, model=model, id=id, timeout_ms=timeout_ms, max_retries=max_retries
    ).to_provider()


def from_groq(
    client: Any,
    *,
    model: str,
    id: str = "groq",
    timeout_ms: float | None = None,
    max_retries: int | None = None,
) -> AdapterProvider:
    """1-line helper for Groq Python SDK clients."""
    return OpenAICompatibleAdapter(
        client, model=model, id=id, timeout_ms=timeout_ms, max_retries=max_retries
    ).to_provider()


def from_xai(
    client: Any,
    *,
    model: str,
    id: str = "xai-grok",
    timeout_ms: float | None = None,
    max_retries: int | None = None,
) -> AdapterProvider:
    """1-line helper for xAI Grok (OpenAI-compatible) clients."""
    return OpenAICompatibleAdapter(
        client, model=model, id=id, timeout_ms=timeout_ms, max_retries=max_retries
    ).to_provider()


def from_anthropic(
    client: Any,
    *,
    model: str,
    id: str = "anthropic",
    max_tokens: int = 1024,
    timeout_ms: float | None = None,
    max_retries: int | None = None,
) -> AdapterProvider:
    """1-line helper for Anthropic Python SDK clients."""
    return AnthropicAdapter(
        client,
        model=model,
        id=id,
        max_tokens=max_tokens,
        timeout_ms=timeout_ms,
        max_retries=max_retries,
    ).to_provider()


def from_gemini(
    *,
    model: str,
    id: str = "gemini",
    api_key: str | None = None,
    base_url: str = "https://generativelanguage.googleapis.com/v1beta",
    timeout_ms: float | None = None,
    max_retries: int | None = None,
) -> AdapterProvider:
    """1-line helper for Google Gemini REST API (zero SDK required)."""
    return GeminiRestAdapter(
        model=model,
        id=id,
        api_key=api_key,
        base_url=base_url,
        timeout_ms=timeout_ms,
        max_retries=max_retries,
    ).to_provider()


def from_langchain(
    runnable: Any,
    *,
    model: str,
    id: str = "langchain",
    timeout_ms: float | None = None,
    max_retries: int | None = None,
) -> AdapterProvider:
    """1-line helper for LangChain runnables and chat models."""
    return LangChainAdapter(
        runnable, model=model, id=id, timeout_ms=timeout_ms, max_retries=max_retries
    ).to_provider()
