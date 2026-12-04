'use client'

import * as React from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import {
  IconArrowBackUp,
  IconCheck,
  IconDownload,
  IconLoader2,
  IconPencil,
  IconTrash,
  IconX,
} from '@tabler/icons-react'
import { cn } from '@/lib/utils'

interface StrokePoint {
  x: number
  y: number
}

export interface SignaturePadProps {
  onConfirm?: (dataUrl: string) => void
  triggerLabel?: string
  modalTitle?: string
  className?: string
}

type PadPhase = 'drawing' | 'loading' | 'completed'

const MODAL_EASE = [0.22, 1, 0.36, 1] as const

export const SignaturePad = React.forwardRef<HTMLDivElement, SignaturePadProps>(
  (
    {
      onConfirm,
      triggerLabel = 'Click to Sign',
      modalTitle = 'Sign Document',
      className,
    },
    ref
  ) => {
    const [open, setOpen] = React.useState(false)
    const [phase, setPhase] = React.useState<PadPhase>('drawing')
    const [hasInk, setHasInk] = React.useState(false)
    const [savedUrl, setSavedUrl] = React.useState<string | null>(null)
    const [mounted, setMounted] = React.useState(false)
    const canvasRef = React.useRef<HTMLCanvasElement>(null)
    const strokesRef = React.useRef<StrokePoint[][]>([])
    const activeStrokeRef = React.useRef<StrokePoint[] | null>(null)
    const reduceMotion = useReducedMotion()

    React.useEffect(() => {
      setMounted(true)
    }, [])

    const redraw = React.useCallback(() => {
      const canvas = canvasRef.current
      if (!canvas) return
      const ctx = canvas.getContext('2d')
      if (!ctx) return

      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const rect = canvas.getBoundingClientRect()
      const width = Math.max(1, Math.floor(rect.width))
      const height = Math.max(1, Math.floor(rect.height))

      if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
        canvas.width = width * dpr
        canvas.height = height * dpr
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, width, height)

      const inkColor = getComputedStyle(document.documentElement).getPropertyValue('--primary').trim() || '#3073f0'
      ctx.strokeStyle = inkColor
      ctx.fillStyle = inkColor
      ctx.lineWidth = 2.6
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'

      const allStrokes = activeStrokeRef.current
        ? [...strokesRef.current, activeStrokeRef.current]
        : strokesRef.current

      for (const stroke of allStrokes) {
        if (stroke.length === 0) continue

        if (stroke.length === 1) {
          ctx.beginPath()
          ctx.arc(stroke[0].x, stroke[0].y, 1.4, 0, Math.PI * 2)
          ctx.fill()
          continue
        }

        ctx.beginPath()
        ctx.moveTo(stroke[0].x, stroke[0].y)

        for (let i = 1; i < stroke.length - 1; i++) {
          const midX = (stroke[i].x + stroke[i + 1].x) / 2
          const midY = (stroke[i].y + stroke[i + 1].y) / 2
          ctx.quadraticCurveTo(stroke[i].x, stroke[i].y, midX, midY)
        }

        const last = stroke[stroke.length - 1]
        ctx.lineTo(last.x, last.y)
        ctx.stroke()
      }
    }, [])

    React.useEffect(() => {
      if (!open || phase !== 'drawing') return
      const id = requestAnimationFrame(redraw)
      window.addEventListener('resize', redraw)
      return () => {
        cancelAnimationFrame(id)
        window.removeEventListener('resize', redraw)
      }
    }, [open, phase, redraw])

    React.useEffect(() => {
      if (!open) return
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') setOpen(false)
      }
      window.addEventListener('keydown', onKeyDown)
      return () => window.removeEventListener('keydown', onKeyDown)
    }, [open])

    const getPoint = (e: React.PointerEvent<HTMLCanvasElement>): StrokePoint => {
      const rect = e.currentTarget.getBoundingClientRect()
      return {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
      }
    }

    const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
      e.currentTarget.setPointerCapture(e.pointerId)
      activeStrokeRef.current = [getPoint(e)]
      setHasInk(true)
      redraw()
    }

    const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (!activeStrokeRef.current) return
      activeStrokeRef.current.push(getPoint(e))
      redraw()
    }

    const handlePointerUp = () => {
      if (!activeStrokeRef.current) return
      strokesRef.current.push(activeStrokeRef.current)
      activeStrokeRef.current = null
      redraw()
    }

    const handleUndo = () => {
      strokesRef.current.pop()
      setHasInk(strokesRef.current.length > 0)
      redraw()
    }

    const handleClear = () => {
      strokesRef.current = []
      activeStrokeRef.current = null
      setHasInk(false)
      redraw()
    }

    const handleSave = () => {
      const canvas = canvasRef.current
      if (!canvas || !hasInk) return
      const dataUrl = canvas.toDataURL('image/png')
      setPhase('loading')
      setTimeout(() => {
        setSavedUrl(dataUrl)
        setPhase('completed')
        onConfirm?.(dataUrl)
      }, 750)
    }

    const handleDownload = (url: string | null) => {
      if (!url) return
      const link = document.createElement('a')
      link.download = 'signature.png'
      link.href = url
      link.click()
    }

    const openForSigning = () => {
      strokesRef.current = []
      activeStrokeRef.current = null
      setHasInk(false)
      setPhase('drawing')
      setOpen(true)
    }

    return (
      <div ref={ref} className={cn('inline-flex flex-col items-start gap-4', className)}>
        {savedUrl ? (
          <div className="w-full max-w-sm overflow-hidden rounded-2xl border border-border bg-surface p-4 shadow-sm">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-medium text-[color:var(--primary)]">
                <IconCheck className="size-3.5" />
                <span>Signed</span>
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleDownload(savedUrl)}
                  className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg border border-border bg-background px-2.5 font-mono text-[11px] text-foreground hover:bg-muted"
                >
                  <IconDownload className="size-3" />
                  <span>PNG</span>
                </button>
                <button
                  type="button"
                  onClick={openForSigning}
                  className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg border border-border bg-background px-2.5 font-mono text-[11px] text-foreground hover:bg-muted"
                >
                  <IconPencil className="size-3" />
                  <span>Re-sign</span>
                </button>
              </div>
            </div>

            <div className="mt-3 flex h-28 items-center justify-center rounded-xl bg-background/50 p-3">
              <img
                src={savedUrl}
                alt="Your signature"
                className="max-h-full max-w-full object-contain"
              />
            </div>
          </div>
        ) : (
          <motion.button
            type="button"
            whileTap={reduceMotion ? undefined : { scale: 0.97 }}
            onClick={openForSigning}
            className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-2xl border border-[var(--button-border)] bg-[linear-gradient(to_bottom,var(--button-surface-top),var(--button-surface-bottom))] px-5 font-sans text-sm font-medium text-foreground shadow-[inset_0_0_0_1px_var(--effect-white-full)] transition-colors hover:border-[var(--button-border-hover)]"
          >
            <IconPencil className="size-4" />
            <span>{triggerLabel}</span>
          </motion.button>
        )}

        {mounted &&
          createPortal(
            <AnimatePresence>
              {open && (
                <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 sm:p-6">
                  <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: reduceMotion ? 0 : 0.2 }}
                    onClick={() => setOpen(false)}
                    className="fixed inset-0 bg-background/80 backdrop-blur-sm"
                  />

                  <motion.div
                    role="dialog"
                    aria-modal="true"
                    aria-label={modalTitle}
                    initial={reduceMotion ? { opacity: 1 } : { opacity: 0, scale: 0.96, y: 10 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.96, y: 8 }}
                transition={{ duration: reduceMotion ? 0 : 0.22, ease: MODAL_EASE }}
                className="relative z-10 w-full max-w-md overflow-hidden rounded-3xl border border-border bg-surface p-5 shadow-2xl sm:p-6"
              >
                <div className="flex items-center justify-between pb-4">
                  <h3 className="font-grotesk text-lg font-bold tracking-tight text-foreground">
                    {modalTitle}
                  </h3>
                  <button
                    type="button"
                    aria-label="Close signature modal"
                    onClick={() => setOpen(false)}
                    className="flex size-8 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    <IconX className="size-4" />
                  </button>
                </div>

                <AnimatePresence mode="wait" initial={false}>
                  {phase === 'drawing' && (
                    <motion.div
                      key="drawing"
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0 }}
                      transition={{ duration: 0.16 }}
                      className="space-y-4"
                    >
                      <div className="relative h-52 w-full overflow-hidden rounded-2xl border border-border bg-background/70">
                        <canvas
                          ref={canvasRef}
                          onPointerDown={handlePointerDown}
                          onPointerMove={handlePointerMove}
                          onPointerUp={handlePointerUp}
                          onPointerCancel={handlePointerUp}
                          className="h-full w-full touch-none cursor-crosshair"
                        />
                        <div
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-x-6 bottom-7 border-b border-dashed border-border"
                        />
                        {!hasInk && (
                          <span className="pointer-events-none absolute inset-x-0 bottom-2.5 text-center font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
                            Draw with mouse or touch
                          </span>
                        )}
                      </div>

                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={!hasInk}
                            onClick={handleUndo}
                            className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-xl border border-border bg-background px-3 font-mono text-xs text-foreground hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            <IconArrowBackUp className="size-3.5" />
                            <span>Undo</span>
                          </button>
                          <button
                            type="button"
                            disabled={!hasInk}
                            onClick={handleClear}
                            className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-xl border border-border bg-background px-3 font-mono text-xs text-foreground hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            <IconTrash className="size-3.5" />
                            <span>Clear</span>
                          </button>
                        </div>

                        <button
                          type="button"
                          disabled={!hasInk}
                          onClick={handleSave}
                          className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-xl bg-[var(--primary)] px-4 font-sans text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          <IconCheck className="size-3.5" />
                          <span>Confirm Sign</span>
                        </button>
                      </div>
                    </motion.div>
                  )}

                  {phase === 'loading' && (
                    <motion.div
                      key="loading"
                      initial={{ opacity: 0, scale: 0.96 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.96 }}
                      transition={{ duration: 0.18 }}
                      className="flex h-60 flex-col items-center justify-center gap-3 text-center"
                    >
                      <IconLoader2 className="size-6 animate-spin text-foreground" />
                      <p className="font-sans text-sm font-medium text-foreground">
                        Signing document...
                      </p>
                      <p className="font-mono text-xs text-muted-foreground">
                        Generating PNG signature
                      </p>
                    </motion.div>
                  )}

                  {phase === 'completed' && savedUrl && (
                    <motion.div
                      key="completed"
                      initial={{ opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -6 }}
                      transition={{ duration: 0.2, ease: MODAL_EASE }}
                      className="space-y-4"
                    >
                      <div className="flex h-44 items-center justify-center rounded-2xl bg-background/50 p-4">
                        <img
                          src={savedUrl}
                          alt="Confirmed signature"
                          className="max-h-full max-w-full object-contain"
                        />
                      </div>

                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 font-mono text-xs text-[color:var(--primary)]">
                          <IconCheck className="size-4" />
                          <span>Signature confirmed</span>
                        </span>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleDownload(savedUrl)}
                            className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-xl border border-border bg-background px-3 font-mono text-xs font-medium text-foreground hover:bg-muted"
                          >
                            <IconDownload className="size-3.5" />
                            <span>Download PNG</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setOpen(false)}
                            className="inline-flex h-9 cursor-pointer items-center rounded-xl bg-[var(--primary)] px-4 font-sans text-xs font-semibold text-white hover:opacity-90"
                          >
                            Done
                          </button>
                        </div>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
                  </motion.div>
                </div>
              )}
            </AnimatePresence>,
            document.body
          )}
      </div>
    )
  }
)

SignaturePad.displayName = 'SignaturePad'

