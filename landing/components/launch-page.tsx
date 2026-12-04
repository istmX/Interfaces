'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import Image from 'next/image'
import { AnimatePresence, motion, useReducedMotion, type Variants } from 'motion/react'
import {
  IconArrowDown,
  IconArrowUpRight,
  IconBrandGithub,
  IconCheck,
  IconLayersSubtract,
  IconLoader2,
  IconTerminal2,
} from '@tabler/icons-react'
import { WordmarkRippleMatrix } from '@/components/ui/wordmark-ripple-matrix'

const projects = [
  {
    name: 'IstmX UI',
    href: 'https://ui.istmx.xyz/',
    icon: IconLayersSubtract,
    description:
      'A source-first library of animated React and Next.js components, WebGL shaders and full-page blocks. Copy them into your app, or let your AI agent pull them in through the MCP server.',
    tags: ['React & Next.js', 'WebGL shaders', 'MCP server'],
    command: 'npx @istmx/ui add pixel-cat',
    action: 'Browse components',
  },
  {
    name: 'IstmX Skills',
    href: 'https://istmx.dpdns.org/',
    icon: IconTerminal2,
    description:
      'An open-source context engine for AI IDEs. One command scans your project and writes the rules, architecture notes and design tokens that Cursor, Claude Code and Copilot follow.',
    tags: ['5 orchestrators', '14 workflow skills', 'Open source'],
    command: 'npx @istmx/skills init',
    action: 'Explore skills',
  },
] as const

type SignupStatus = 'idle' | 'loading' | 'success' | 'error'

/**
 * Adds an email to the launch list.
 * Replace the body with a real request (route handler, Resend, Loops, Supabase...).
 * Throw on failure so the form can show its error state.
 */
async function joinLaunchList(email: string): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 700))
  void email
}

const FRAME_WIDTH = 1280
const FRAME_HEIGHT = 800

/**
 * Shows the live hero of a real site, scaled down to fit.
 * The page renders at desktop width, so the hero looks exactly as it does on the site.
 * It is inert and ignores pointer events, so the whole card stays one clean link.
 */
function SiteFrame({ src, title }: { src: string; title: string }) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState(0.4)
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const update = () => setScale(el.clientWidth / FRAME_WIDTH)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  return (
    <div
      ref={viewportRef}
      inert
      className="relative aspect-[16/10] w-full overflow-hidden rounded-xl bg-muted shadow-[0_0_0_1px_rgba(15,23,42,0.08)]"
    >
      <iframe
        src={src}
        title={title}
        loading="lazy"
        tabIndex={-1}
        onLoad={() => setLoaded(true)}
        style={{ width: FRAME_WIDTH, height: FRAME_HEIGHT, transform: `scale(${scale})` }}
        className={`pointer-events-none absolute top-0 left-0 origin-top-left border-0 bg-white transition-opacity duration-300 motion-reduce:transition-none ${
          loaded ? 'opacity-100' : 'opacity-0'
        }`}
      />
    </div>
  )
}

