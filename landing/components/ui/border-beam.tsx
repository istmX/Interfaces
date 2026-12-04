"use client";

import * as React from "react";
import { motion, useReducedMotion } from "motion/react";
import { cn } from "@/lib/utils";

export type BorderBeamLook = "dither" | "line";

interface BorderBeamProps {
  look?: BorderBeamLook;
  className?: string;
  duration?: number;
  colorFrom?: string;
  colorTo?: string;
}

export function BorderBeam({
  look = "dither",
  className,
  duration = 4.5,
  colorFrom = "#7dacf8",
  colorTo = "#ffffff",
}: BorderBeamProps) {
  const reduceMotion = useReducedMotion();

  return (
    <span
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute -inset-[1px] overflow-hidden rounded-[inherit] p-[1.5px] [mask-clip:content-box,border-box] [mask-composite:exclude] [mask-image:linear-gradient(#000,#000),linear-gradient(#000,#000)]",
        className
      )}
    >
      <motion.span
        animate={reduceMotion ? undefined : { rotate: 360 }}
        transition={
          reduceMotion
            ? undefined
            : { duration, repeat: Infinity, ease: "linear" }
        }
        style={{
          backgroundImage: `conic-gradient(from 0deg, transparent 0deg, transparent 220deg, ${colorFrom} 300deg, ${colorTo} 345deg, transparent 360deg)`,
        }}
        className="absolute left-1/2 top-1/2 aspect-square w-[220%] -translate-x-1/2 -translate-y-1/2"
      />
      {look === "dither" && (
        <span
          className="absolute inset-0 opacity-45 mix-blend-overlay"
          style={{
            backgroundImage:
              "radial-gradient(rgba(255,255,255,0.85) 0.75px, transparent 0.75px)",
            backgroundSize: "4px 4px",
          }}
        />
      )}
    </span>
  );
}
