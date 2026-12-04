"use client";

import * as React from "react";
import Image from "next/image";
import { AnimatePresence, motion } from "motion/react";
import {
  IconBrandGithub,
  IconChevronDown,
  IconCpu,
  IconLayersSubtract,
  IconMenu2,
  IconPalette,
  IconSearch,
  IconX,
} from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface ProductItem {
  title: string;
  description: string;
  href: string;
  icon: React.ComponentType<{ className?: string; stroke?: number }>;
}

const PRODUCTS: ProductItem[] = [
  {
    title: "IstmX Interfaces",
    description: "Source-first AI load balancers, rate limiters, and reliability primitives.",
    href: "#showcase",
    icon: IconLayersSubtract,
  },
  {
    title: "IstmX UI",
    description: "Motion-driven React and Tailwind component library for product teams.",
    href: "#products",
    icon: IconPalette,
  },
  {
    title: "IstmX AI Kit",
    description: "Agent skills, registry manifests, and MCP tooling for coding agents.",
    href: "#mcp",
    icon: IconCpu,
  },
];

const NAV_LINKS = [
  { label: "Docs", href: "#docs" },
  { label: "AI Kit", href: "#integrations" },
  { label: "MCP", href: "#mcp" },
] as const;

export function Navbar() {
  const [scrolled, setScrolled] = React.useState(false);
  const [hoveredItem, setHoveredItem] = React.useState<string | null>(null);
  const [productsOpen, setProductsOpen] = React.useState(false);
  const [mobileOpen, setMobileOpen] = React.useState(false);
  const [commandOpen, setCommandOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const closeTimeoutRef = React.useRef<number | null>(null);

  React.useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandOpen((prev) => !prev);
      } else if (e.key === "Escape") {
        setCommandOpen(false);
        setProductsOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const openProducts = () => {
    if (closeTimeoutRef.current) window.clearTimeout(closeTimeoutRef.current);
    setProductsOpen(true);
    setHoveredItem("Products");
  };

  const scheduleCloseProducts = () => {
    closeTimeoutRef.current = window.setTimeout(() => {
      setProductsOpen(false);
    }, 120);
  };

  const filteredCommands = PRODUCTS.filter(
    (item) =>
      item.title.toLowerCase().includes(query.toLowerCase()) ||
      item.description.toLowerCase().includes(query.toLowerCase())
  );

  return (
    <>
      <header className="fixed inset-x-0 top-0 z-50 px-4 pt-3 sm:px-6">
        <div
          className={cn(
            "mx-auto flex w-full max-w-6xl items-center justify-between gap-4 rounded-2xl px-4 py-2.5 transition-all duration-300",
            scrolled
              ? "border border-border/80 bg-background/90 shadow-[0_12px_36px_-12px_rgba(8,22,58,0.14)] backdrop-blur-xl"
              : "border border-transparent bg-transparent"
          )}
        >
          <a
            href="#"
            className={cn(
              "group flex shrink-0 items-center gap-2.5 transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary",
              scrolled ? "text-foreground" : "text-on-hero"
            )}
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-on-hero/10 p-1 backdrop-blur-sm">
              <Image
                src="/logo.png"
                alt="IstmX Interfaces logo"
                width={28}
                height={28}
                className="h-6 w-6 object-contain"
                priority
              />
            </span>
            <span className="font-display text-base font-semibold tracking-tight sm:text-lg">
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

          {/* Centered Floating Pill Navigation: Docs · AI Kit · MCP · Products */}
          <nav
            aria-label="Primary"
            onMouseLeave={() => {
              setHoveredItem(null);
              scheduleCloseProducts();
            }}
            className={cn(
              "relative hidden items-center gap-1 rounded-full p-1 text-sm md:flex",
              scrolled
                ? "border border-border bg-surface/90"
                : "border border-on-hero-border bg-on-hero-surface backdrop-blur-md"
            )}
          >
            {NAV_LINKS.map((link) => (
              <a
                key={link.label}
                href={link.href}
                onMouseEnter={() => {
                  setHoveredItem(link.label);
                  setProductsOpen(false);
                }}
                className={cn(
                  "relative z-10 rounded-full px-3.5 py-1.5 font-medium whitespace-nowrap transition-colors duration-150",
                  scrolled
                    ? "text-foreground-muted hover:text-foreground"
                    : "text-on-hero-muted hover:text-on-hero"
                )}
              >
                {hoveredItem === link.label && (
                  <motion.span
                    layoutId="nav-pill-bg"
                    transition={{ type: "spring", stiffness: 420, damping: 32 }}
                    className={cn(
                      "absolute inset-0 -z-10 rounded-full",
                      scrolled ? "bg-background shadow-xs" : "bg-on-hero/15"
                    )}
                  />
                )}
                {link.label}
              </a>
            ))}

            <div
              className="relative"
              onMouseEnter={openProducts}
              onMouseLeave={scheduleCloseProducts}
            >
              <button
                type="button"
                onClick={() => setProductsOpen((v) => !v)}
                aria-expanded={productsOpen}
                className={cn(
                  "relative z-10 flex cursor-pointer items-center gap-1 rounded-full px-3.5 py-1.5 font-medium transition-colors duration-150",
                  scrolled
                    ? "text-foreground-muted hover:text-foreground"
                    : "text-on-hero-muted hover:text-on-hero"
                )}
              >
                {hoveredItem === "Products" && (
                  <motion.span
                    layoutId="nav-pill-bg"
                    transition={{ type: "spring", stiffness: 420, damping: 32 }}
                    className={cn(
                      "absolute inset-0 -z-10 rounded-full",
                      scrolled ? "bg-background shadow-xs" : "bg-on-hero/15"
                    )}
                  />
                )}
                <span>Products</span>
                <IconChevronDown
                  className={cn(
                    "h-3.5 w-3.5 transition-transform duration-200",
                    productsOpen && "rotate-180"
                  )}
                  stroke={2}
                />
              </button>

              <AnimatePresence>
                {productsOpen && (
                  <motion.div
                    initial={{ opacity: 0, y: 8, scale: 0.98 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: 6, scale: 0.98 }}
                    transition={{ duration: 0.16, ease: "easeOut" }}
                    onMouseEnter={openProducts}
                    onMouseLeave={scheduleCloseProducts}
                    className="absolute right-0 top-full mt-3 w-[360px] rounded-2xl border border-border bg-background p-2.5 text-left shadow-[0_24px_60px_-15px_rgba(8,22,58,0.22)]"
                  >
                    <div className="grid gap-1">
                      {PRODUCTS.map((item) => {
                        const Icon = item.icon;
                        return (
                          <a
                            key={item.title}
                            href={item.href}
                            onClick={() => setProductsOpen(false)}
                            className="group flex items-start gap-3 rounded-xl p-2.5 transition-colors hover:bg-surface"
                          >
                            <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border bg-surface text-primary transition-colors group-hover:border-primary/30 group-hover:bg-primary/10">
                              <Icon className="h-4 w-4" stroke={1.9} />
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="text-sm font-semibold text-foreground">
                                {item.title}
                              </div>
                              <p className="mt-0.5 text-xs leading-relaxed text-foreground-muted">
                                {item.description}
                              </p>
                            </div>
                          </a>
                        );
                      })}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </nav>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setCommandOpen(true)}
              aria-label="Search docs and products (Command K)"
              className={cn(
                "hidden h-8.5 cursor-pointer items-center gap-2 rounded-full border px-3 text-xs transition-colors lg:inline-flex",
                scrolled
                  ? "border-border bg-surface text-foreground-muted hover:border-primary/40 hover:text-foreground"
                  : "border-on-hero-border bg-on-hero-surface text-on-hero-muted hover:border-primary-highlight/50 hover:text-on-hero"
              )}
            >
              <IconSearch className="h-3.5 w-3.5" stroke={2} />
              <span>Search</span>
              <kbd className="rounded bg-black/15 px-1.5 py-0.5 font-mono text-[10px]">
                ⌘K
              </kbd>
            </button>

            <a
              href="https://github.com/istmX/Interfaces"
              target="_blank"
              rel="noreferrer"
              aria-label="Open GitHub repository"
              className={cn(
                "inline-flex h-8.5 w-8.5 items-center justify-center rounded-full transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
                scrolled
                  ? "text-foreground-muted hover:bg-muted hover:text-foreground"
                  : "text-on-hero-muted hover:bg-on-hero/10 hover:text-on-hero"
              )}
            >
              <IconBrandGithub className="h-4.5 w-4.5" stroke={1.8} />
            </a>

            <Button
              variant="primary"
              size="sm"
              className="hidden rounded-full px-4 sm:inline-flex"
              onClick={() => {
                document.getElementById("showcase")?.scrollIntoView({ behavior: "smooth" });
              }}
            >
              Get started
            </Button>

            <button
              type="button"
              onClick={() => setMobileOpen((v) => !v)}
              aria-label="Toggle navigation menu"
              className={cn(
                "inline-flex h-8.5 w-8.5 items-center justify-center rounded-full md:hidden",
                scrolled ? "text-foreground" : "text-on-hero"
              )}
            >
              {mobileOpen ? <IconX className="h-5 w-5" /> : <IconMenu2 className="h-5 w-5" />}
            </button>
          </div>
        </div>

        <AnimatePresence>
          {mobileOpen && (
            <motion.div
              initial={{ opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              className="mx-auto mt-2 max-w-6xl rounded-2xl border border-border bg-background p-4 shadow-xl md:hidden"
            >
              <div className="grid gap-1.5">
                {NAV_LINKS.map((link) => (
                  <a
                    key={link.label}
                    href={link.href}
                    onClick={() => setMobileOpen(false)}
                    className="rounded-xl px-3 py-2 text-sm font-medium text-foreground hover:bg-surface"
                  >
                    {link.label}
                  </a>
                ))}
                <div className="my-1 border-t border-border" />
                {PRODUCTS.map((item) => (
                  <a
                    key={item.title}
                    href={item.href}
                    onClick={() => setMobileOpen(false)}
                    className="rounded-xl px-3 py-2 text-sm font-medium text-foreground-muted hover:bg-surface hover:text-foreground"
                  >
                    {item.title}
                  </a>
                ))}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </header>

      <AnimatePresence>
        {commandOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setCommandOpen(false)}
            className="fixed inset-0 z-[60] flex items-start justify-center bg-black/50 px-4 pt-24 backdrop-blur-xs"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: -8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: -8 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-lg overflow-hidden rounded-2xl border border-border bg-background shadow-2xl"
            >
              <div className="flex items-center gap-3 border-b border-border px-4 py-3">
                <IconSearch className="h-4 w-4 text-foreground-subtle" />
                <input
                  autoFocus
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Jump to Docs, AI Kit, MCP, or Products..."
                  className="w-full bg-transparent text-sm text-foreground outline-none placeholder:text-foreground-subtle"
                />
                <button
                  type="button"
                  onClick={() => setCommandOpen(false)}
                  className="rounded-md border border-border px-1.5 py-0.5 font-mono text-[10px] text-foreground-muted"
                >
                  ESC
                </button>
              </div>
              <div className="max-h-72 overflow-y-auto p-2">
                {filteredCommands.map((item) => {
                  const Icon = item.icon;
                  return (
                    <a
                      key={item.title}
                      href={item.href}
                      onClick={() => setCommandOpen(false)}
                      className="flex items-center gap-3 rounded-xl px-3 py-2.5 transition-colors hover:bg-surface"
                    >
                      <Icon className="h-4 w-4 text-primary" stroke={1.9} />
                      <div>
                        <div className="text-sm font-medium text-foreground">{item.title}</div>
                        <div className="text-xs text-foreground-muted">{item.description}</div>
                      </div>
                    </a>
                  );
                })}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
