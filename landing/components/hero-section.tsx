"use client";

import * as React from "react";
import Image from "next/image";
import { AnimatePresence, motion, stagger } from "motion/react";
import {
  IconArrowRight,
  IconBrandGithub,
  IconBrandPython,
  IconBrandTypescript,
  IconCheck,
  IconCopy,
} from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { CodeHighlighter } from "@/components/ui/code-highlighter";
import { cn } from "@/lib/utils";

type LangTab = "ts" | "py";

const CODE_SNIPPETS: Record<LangTab, { filename: string; code: string }> = {
  ts: {
    filename: "ai/fallback.ts",
    code: `import { createFallback } from "@/interfaces/model-fallback";

export const ai = createFallback({
  providers: [
    { id: "bedrock-claude", model: "anthropic.claude-3-5-sonnet" },
    { id: "openai-gpt4o", model: "gpt-4o", timeoutMs: 4500 },
  ],
  retry: { maxAttempts: 2, backoffMs: 250 },
  classifyError: (err) => (err.status === 401 ? "fatal" : "retryable"),
});

const response = await ai.generate({
  prompt: "Summarize the incident timeline.",
});`,
  },
  py: {
    filename: "ai/fallback.py",
    code: `from interfaces.model_fallback import FallbackClient, ProviderConfig

ai = FallbackClient(
    providers=[
        ProviderConfig(id="bedrock", model="anthropic.claude-3-5-sonnet"),
        ProviderConfig(id="openai", model="gpt-4o", timeout_s=4.5),
    ],
    max_attempts=2,
    backoff_ms=250,
)

response = await ai.generate("Summarize the incident timeline.")`,
  },
};

const NAV_LINKS = [
  { label: "Interfaces", href: "#interfaces" },
  { label: "AI Kit", href: "#ai-kit" },
  { label: "Examples", href: "#examples" },
  { label: "Docs", href: "#docs" },
  { label: "Changelog", href: "#changelog" },
] as const;

const HEADLINE_WORDS = ["AI", "primitives", "you", "actually", "own."] as const;
const INSTALL_CMD = "npx @istmx/interfaces add model-fallback";

const enterGroupVariants = {
  hidden: { opacity: 0, y: 12, filter: "blur(4px)" },
  visible: {
    opacity: 1,
    y: 0,
    filter: "blur(0px)",
    transition: { duration: 0.3, ease: "easeOut" as const },
  },
};

const enterWordVariants = {
  hidden: { opacity: 0, y: 10, filter: "blur(4px)" },
  visible: {
    opacity: 1,
    y: 0,
    filter: "blur(0px)",
    transition: { duration: 0.28, ease: "easeOut" as const },
  },
};

