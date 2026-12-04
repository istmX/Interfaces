'use client'

import * as React from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { cn } from '@/lib/utils'

export type GlowCardMode = 'breathe' | 'rotate' | 'static'

/** Props for the IstmX UI ambient glow card. */
export interface GlowCardProps extends React.HTMLAttributes<HTMLDivElement> {
  colors?: string[]
  mode?: GlowCardMode
  blurClassName?: string
  surfaceClassName?: string
  durationSec?: number
}

const DEFAULT_GLOW_COLORS = ['#0ea5e9', '#a855f7', '#ec4899', '#f59e0b']

/** Wraps content in a subtle animated or static gradient glow. */
export const GlowCard = React.forwardRef<HTMLDivElement, GlowCardProps>(
  ({ colors = DEFAULT_GLOW_COLORS, mode = 'breathe', blurClassName, surfaceClassName, durationSec = 5, className, children, ...props }, ref) => {
    const reduceMotion = useReducedMotion()
    const linearGradient = `linear-gradient(115deg, ${colors.join(', ')})`
    const conicGradient = `conic-gradient(from 0deg, ${[...colors, colors[0]].join(', ')})`

    return (
      <div ref={ref} className={cn('group relative inline-flex rounded-2xl p-[1px]', className)} {...props}>
        {mode === 'rotate' ? (
          <div aria-hidden="true" className={cn('pointer-events-none absolute -inset-1.5 overflow-hidden rounded-3xl opacity-85 blur-xl transition-opacity duration-300 group-hover:opacity-100', blurClassName)}>
            <motion.div animate={reduceMotion ? undefined : { rotate: 360 }} transition={reduceMotion ? undefined : { duration: durationSec, repeat: Infinity, ease: 'linear' }} style={{ backgroundImage: conicGradient }} className="absolute -inset-1/2 rounded-full" />
          </div>
        ) : (
          <motion.div aria-hidden="true" animate={reduceMotion || mode === 'static' ? undefined : { opacity: [0.65, 0.95, 0.65], scale: [0.98, 1.02, 0.98] }} transition={reduceMotion || mode === 'static' ? undefined : { duration: durationSec, repeat: Infinity, ease: 'easeInOut' }} style={{ backgroundImage: linearGradient }} className={cn('pointer-events-none absolute -inset-1 rounded-3xl opacity-80 blur-xl transition-opacity duration-300 group-hover:opacity-100', blurClassName)} />
        )}
        <div className={cn('relative z-10 h-full w-full rounded-2xl bg-white p-6 text-zinc-950 shadow-sm dark:bg-zinc-950 dark:text-zinc-50', surfaceClassName)}>{children}</div>
      </div>
    )
  }
)

GlowCard.displayName = 'GlowCard'
