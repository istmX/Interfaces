'use client'

import * as React from 'react'
import { motion, useReducedMotion, type HTMLMotionProps } from 'motion/react'
import { cn } from '@/lib/utils'

const badgeVariants = {
  default: 'border-transparent bg-foreground text-background',
  secondary: 'border-border bg-muted text-foreground',
  outline: 'border-border bg-transparent text-foreground',
  success: 'border-[color-mix(in_oklab,var(--status-success)_32%,var(--border))] bg-[color-mix(in_oklab,var(--status-success-soft)_72%,var(--background))] text-[var(--status-success-strong)]',
  warning: 'border-[color-mix(in_oklab,var(--status-warning)_32%,var(--border))] bg-[color-mix(in_oklab,var(--status-warning-soft)_72%,var(--background))] text-[var(--status-warning-strong)]',
  destructive: 'border-[color-mix(in_oklab,var(--status-error)_32%,var(--border))] bg-[color-mix(in_oklab,var(--status-error-soft)_72%,var(--background))] text-[var(--status-error-strong)]',
} as const

const badgeSizes = {
  sm: 'min-h-5 px-2 text-[10px]',
  md: 'min-h-6 px-2.5 text-xs',
  lg: 'min-h-7 px-3 text-sm',
} as const

export type BadgeVariant = keyof typeof badgeVariants
export type BadgeSize = keyof typeof badgeSizes

export interface BadgeProps extends Omit<HTMLMotionProps<'span'>, 'ref'> {
  variant?: BadgeVariant
  size?: BadgeSize
}

const Badge = React.forwardRef<HTMLSpanElement, BadgeProps>(
  ({ className, variant = 'default', size = 'md', ...props }, ref) => {
    const reduceMotion = useReducedMotion()

    return (
      <motion.span
        {...props}
        ref={ref}
        layout={reduceMotion ? false : 'position'}
        transition={reduceMotion ? { duration: 0 } : { type: 'spring', stiffness: 440, damping: 32 }}
        data-slot="badge"
        data-variant={variant}
        data-size={size}
        whileHover={reduceMotion ? undefined : { y: -1 }}
        className={cn('inline-flex w-fit items-center justify-center whitespace-nowrap rounded-full border font-medium leading-none', badgeSizes[size], badgeVariants[variant], className)}
      />
    )
  },
)

Badge.displayName = 'Badge'

export { Badge, badgeVariants, badgeSizes }
