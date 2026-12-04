'use client'

import { forwardRef, useEffect, useState } from 'react'
import type { CSSProperties } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { cn } from '@/lib/utils'

const DEFAULT_ITEMS = [
  'an AI Engineer',
  'a Full-Stack Developer',
  'a Student',
  'a Mobile Developer',
]

const DIRECTIONS = {
  up: { enter: 5, exit: -5 },
  down: { enter: -5, exit: 5 },
  left: { enter: 7, exit: -7 },
  right: { enter: -7, exit: 7 },
  none: { enter: 0, exit: 0 },
} as const

export type AnimatedTextEffect = 'blur' | 'shimmer' | 'fade' | 'slide' | 'wave'
export type AnimatedTextDirection = keyof typeof DIRECTIONS
export type AnimatedTextEffectOptions = {
  blur?: { amount?: number }
  fade?: { from?: number }
  slide?: { distance?: number }
  shimmer?: {
    duration?: number
    width?: number
    color?: string
    highlight?: string
  }
  wave?: { amplitude?: number; stagger?: number }
}

export type AnimatedTextProps = {
  items?: string[]
  prefix?: string
  effect?: AnimatedTextEffect
  effects?: AnimatedTextEffect[]
  effectOptions?: AnimatedTextEffectOptions
  scale?: number
  direction?: AnimatedTextDirection
  interval?: number
  cycleInterval?: number
  speed?: number
  className?: string
  textClassName?: string
  onIndexChange?: (index: number, item: string) => void
}

