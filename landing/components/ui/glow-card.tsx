"use client";

import * as React from "react";
import { motion, useReducedMotion } from "motion/react";
import { cn } from "@/lib/utils";

export type GlowCardMode = "breathe" | "rotate" | "static";

export interface GlowCardProps extends React.HTMLAttributes<HTMLDivElement> {
  colors?: string[];
  mode?: GlowCardMode;
  blurClassName?: string;
  surfaceClassName?: string;
  durationSec?: number;
}

const DEFAULT_GLOW_COLORS = ["#3073f0", "#60a5fa", "#7dacf8", "#2563eb"];

export const GlowCard = React.forwardRef<HTMLDivElement, GlowCardProps>(
  (
    {
      colors = DEFAULT_GLOW_COLORS,
      mode = "rotate",
      blurClassName,
      surfaceClassName,
      durationSec = 6,
      className,
      children,
      ...props
    },
    ref
  ) => {
    const reduceMotion = useReducedMotion();
    const linearGradient = `linear-gradient(115deg, ${colors.join(", ")})`;
    const conicGradient = `conic-gradient(from 0deg, ${[...colors, colors[0]].join(", ")})`;

    return (
      <div
        ref={ref}
        className={cn("group relative inline-flex rounded-2xl p-[1px]", className)}
        {...props}
      >
        {mode === "rotate" ? (
          <div
            aria-hidden="true"
            className={cn(
              "pointer-events-none absolute -inset-1 overflow-hidden rounded-3xl opacity-55 blur-lg transition-opacity duration-300 group-hover:opacity-90",
              blurClassName
            )}
          >
            <motion.div
              animate={reduceMotion ? undefined : { rotate: 360 }}
              transition={
                reduceMotion
                  ? undefined
                  : { duration: durationSec, repeat: Infinity, ease: "linear" }
              }
              style={{ backgroundImage: conicGradient }}
              className="absolute -inset-1/2 rounded-full"
            />
          </div>
        ) : (
          <motion.div
            aria-hidden="true"
            animate={
              reduceMotion || mode === "static"
                ? undefined
                : { opacity: [0.5, 0.85, 0.5], scale: [0.99, 1.01, 0.99] }
            }
            transition={
              reduceMotion || mode === "static"
                ? undefined
                : { duration: durationSec, repeat: Infinity, ease: "easeInOut" }
            }
            style={{ backgroundImage: linearGradient }}
            className={cn(
              "pointer-events-none absolute -inset-1 rounded-3xl opacity-60 blur-lg transition-opacity duration-300 group-hover:opacity-95",
              blurClassName
            )}
          />
        )}

        <div
          className={cn(
            "relative z-10 h-full w-full rounded-2xl border border-border bg-background p-6 text-foreground shadow-sm",
            surfaceClassName
          )}
        >
          {children}
        </div>
      </div>
    );
  }
);

GlowCard.displayName = "GlowCard";
