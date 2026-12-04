"use client";

import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  IconAccessible,
  IconArrowRight,
  IconCheck,
  IconCode,
  IconCopy,
  IconCpu,
  IconLayersSubtract,
  IconPalette,
  IconPlugConnected,
  IconShieldCheck,
} from "@tabler/icons-react";
import { GlowCard } from "@/components/ui/glow-card";
import { Button } from "@/components/ui/button";

const INTEGRATIONS = [
  { name: "OpenAI", detail: "Responses, Chat & Realtime" },
  { name: "Anthropic", detail: "Claude & Prompt Caching" },
  { name: "Google Gemini", detail: "Flash, Pro & Multimodal" },
  { name: "Amazon Bedrock", detail: "Multi-region & Cross-account" },
  { name: "Redis", detail: "Atomic Distributed Quotas" },
  { name: "LangChain & LangGraph", detail: "Optional Framework Adapters" },
  { name: "Next.js", detail: "App Router & Edge-ready TS" },
  { name: "FastAPI", detail: "Async Python Dependencies" },
] as const;

const RELIABILITY_PILLARS = [
  {
    title: "You own every line",
    description:
      "Interfaces copy straight into your project—inspect, modify, remove, or extend modules without fighting a black-box dependency.",
    icon: IconCode,
  },
  {
    title: "Accessible by default",
    description:
      "Every companion UI primitive and documentation surface respects reduced motion, keyboard navigation, and clear contrast ratios.",
    icon: IconAccessible,
  },
  {
    title: "Battle-tested across 8 failure modes",
    description:
      "Verified for distributed Redis consistency, quota race conditions, token reconciliation, mid-stream drops, and circuit recovery.",
    icon: IconShieldCheck,
  },
] as const;

const PRODUCTS = [
  {
    title: "IstmX Interfaces",
    description:
      "Source-first AI reliability, load balancing, rate limiting, and provider routing for TypeScript and Python.",
    cta: "Browse registry",
    href: "#showcase",
    icon: IconLayersSubtract,
  },
  {
    title: "IstmX UI",
    description:
      "Motion-driven React and Tailwind components built with craft, accessible focus states, and clean design tokens.",
    cta: "Explore components",
    href: "#mcp",
    icon: IconPalette,
  },
  {
    title: "IstmX AI Kit & MCP",
    description:
      "Structured agent skills, implementation guides, and MCP tools so coding agents can discover and install Interfaces.",
    cta: "Connect MCP",
    href: "#mcp",
    icon: IconCpu,
  },
] as const;

const INSTALL_CMD = "npx @istmx/interfaces init";