export const AnimatedText = forwardRef<HTMLSpanElement, AnimatedTextProps>(function AnimatedText({
  items = DEFAULT_ITEMS,
  prefix,
  effect = 'blur',
  effects = [effect],
  effectOptions,
  scale,
  direction = 'up',
  interval,
  cycleInterval,
  speed = 0.32,
  className,
  textClassName,
  onIndexChange,
}, ref) {
  const activeInterval = cycleInterval ?? interval ?? 2200
  const [itemIndex, setItemIndex] = useState(0)
  const [isHovered, setIsHovered] = useState(false)
  const shouldReduceMotion = useReducedMotion()
  const values = items.length > 0 ? items : ['']
  const currentItem = values[itemIndex % values.length]
  const offset = DIRECTIONS[direction]
  const activeEffects = new Set(effects)
  const hasBlur = activeEffects.has('blur')
  const hasFade = activeEffects.has('fade') || hasBlur
  const hasSlide = activeEffects.has('slide') || hasBlur
  const blurAmount = Math.max(0, effectOptions?.blur?.amount ?? 5)
  const fadeFrom = Math.min(1, Math.max(0, effectOptions?.fade?.from ?? 0))
  const shimmerDuration = Math.max(0.1, effectOptions?.shimmer?.duration ?? 2.6)
  const shimmerWidth = Math.min(
    80,
    Math.max(5, effectOptions?.shimmer?.width ?? 30),
  )
  const shimmerColor = effectOptions?.shimmer?.color ?? 'var(--muted, #71717a)'
  const shimmerHighlight =
    effectOptions?.shimmer?.highlight ?? 'var(--foreground, #18181b)'
  const slideDistance = Math.max(
    0,
    effectOptions?.slide?.distance ?? Math.abs(offset.enter),
  )
  const waveAmplitude = Math.max(0, effectOptions?.wave?.amplitude ?? 4)
  const waveStagger = Math.max(0, effectOptions?.wave?.stagger ?? 0.025)
  const scaleFrom =
    typeof scale === 'number' &&
    Number.isFinite(scale) &&
    scale > 0 &&
    scale !== 1
      ? scale
      : undefined
  const shimmerEnabled = activeEffects.has('shimmer')
  const waveEnabled = activeEffects.has('wave')
  const enterX =
    direction === 'left' || direction === 'right'
      ? Math.sign(offset.enter) * slideDistance
      : 0
  const enterY =
    direction === 'up' || direction === 'down'
      ? Math.sign(offset.enter) * slideDistance
      : 0
  const exitX =
    direction === 'left' || direction === 'right'
      ? Math.sign(offset.exit) * slideDistance
      : 0
  const exitY =
    direction === 'up' || direction === 'down'
      ? Math.sign(offset.exit) * slideDistance
      : 0
  const initialState = {
    ...(hasFade ? { opacity: fadeFrom } : {}),
    ...(hasSlide ? { x: enterX, y: enterY } : {}),
    ...(hasBlur ? { filter: 'blur(' + blurAmount + 'px)' } : {}),
    ...(scaleFrom !== undefined ? { scale: scaleFrom } : {}),
  }
  const animateState = {
    ...(hasFade ? { opacity: 1 } : {}),
    ...(hasSlide ? { x: 0, y: 0 } : {}),
    ...(hasBlur ? { filter: 'blur(0px)' } : {}),
    ...(scaleFrom !== undefined ? { scale: 1 } : {}),
  }
  const exitState = {
    ...(hasFade ? { opacity: fadeFrom } : {}),
    ...(hasSlide ? { x: exitX, y: exitY } : {}),
    ...(hasBlur ? { filter: 'blur(' + blurAmount + 'px)' } : {}),
    ...(scaleFrom !== undefined ? { scale: scaleFrom } : {}),
  }

  useEffect(() => {
    if (values.length < 2 || activeInterval <= 0) return

    const timer = window.setInterval(() => {
      setItemIndex((index) => {
        const next = (index + 1) % values.length
        onIndexChange?.(next, values[next])
        return next
      })
    }, activeInterval)

    return () => window.clearInterval(timer)
  }, [activeInterval, values, onIndexChange])

  return (
    <span
      ref={ref}
      data-slot="animated-text"
      className={cn(
        'relative inline-flex items-center overflow-hidden align-top',
        className,
      )}
      aria-live="polite"
      aria-atomic="true"
    >
      {prefix ? <span className="mr-1.5 shrink-0">{prefix}</span> : null}
      <AnimatePresence mode="wait" initial={false}>
        <motion.span
          key={itemIndex + ':' + currentItem}
          onHoverStart={() => setIsHovered(true)}
          onHoverEnd={() => setIsHovered(false)}
          initial={shouldReduceMotion || (!hasFade && !hasSlide && scaleFrom === undefined) ? false : initialState}
          animate={{
            ...animateState,
            ...(shimmerEnabled
              ? { backgroundPosition: shouldReduceMotion ? '50% 0%' : ['100% 0%', '-120% 0%'] }
              : {}),
          }}
          exit={shouldReduceMotion ? { opacity: 0 } : exitState}
          transition={{
            duration: shouldReduceMotion ? 0 : speed,
            ease: 'easeOut',
            ...(shimmerEnabled && !shouldReduceMotion
              ? {
                  backgroundPosition: {
                    duration: isHovered ? 0.8 : shimmerDuration,
                    ease: 'linear',
                    repeat: Infinity,
                  },
                }
              : {}),
          }}
          className={cn(
            'font-medium whitespace-nowrap',
            textClassName,
            activeEffects.has('shimmer') &&
              'bg-clip-text text-transparent',
          )}
          style={
            {
              '--shimmer-start': 50 - shimmerWidth / 2 + '%',
              '--shimmer-end': 50 + shimmerWidth / 2 + '%',
              '--shimmer-color': shimmerColor,
              '--shimmer-highlight': shimmerHighlight,
              ...(shimmerEnabled
                ? {
                    backgroundImage: `linear-gradient(100deg, var(--shimmer-color) 0%, var(--shimmer-color) var(--shimmer-start), var(--shimmer-highlight) 50%, var(--shimmer-color) var(--shimmer-end), var(--shimmer-color) 100%)`,
                    backgroundSize: '220% 100%',
                    backgroundClip: 'text',
                    WebkitBackgroundClip: 'text',
                    color: 'transparent',
                  }
                : {}),
            } as CSSProperties
          }
        >
          {waveEnabled ? (
            <>
              <span className="sr-only">{currentItem}</span>
              <span aria-hidden="true" className="inline-flex">
                {Array.from(currentItem).map((character, index) => (
                  <motion.span
                    key={index + '-' + character}
                    initial={shouldReduceMotion ? false : { y: waveAmplitude }}
                    animate={
                      shouldReduceMotion
                        ? { y: 0 }
                        : { y: [waveAmplitude, -waveAmplitude * 0.75, 0] }
                    }
                    transition={{
                      duration: shouldReduceMotion ? 0 : speed * 0.7,
                      delay: shouldReduceMotion ? 0 : index * waveStagger,
                      ease: 'easeOut',
                    }}
                    className="inline-block"
                  >
                    {character === ' ' ? '\u00a0' : character}
                  </motion.span>
                ))}
              </span>
            </>
          ) : (
            currentItem
          )}
        </motion.span>
      </AnimatePresence>
    </span>
  )
})

AnimatedText.displayName = 'AnimatedText'

export default AnimatedText