/** Renders the IstmX Interfaces holding page: a launch-list hero and a products section. */
export function LaunchPage() {
  const reduceMotion = useReducedMotion()
  const [email, setEmail] = useState('')
  const [status, setStatus] = useState<SignupStatus>('idle')

  // Staged entrance: 100ms stagger, opacity + 4px blur + 12px rise over 300ms.
  // Reduced motion keeps only the opacity cross-fade.
  const container: Variants = { hidden: {}, show: { transition: { staggerChildren: 0.1 } } }
  const item: Variants = reduceMotion
    ? { hidden: { opacity: 0 }, show: { opacity: 1, transition: { duration: 0.3, ease: 'easeOut' } } }
    : {
        hidden: { opacity: 0, y: 12, filter: 'blur(4px)' },
        show: { opacity: 1, y: 0, filter: 'blur(0px)', transition: { duration: 0.3, ease: 'easeOut' } },
      }
  const swapIn = reduceMotion ? { opacity: 0 } : { opacity: 0, y: 12, filter: 'blur(4px)' }
  const swapShown = reduceMotion ? { opacity: 1 } : { opacity: 1, y: 0, filter: 'blur(0px)' }
  const swapOut = reduceMotion
    ? { opacity: 0, transition: { duration: 0.15, ease: 'easeOut' as const } }
    : { opacity: 0, y: -12, filter: 'blur(4px)', transition: { duration: 0.15, ease: 'easeOut' as const } }

  const loading = status === 'loading'

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (loading) return
    setStatus('loading')
    try {
      await joinLaunchList(email.trim())
      setStatus('success')
    } catch {
      setStatus('error')
    }
  }

  return (
    <main className="min-h-svh bg-background">
      <section
        id="top"
        aria-labelledby="hero-title"
        className="relative isolate flex min-h-[min(860px,100svh)] flex-col overflow-hidden bg-(image:--hero-gradient) px-[clamp(20px,6vw,80px)] text-on-hero"
      >
        <WordmarkRippleMatrix
          className="absolute inset-0 z-0 opacity-[0.14]"
          text="ISTMX"
          fontFamily='"Clash Display", sans-serif'
          fontSize={210}
          letterSpacing={14}
          intensity={0.7}
          cellSize={7}
          backgroundDotOpacity={0.08}
          interactive
          invertInLight={false}
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-[18%] left-1/2 z-0 h-105 w-[min(720px,120vw)] -translate-x-1/2 rounded-full bg-primary/30 blur-[120px]"
        />

        <header className="relative z-10 mx-auto flex min-h-16.75 w-full max-w-270 items-center border-b border-on-hero-border sm:min-h-19">
          <a
            href="#top"
            aria-label="IstmX Interfaces home"
            className="inline-flex items-center gap-2 rounded-lg text-sm font-bold tracking-[-0.01em] text-on-hero focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-on-hero"
          >
            <Image
              src="/Blue%20Code%20Cat%20Mascot.png"
              alt=""
              width={40}
              height={40}
              priority
              className="size-9 object-contain"
            />
            <span>
              IstmX <span className="font-[450] text-on-hero-muted">Interfaces</span>
            </span>
          </a>
        </header>

        <motion.div
          variants={container}
          initial="hidden"
          animate="show"
          className="relative z-10 mx-auto flex w-full max-w-270 flex-1 flex-col items-center justify-center pt-12 pb-20 text-center"
        >
          <motion.h1
            id="hero-title"
            variants={item}
            className="font-display text-[clamp(2.25rem,8.4vw,6.25rem)] leading-[1.02] font-semibold tracking-[-0.01em] text-balance text-on-hero [word-spacing:0.12em]"
          >
            Still building.
            <br />
            Almost there.
          </motion.h1>

          <motion.p
            variants={item}
            className="mt-7 max-w-[44ch] text-[clamp(15px,1.3vw,17px)] leading-relaxed text-pretty text-on-hero-muted"
          >
            IstmX Interfaces isn’t live yet. Join the launch list and we’ll email you the day it ships.
          </motion.p>

          <motion.div variants={item} className="mt-9 w-full max-w-110">
            <AnimatePresence mode="wait" initial={false}>
              {status === 'success' ? (
                <motion.div
                  key="success"
                  role="status"
                  initial={swapIn}
                  animate={swapShown}
                  exit={swapOut}
                  transition={{ duration: 0.3, ease: 'easeOut' }}
                  className="flex h-14 items-center justify-center gap-2 rounded-[18px] border border-transparent bg-white/10 text-sm font-medium text-on-hero shadow-[inset_0_0_0_1px_rgba(255,255,255,0.16),0_8px_30px_rgba(3,7,18,0.28)] backdrop-blur-md"
                >
                  <IconCheck size={17} stroke={2} aria-hidden="true" />
                  You’re on the list. We’ll be in touch.
                </motion.div>
              ) : (
                <motion.form
                  key="form"
                  onSubmit={onSubmit}
                  exit={swapOut}
                  className="flex items-center gap-1.5 rounded-[18px] border border-transparent bg-white/10 p-1.5 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.16),0_8px_30px_rgba(3,7,18,0.28)] backdrop-blur-md focus-within:outline-2 focus-within:outline-offset-4 focus-within:outline-on-hero"
                >
                  <label htmlFor="launch-email" className="sr-only">
                    Email address
                  </label>
                  <input
                    id="launch-email"
                    name="email"
                    type="email"
                    required
                    autoComplete="email"
                    inputMode="email"
                    spellCheck={false}
                    placeholder="you@company.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    disabled={loading}
                    aria-invalid={status === 'error'}
                    aria-describedby="launch-note"
                    className="h-11 min-w-0 flex-1 rounded-xl bg-transparent px-3.5 text-sm text-on-hero placeholder:text-on-hero-subtle focus:outline-none disabled:opacity-60"
                  />
                  <motion.button
                    type="submit"
                    disabled={loading}
                    aria-busy={loading}
                    whileTap={reduceMotion || loading ? undefined : { scale: 0.96 }}
                    transition={{ duration: 0.15, ease: 'easeOut' }}
                    className="inline-flex h-11 shrink-0 items-center gap-2 rounded-xl bg-primary pr-3.5 pl-4 text-sm font-medium text-primary-foreground shadow-[inset_0_1px_0_rgba(255,255,255,0.25),0_4px_14px_var(--primary-glow)] transition-[background-color,opacity] duration-150 hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-70"
                  >
                    Notify me
                    {loading && (
                      <IconLoader2 size={16} stroke={1.75} aria-hidden="true" className="motion-safe:animate-spin" />
                    )}
                  </motion.button>
                </motion.form>
              )}
            </AnimatePresence>

            {status === 'success' ? null : status === 'error' ? (
              <p id="launch-note" role="alert" className="mt-3 text-xs text-red-200">
                We couldn’t add you. Check your email address and try again.
              </p>
            ) : (
              <p id="launch-note" className="mt-3 text-xs text-on-hero-subtle">
                One email on launch day. Nothing else.
              </p>
            )}
          </motion.div>

          <motion.div variants={item} className="mt-9">
            <a
              href="#products"
              className="group inline-flex h-11 items-center gap-3 rounded-full bg-foreground pr-1.5 pl-5 text-[13px] font-medium text-white shadow-[inset_0_0_0_1px_rgba(255,255,255,0.12),0_10px_28px_-8px_rgba(3,7,18,0.6)] transition-[scale,background-color] duration-150 ease-out hover:bg-[#16213a] focus-visible:outline-2 focus-visible:outline-offset-3 focus-visible:outline-primary active:scale-[0.96] motion-reduce:active:scale-100"
            >
              Try our other projects
              <span className="grid size-8 place-items-center rounded-full bg-white/12 transition-[translate] duration-200 ease-out group-hover:translate-y-0.5 motion-reduce:transition-none motion-reduce:group-hover:translate-y-0">
                <IconArrowDown size={15} stroke={1.75} aria-hidden="true" />
              </span>
            </a>
          </motion.div>
        </motion.div>
      </section>

      <section
        id="products"
        aria-labelledby="products-title"
        className="mx-auto w-[min(100%-2.5rem,960px)] scroll-mt-4 pt-20 pb-20 sm:pt-28"
      >
        <h2
          id="products-title"
          className="max-w-[18ch] font-display text-[clamp(1.9rem,4.6vw,3rem)] leading-[1.08] font-medium tracking-[-0.02em] text-balance text-foreground [word-spacing:0.08em]"
        >
          Try what we’ve already built.
        </h2>
        <p className="mt-4 max-w-[52ch] text-[15px] leading-relaxed text-pretty text-foreground-muted">
          Two projects for developers and AI agents. Use them today while the rest comes together.
        </p>

        <div className="mt-12 grid gap-5 md:grid-cols-2">
          {projects.map(({ name, href, icon: Icon, description, tags, command, action }) => (
            <article
              key={name}
              className="group relative flex flex-col rounded-[20px] border border-transparent bg-surface p-2 shadow-[0_0_0_1px_rgba(15,23,42,0.06),0_1px_2px_rgba(15,23,42,0.04)] transition-[translate,box-shadow] duration-200 ease-out hover:-translate-y-0.5 hover:shadow-[0_0_0_1px_rgba(48,115,240,0.3),0_18px_40px_-14px_rgba(48,115,240,0.3)] motion-reduce:transition-none motion-reduce:hover:translate-y-0"
            >
              <SiteFrame src={href} title={`${name} homepage preview`} />

              <div className="flex flex-1 flex-col px-3 pt-5 pb-3">
                <div className="flex items-center gap-2.5">
                  <span className="grid size-8 place-items-center rounded-lg bg-background text-primary shadow-[0_0_0_1px_rgba(15,23,42,0.06),0_1px_2px_rgba(15,23,42,0.06)]">
                    <Icon size={17} stroke={1.75} aria-hidden="true" />
                  </span>
                  <h3 className="text-base font-semibold tracking-[-0.01em] text-foreground">
                    <a
                      href={href}
                      target="_blank"
                      rel="noreferrer"
                      className="after:absolute after:inset-0 after:z-10 after:rounded-[20px] focus-visible:after:outline-2 focus-visible:after:outline-offset-4 focus-visible:after:outline-primary"
                    >
                      {name}
                      <span className="sr-only"> (opens in a new tab)</span>
                    </a>
                  </h3>
                </div>

                <p className="mt-3 text-[13.5px] leading-relaxed text-pretty text-foreground-muted">{description}</p>

                <ul className="mt-4 flex flex-wrap gap-1.5">
                  {tags.map((tag) => (
                    <li
                      key={tag}
                      className="rounded-full bg-background px-2.5 py-1 text-[11px] font-medium text-foreground-muted shadow-[0_0_0_1px_rgba(15,23,42,0.07)]"
                    >
                      {tag}
                    </li>
                  ))}
                </ul>

                <div className="mt-auto pt-6">
                  <div className="flex items-center justify-between gap-3 border-t border-border-subtle pt-4">
                    <code className="min-w-0 truncate rounded-md bg-background px-2 py-1 font-mono text-[11px] text-foreground-muted shadow-[0_0_0_1px_rgba(15,23,42,0.07)]">
                      {command}
                    </code>
                    <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-foreground transition-colors duration-150 group-hover:text-primary">
                      {action}
                      <IconArrowUpRight
                        size={15}
                        stroke={1.75}
                        aria-hidden="true"
                        className="transition-[translate] duration-200 ease-out group-hover:translate-x-0.5 group-hover:-translate-y-0.5 motion-reduce:transition-none motion-reduce:group-hover:translate-x-0 motion-reduce:group-hover:translate-y-0"
                      />
                    </span>
                  </div>
                </div>
              </div>
            </article>
          ))}
        </div>
      </section>

      <footer className="border-t border-border-subtle">
        <div className="mx-auto flex w-[min(100%-2.5rem,960px)] items-center justify-between gap-4 py-6 text-xs text-foreground-muted">
          <p>© 2026 IstmX</p>
          <a
            href="https://github.com/istmX/Interfaces"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 rounded-md transition-colors duration-150 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary"
          >
            <IconBrandGithub size={15} stroke={1.75} aria-hidden="true" />
            GitHub
            <span className="sr-only">(opens in a new tab)</span>
          </a>
        </div>
      </footer>
    </main>
  )
}