export function HeroSection() {
  const [lang, setLang] = React.useState<LangTab>("ts");
  const [copied, setCopied] = React.useState(false);
  const [scrolled, setScrolled] = React.useState(false);
  const [hoveredNav, setHoveredNav] = React.useState<string | null>(null);
  const copyTimeoutRef = React.useRef<number | null>(null);

  const currentSnippet = CODE_SNIPPETS[lang];

  React.useEffect(() => {
    const onScroll = () => {
      setScrolled(window.scrollY > 24);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(INSTALL_CMD);
      setCopied(true);
      if (copyTimeoutRef.current) {
        window.clearTimeout(copyTimeoutRef.current);
      }
      copyTimeoutRef.current = window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="w-full bg-background text-foreground">
      {/* Full-Width Connected Transparent Sticky Navbar */}
      <header
        className={cn(
          "fixed inset-x-0 top-0 z-50 transition-[background-color,border-color] duration-200",
          scrolled
            ? "border-b border-border bg-background"
            : "border-b border-transparent bg-transparent"
        )}
      >
        <div className="mx-auto grid w-full max-w-6xl grid-cols-[1fr_auto] items-center gap-4 px-6 py-3.5 md:grid-cols-[1fr_auto_1fr]">
          <a
            href="#"
            className={cn(
              "group flex w-fit items-center gap-2.5 transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary",
              scrolled ? "text-foreground" : "text-on-hero"
            )}
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center">
              <Image
                src="/logo.png"
                alt="IstmX Interfaces logo"
                width={32}
                height={32}
                className="h-8 w-8 object-contain"
                priority
              />
            </span>
            <span className="font-display text-lg font-semibold tracking-tight">
              IstmX{" "}
              <span
                className={cn(
                  "font-normal transition-colors duration-200",
                  scrolled ? "text-foreground-muted" : "text-on-hero-muted"
                )}
              >
                Interfaces
              </span>
            </span>
          </a>

          <nav
            aria-label="Primary"
            onMouseLeave={() => setHoveredNav(null)}
            className="hidden items-center justify-center gap-6 text-sm md:flex"
          >
            {NAV_LINKS.map((link) => {
              const isHovered = hoveredNav === link.label;
              return (
                <a
                  key={link.label}
                  href={link.href}
                  onMouseEnter={() => setHoveredNav(link.label)}
                  className={cn(
                    "relative py-1 font-medium whitespace-nowrap transition-colors duration-150",
                    scrolled
                      ? "text-foreground-muted hover:text-foreground"
                      : "text-on-hero-muted hover:text-on-hero"
                  )}
                >
                  <span>{link.label}</span>
                  {isHovered && (
                    <motion.span
                      layoutId="nav-active-line"
                      transition={{
                        type: "spring",
                        duration: 0.3,
                        bounce: 0,
                      }}
                      className={cn(
                        "absolute inset-x-0 -bottom-0.5 h-0.5 rounded-full",
                        scrolled ? "bg-primary" : "bg-primary-highlight"
                      )}
                    />
                  )}
                </a>
              );
            })}
          </nav>

          <div className="flex items-center justify-end gap-2.5">
            <a
              href="#interfaces"
              aria-label="Open GitHub repository"
              className={cn(
                "inline-flex h-9 w-9 items-center justify-center rounded-full transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
                scrolled
                  ? "text-foreground-muted hover:bg-muted hover:text-foreground"
                  : "text-on-hero-muted hover:bg-on-hero/10 hover:text-on-hero"
              )}
            >
              <IconBrandGithub className="h-4.5 w-4.5" stroke={1.8} />
            </a>
            <Button variant="primary" size="sm" className="rounded-full px-4">
              Get started
            </Button>
          </div>
        </div>
      </header>

      <main className="w-full">
        {/* Section 1: Full-Viewport Hero with Isolated Gradient */}
        <section
          className="relative flex min-h-dvh w-full flex-col items-center justify-center px-6 pt-16 pb-16 text-center"
          style={{ backgroundImage: "var(--hero-gradient)" }}
        >
          <motion.div
            initial="hidden"
            animate="visible"
            variants={{
              hidden: {},
              visible: {
                transition: { delayChildren: stagger(0.1) },
              },
            }}
            className="relative z-10 mx-auto flex w-full max-w-3xl flex-col items-center"
          >
            {/* Word-by-word Display Headline */}
            <motion.h1
              variants={{
                hidden: {},
                visible: {
                  transition: { delayChildren: stagger(0.08) },
                },
              }}
              className="max-w-3xl text-balance font-display text-4xl font-semibold leading-[1.06] tracking-[-0.02em] text-on-hero sm:text-6xl"
            >
              {HEADLINE_WORDS.map((word, index) => (
                <React.Fragment key={word}>
                  <motion.span
                    variants={enterWordVariants}
                    className="inline-block"
                  >
                    {word}
                  </motion.span>
                  {index < HEADLINE_WORDS.length - 1 && " "}
                </React.Fragment>
              ))}
            </motion.h1>

            {/* Compact, Plain Subheadline */}
            <motion.p
              variants={enterGroupVariants}
              className="mt-4 max-w-[48ch] text-pretty text-sm leading-[1.55] text-on-hero-muted sm:text-base"
            >
              Production-tested TypeScript and Python implementations you
              install straight into your repo—zero SDK lock-in.
            </motion.p>

            {/* Primary CTA + Fixed-Width CLI Copy Button */}
            <motion.div
              variants={enterGroupVariants}
              className="mt-7 flex flex-wrap items-center justify-center gap-3"
            >
              <Button
                variant="primary"
                size="md"
                className="gap-2 rounded-full px-5 font-medium"
              >
                Get started free
                <IconArrowRight className="h-4 w-4" stroke={2.2} />
              </Button>

              <motion.button
                type="button"
                onClick={handleCopy}
                aria-label={copied ? "Copied CLI command" : "Copy CLI command"}
                whileTap={{ scale: 0.96 }}
                transition={{ duration: 0.15, ease: "easeOut" }}
                className="inline-flex h-10 cursor-pointer select-none items-center gap-2.5 rounded-full border border-on-hero-border bg-on-hero-surface px-4 font-mono text-xs text-on-hero backdrop-blur-md transition-[background-color,border-color] duration-150 hover:border-primary-highlight/50 hover:bg-on-hero/15 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-highlight"
              >
                <span className="text-on-hero-subtle">$</span>
                <span>{INSTALL_CMD}</span>
                <span
                  aria-hidden="true"
                  className="relative inline-flex h-4 w-4 shrink-0 items-center justify-center"
                >
                  <AnimatePresence mode="wait" initial={false}>
                    {copied ? (
                      <motion.span
                        key="check"
                        initial={{
                          opacity: 0,
                          scale: 0.65,
                          filter: "blur(2px)",
                        }}
                        animate={{
                          opacity: 1,
                          scale: 1,
                          filter: "blur(0px)",
                        }}
                        exit={{
                          opacity: 0,
                          scale: 0.65,
                          filter: "blur(2px)",
                        }}
                        transition={{ duration: 0.16, ease: "easeOut" }}
                        className="inline-flex text-primary-highlight"
                      >
                        <IconCheck className="h-4 w-4" stroke={2.2} />
                      </motion.span>
                    ) : (
                      <motion.span
                        key="copy"
                        initial={{
                          opacity: 0,
                          scale: 0.65,
                          filter: "blur(2px)",
                        }}
                        animate={{
                          opacity: 1,
                          scale: 1,
                          filter: "blur(0px)",
                        }}
                        exit={{
                          opacity: 0,
                          scale: 0.65,
                          filter: "blur(2px)",
                        }}
                        transition={{ duration: 0.16, ease: "easeOut" }}
                        className="inline-flex text-on-hero-muted"
                      >
                        <IconCopy className="h-4 w-4" stroke={1.8} />
                      </motion.span>
                    )}
                  </AnimatePresence>
                </span>
              </motion.button>
            </motion.div>
          </motion.div>

          {/* Subtle blur fade at the bottom edge of the hero gradient */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-24 bg-gradient-to-b from-transparent to-background backdrop-blur-[2px]"
          />
        </section>

        {/* Section 2: Clean White Showcase */}
        <section
          id="interfaces"
          className="w-full bg-background px-6 py-20 sm:py-24"
        >
          <div className="mx-auto w-full max-w-3xl">
            <div className="mb-8 text-center">
              <h2 className="font-display text-2xl font-semibold tracking-[-0.015em] text-foreground sm:text-3xl">
                Everything your AI application needs.
              </h2>
              <p className="mx-auto mt-2 max-w-[52ch] text-sm leading-[1.55] text-foreground-muted sm:text-base">
                Modular provider fallback, rate limiting, and backend primitives
                you can read, edit, and ship as your own code.
              </p>
            </div>

            <div className="overflow-hidden rounded-2xl border border-border-code bg-surface-code shadow-[0_24px_64px_-16px_rgba(8,22,58,0.18)]">
              {/* Window Top Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-code bg-surface-code-bar px-4 py-3">
                <div className="flex items-center gap-2.5">
                  <span className="h-2.5 w-2.5 rounded-full bg-primary" />
                  <span className="font-mono text-xs text-on-hero-muted">
                    {currentSnippet.filename}
                  </span>
                </div>

                {/* Language Switcher */}
                <div
                  role="tablist"
                  aria-label="Implementation language"
                  className="flex items-center gap-1 rounded-lg border border-border-code bg-surface-code p-1"
                >
                  {(
                    [
                      {
                        id: "ts",
                        label: "TypeScript",
                        icon: IconBrandTypescript,
                      },
                      { id: "py", label: "Python", icon: IconBrandPython },
                    ] as const
                  ).map((item) => {
                    const Icon = item.icon;
                    const isActive = lang === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="tab"
                        aria-selected={isActive}
                        onClick={() => setLang(item.id)}
                        className={cn(
                          "relative flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors duration-150",
                          isActive
                            ? "text-on-hero"
                            : "text-on-hero-muted hover:text-on-hero"
                        )}
                      >
                        {isActive && (
                          <motion.span
                            layoutId="hero-lang-pill"
                            transition={{
                              type: "spring",
                              duration: 0.4,
                              bounce: 0,
                            }}
                            className="absolute inset-0 rounded-md border border-primary/40 bg-primary/25"
                          />
                        )}
                        <Icon
                          className="relative z-10 h-3.5 w-3.5"
                          stroke={1.9}
                        />
                        <span className="relative z-10">{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Code Highlighter */}
              <div className="min-h-[275px] tabular-nums">
                <CodeHighlighter
                  code={currentSnippet.code}
                  showLineNumbers
                  className="bg-transparent"
                />
              </div>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