export function LandingSections() {
  const [copied, setCopied] = React.useState(false);
  const timerRef = React.useRef<number | null>(null);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(INSTALL_CMD);
      setCopied(true);
      if (timerRef.current) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  return (
    <>
      {/* Feature Section 1: Built to Integrate */}
      <section
        id="integrations"
        className="w-full border-t border-border bg-surface/60 px-6 py-20 sm:py-24"
      >
        <div className="mx-auto w-full max-w-5xl">
          <div className="flex flex-col justify-between gap-6 md:flex-row md:items-end">
            <div>
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary">
                <IconPlugConnected className="h-4 w-4" stroke={2} />
                Ecosystem Integrations
              </span>
              <h2 className="mt-2 font-display text-2xl font-semibold tracking-[-0.015em] text-foreground sm:text-3xl">
                Drop into the stack you already ship.
              </h2>
            </div>
            <p className="max-w-[44ch] text-sm leading-relaxed text-foreground-muted">
              No framework migration required. Connect native provider SDKs, Redis stores,
              or backend frameworks only where your app needs them.
            </p>
          </div>

          <div className="mt-10 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {INTEGRATIONS.map((item) => (
              <div
                key={item.name}
                className="rounded-2xl border border-border bg-background p-4 transition-colors hover:border-primary/35"
              >
                <div className="text-sm font-semibold text-foreground">{item.name}</div>
                <div className="mt-1 text-xs text-foreground-muted">{item.detail}</div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Feature Section 2: Accessibility, Ownership & Reliability */}
      <section id="docs" className="w-full border-t border-border bg-background px-6 py-20 sm:py-24">
        <div className="mx-auto w-full max-w-5xl">
          <div className="max-w-2xl">
            <h2 className="font-display text-2xl font-semibold tracking-[-0.015em] text-foreground sm:text-3xl">
              Built for ownership, accessibility, and production uptime.
            </h2>
            <p className="mt-2.5 text-sm leading-relaxed text-foreground-muted sm:text-base">
              Every primitive is engineered with clean interfaces, explicit types, and zero
              hidden magic—so both engineers and AI agents can maintain it confidently.
            </p>
          </div>

          <div className="mt-10 grid gap-5 md:grid-cols-3">
            {RELIABILITY_PILLARS.map((item) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.title}
                  className="rounded-2xl border border-border bg-surface p-6"
                >
                  <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-border bg-background text-primary">
                    <Icon className="h-5 w-5" stroke={1.9} />
                  </span>
                  <h3 className="mt-4 font-display text-base font-semibold text-foreground">
                    {item.title}
                  </h3>
                  <p className="mt-2 text-xs leading-relaxed text-foreground-muted">
                    {item.description}
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Explore Our Products & MCP */}
      <section
        id="products"
        className="w-full border-t border-border bg-surface/50 px-6 py-20 sm:py-24"
      >
        <div id="mcp" className="mx-auto w-full max-w-5xl">
          <div className="mb-10 text-center">
            <h2 className="font-display text-2xl font-semibold tracking-[-0.015em] text-foreground sm:text-3xl">
              Explore IstmX Products
            </h2>
            <p className="mx-auto mt-2 max-w-[50ch] text-sm text-foreground-muted sm:text-base">
              Source-first tools designed to work together across backend AI systems,
              frontend interfaces, and coding agents.
            </p>
          </div>

          <div className="grid gap-6 md:grid-cols-3">
            {PRODUCTS.map((product) => {
              const Icon = product.icon;
              return (
                <GlowCard key={product.title} mode="rotate" className="w-full">
                  <div className="flex h-full flex-col justify-between">
                    <div>
                      <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-border bg-surface text-primary">
                        <Icon className="h-5 w-5" stroke={1.9} />
                      </span>
                      <h3 className="mt-4 font-display text-lg font-semibold text-foreground">
                        {product.title}
                      </h3>
                      <p className="mt-2 text-xs leading-relaxed text-foreground-muted">
                        {product.description}
                      </p>
                    </div>

                    <a
                      href={product.href}
                      className="mt-6 inline-flex items-center gap-1.5 text-xs font-semibold text-primary hover:underline"
                    >
                      <span>{product.cta}</span>
                      <IconArrowRight className="h-3.5 w-3.5" stroke={2.2} />
                    </a>
                  </div>
                </GlowCard>
              );
            })}
          </div>
        </div>
      </section>

      {/* Final CTA */}
      <section className="w-full border-t border-border bg-background px-6 py-20 text-center sm:py-24">
        <div className="mx-auto flex w-full max-w-2xl flex-col items-center">
          <h2 className="font-display text-2xl font-semibold tracking-[-0.015em] text-foreground sm:text-4xl">
            Start building with code you own.
          </h2>
          <p className="mt-3 max-w-[46ch] text-sm text-foreground-muted sm:text-base">
            Initialize IstmX Interfaces in your TypeScript or Python repository in seconds.
          </p>

          <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
            <Button
              variant="primary"
              size="md"
              className="gap-2 rounded-full px-5"
              onClick={() => {
                document.getElementById("showcase")?.scrollIntoView({ behavior: "smooth" });
              }}
            >
              Read the docs
              <IconArrowRight className="h-4 w-4" stroke={2.2} />
            </Button>

            <motion.button
              type="button"
              onClick={handleCopy}
              whileTap={{ scale: 0.96 }}
              className="inline-flex h-10 cursor-pointer items-center gap-2.5 rounded-full border border-[#1e293b] bg-[#0b1120] px-4 font-mono text-xs text-white shadow-md transition-colors hover:bg-[#162038]"
            >
              <span className="text-slate-400">$</span>
              <span>{INSTALL_CMD}</span>
              <AnimatePresence mode="wait" initial={false}>
                {copied ? (
                  <motion.span
                    key="check"
                    initial={{ opacity: 0, scale: 0.7 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.7 }}
                    className="text-emerald-400"
                  >
                    <IconCheck className="h-4 w-4" stroke={2.2} />
                  </motion.span>
                ) : (
                  <motion.span
                    key="copy"
                    initial={{ opacity: 0, scale: 0.7 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.7 }}
                    className="text-slate-300"
                  >
                    <IconCopy className="h-4 w-4" stroke={1.8} />
                  </motion.span>
                )}
              </AnimatePresence>
            </motion.button>
          </div>
        </div>
      </section>

      {/* Footer */}
      <footer className="w-full border-t border-border bg-surface px-6 py-10">
        <div className="mx-auto flex w-full max-w-5xl flex-col items-center justify-between gap-4 text-xs text-foreground-muted sm:flex-row">
          <div className="font-medium text-foreground">
            IstmX Interfaces <span className="font-normal text-foreground-subtle">— Source-first AI engineering</span>
          </div>
          <div className="flex flex-wrap items-center gap-6">
            <a href="#docs" className="hover:text-foreground">
              Docs
            </a>
            <a href="#integrations" className="hover:text-foreground">
              AI Kit
            </a>
            <a href="#mcp" className="hover:text-foreground">
              MCP
            </a>
            <a href="#products" className="hover:text-foreground">
              Products
            </a>
            <a
              href="https://github.com/istmX/Interfaces"
              target="_blank"
              rel="noreferrer"
              className="hover:text-foreground"
            >
              GitHub
            </a>
          </div>
        </div>
      </footer>
    </>
  );
}
