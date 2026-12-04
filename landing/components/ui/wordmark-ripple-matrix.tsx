'use client'

import * as React from 'react'
import { useReducedMotion } from 'motion/react'
import { cn } from '@/lib/utils'

const MATRIX_FS = `
  precision highp float;
  uniform vec2 uResolution;
  uniform float uTime;
  uniform float uIntensity;
  uniform sampler2D uTextMask;
  uniform vec4 uRipples[8];
  uniform float uCellPx;
  uniform float uDotScale;
  uniform float uLetterBrightness;
  uniform float uBackgroundDotOpacity;
  uniform float uRippleLife;
  uniform float uRippleSharpness;
  uniform float uRippleSpread;
  uniform float uTopFade;
  uniform float uEdgeFade;

  void main() {
    vec2 uv = gl_FragCoord.xy / uResolution.xy;
    float aspect = uResolution.x / uResolution.y;
    vec2 cells = floor(gl_FragCoord.xy / uCellPx);
    vec2 cellCount = uResolution.xy / uCellPx;
    vec2 cellUv = (cells + 0.5) / cellCount;
    vec2 maskUv = vec2(cellUv.x, cellUv.y * 0.82 + 0.09);
    float letter = texture2D(uTextMask, maskUv).r;
    float letterGain = clamp(letter * uLetterBrightness, 0.0, 1.0);

    vec2 f = fract(gl_FragCoord.xy / uCellPx) - 0.5;
    vec2 cp = vec2(cellUv.x * aspect, cellUv.y);
    vec2 push = vec2(0.0);
    float glow = 0.0;

    for (int i = 0; i < 8; i++) {
      vec4 r = uRipples[i];
      float age = uTime - r.z;
      if (age > 0.0 && age < uRippleLife) {
        vec2 rp = vec2(r.x * aspect, r.y);
        float dist = distance(cp, rp);
        float radius = age * (0.5 + 0.22 * r.w) * uRippleSpread;
        float wave = exp(-abs(dist - radius) * uRippleSharpness) * exp(-age * 1.65) * r.w;
        glow += wave;
        push += normalize(cp - rp + 0.0001) * wave * 0.18;
      }
    }

    f += push;
    float bgDot = 1.0 - smoothstep(0.16 * uDotScale, 0.44 * uDotScale, length(f * (1.0 + glow * 0.7)));
    float box = 1.0 - smoothstep(0.32 * uDotScale, 0.5 * uDotScale, max(abs(f.x), abs(f.y)));
    float lum = mix(bgDot * uBackgroundDotOpacity, box * 0.9 * letterGain, letterGain);
    lum += glow * (0.22 + letterGain * 0.85);
    lum *= uIntensity;
    lum *= 1.0 - smoothstep(1.0 - uTopFade, 1.0, uv.y);
    float edge = mix(1.0, smoothstep(0.0, 0.04, uv.x) * (1.0 - smoothstep(0.96, 1.0, uv.x)), uEdgeFade);
    lum = clamp(lum * edge, 0.0, 1.0);
    gl_FragColor = vec4(vec3(lum), lum);
  }
`

export interface WordmarkRippleMatrixProps extends React.HTMLAttributes<HTMLDivElement> {
  text?: string
  fontFamily?: string
  fontWeight?: number
  fontSize?: number
  letterSpacing?: number
  textY?: number
  intensity?: number
  speed?: number
  cellSize?: number
  dotScale?: number
  letterBrightness?: number
  backgroundDotOpacity?: number
  rippleLife?: number
  rippleSharpness?: number
  rippleSpread?: number
  clickStrength?: number
  moveStrength?: number
  moveThreshold?: number
  maxRipples?: number
  topFade?: number
  edgeFade?: number
  interactive?: boolean
  paused?: boolean
  respectReducedMotion?: boolean
  invertInLight?: boolean
}

interface MatrixParams {
  intensity: number
  speed: number
  cellSize: number
  dotScale: number
  letterBrightness: number
  backgroundDotOpacity: number
  rippleLife: number
  rippleSharpness: number
  rippleSpread: number
  topFade: number
  edgeFade: number
  interactive: boolean
  paused: boolean
  clickStrength: number
  moveStrength: number
  moveThreshold: number
  maxRipples: number
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

function createTextMask({
  text,
  fontFamily,
  fontWeight,
  fontSize,
  letterSpacing,
  textY,
}: {
  text: string
  fontFamily: string
  fontWeight: number
  fontSize: number
  letterSpacing: number
  textY: number
}) {
  const mask = document.createElement('canvas')
  mask.width = 2048
  mask.height = 512
  const ctx = mask.getContext('2d')
  if (!ctx) return mask
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, mask.width, mask.height)
  ctx.fillStyle = '#fff'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = `${fontWeight} ${fontSize}px ${fontFamily}`
  try {
    ;(ctx as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = `${letterSpacing}px`
  } catch {}
  ctx.fillText(text, mask.width / 2, mask.height * textY)
  return mask
}

export const WordmarkRippleMatrix = React.forwardRef<HTMLDivElement, WordmarkRippleMatrixProps>(function WordmarkRippleMatrix({
  children,
  className,
  text = 'IstmX UI',
  fontFamily = '"Schibsted Grotesk Variable", "Schibsted Grotesk", sans-serif',
  fontWeight = 800,
  fontSize = 190,
  letterSpacing = 34,
  textY = 0.52,
  intensity = 1,
  speed = 1,
  cellSize = 6,
  dotScale = 1,
  letterBrightness = 1,
  backgroundDotOpacity = 0.15,
  rippleLife = 1.7,
  rippleSharpness = 18,
  rippleSpread = 1,
  clickStrength = 1.35,
  moveStrength = 0.55,
  moveThreshold = 0.035,
  maxRipples = 6,
  topFade = 0.26,
  edgeFade = 1,
  interactive = true,
  paused = false,
  respectReducedMotion = true,
  invertInLight = true,
  onPointerMove: onPointerMoveProp,
  onClick: onClickProp,
  ...props
}, ref) {
  const hostRef = React.useRef<HTMLDivElement | null>(null)
  const canvasRef = React.useRef<HTMLCanvasElement>(null)
  const paramsRef = React.useRef<MatrixParams>({
    intensity,
    speed,
    cellSize,
    dotScale,
    letterBrightness,
    backgroundDotOpacity,
    rippleLife,
    rippleSharpness,
    rippleSpread,
    topFade,
    edgeFade,
    interactive,
    paused,
    clickStrength,
    moveStrength,
    moveThreshold,
    maxRipples,
  })
  const maxRipplesRef = React.useRef(maxRipples)
  const reduceMotion = useReducedMotion()

  React.useImperativeHandle(ref, () => hostRef.current as HTMLDivElement)

  React.useEffect(() => {
    const motionDisabled = respectReducedMotion && Boolean(reduceMotion)
    const nextMaxRipples = clamp(Math.round(maxRipples), 1, 8)
    maxRipplesRef.current = nextMaxRipples
    paramsRef.current = {
      intensity: clamp(intensity, 0, 2.5),
      speed: clamp(speed, 0, 3),
      cellSize: clamp(cellSize, 2, 20),
      dotScale: clamp(dotScale, 0.3, 2.5),
      letterBrightness: clamp(letterBrightness, 0, 2),
      backgroundDotOpacity: clamp(backgroundDotOpacity, 0, 0.6),
      rippleLife: clamp(rippleLife, 0.4, 4),
      rippleSharpness: clamp(rippleSharpness, 6, 40),
      rippleSpread: clamp(rippleSpread, 0.3, 2),
      topFade: clamp(topFade, 0, 0.8),
      edgeFade: clamp(edgeFade, 0, 1),
      interactive: interactive && !motionDisabled,
      paused: paused || motionDisabled,
      clickStrength: clamp(clickStrength, 0.1, 3),
      moveStrength: clamp(moveStrength, 0, 2),
      moveThreshold: clamp(moveThreshold, 0.005, 0.2),
      maxRipples: nextMaxRipples,
    }
  }, [backgroundDotOpacity, cellSize, clickStrength, dotScale, edgeFade, intensity, interactive, letterBrightness, maxRipples, moveStrength, moveThreshold, paused, reduceMotion, respectReducedMotion, rippleLife, rippleSharpness, rippleSpread, speed, topFade])

  React.useEffect(() => {
    const canvas = canvasRef.current
    const host = hostRef.current
    if (!canvas || !host) return
    const gl = canvas.getContext('webgl')
    if (!gl) return

    const vsSource = `
      attribute vec2 position;
      void main() {
        gl_Position = vec4(position, 0.0, 1.0);
      }
    `
    const compile = (type: number, source: string) => {
      const shader = gl.createShader(type)
      if (!shader) return null
      gl.shaderSource(shader, source)
      gl.compileShader(shader)
      return shader
    }
    const vs = compile(gl.VERTEX_SHADER, vsSource)
    const fs = compile(gl.FRAGMENT_SHADER, MATRIX_FS)
    if (!vs || !fs) return
    const program = gl.createProgram()
    if (!program) return
    gl.attachShader(program, vs)
    gl.attachShader(program, fs)
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return
    gl.useProgram(program)

    const buffer = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW)
    const posLoc = gl.getAttribLocation(program, 'position')
    gl.enableVertexAttribArray(posLoc)
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0)

    const mask = createTextMask({ text, fontFamily, fontWeight, fontSize, letterSpacing, textY })
    const texture = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, mask)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)

    const uRes = gl.getUniformLocation(program, 'uResolution')
    const uTime = gl.getUniformLocation(program, 'uTime')
    const uIntensity = gl.getUniformLocation(program, 'uIntensity')
    const uMask = gl.getUniformLocation(program, 'uTextMask')
    const uRipples = gl.getUniformLocation(program, 'uRipples[0]')
    const uCellPx = gl.getUniformLocation(program, 'uCellPx')
    const uDotScale = gl.getUniformLocation(program, 'uDotScale')
    const uLetterBrightness = gl.getUniformLocation(program, 'uLetterBrightness')
    const uBackgroundDotOpacity = gl.getUniformLocation(program, 'uBackgroundDotOpacity')
    const uRippleLife = gl.getUniformLocation(program, 'uRippleLife')
    const uRippleSharpness = gl.getUniformLocation(program, 'uRippleSharpness')
    const uRippleSpread = gl.getUniformLocation(program, 'uRippleSpread')
    const uTopFade = gl.getUniformLocation(program, 'uTopFade')
    const uEdgeFade = gl.getUniformLocation(program, 'uEdgeFade')
    gl.uniform1i(uMask, 0)

    const ripples = new Float32Array(32)
    for (let i = 0; i < 8; i++) ripples[i * 4 + 2] = -999
    let rippleIndex = 0
    let time = 0
    let raf = 0
    let visible = true
    let lastRippleAt = -1
    let lastRippleX = -1
    let lastRippleY = -1

    const addRipple = (x: number, y: number, strength: number) => {
      const count = Math.max(1, Math.min(8, Math.round(maxRipplesRef.current)))
      const i = rippleIndex * 4
      ripples[i] = x
      ripples[i + 1] = y
      ripples[i + 2] = time
      ripples[i + 3] = strength
      rippleIndex = (rippleIndex + 1) % count
    }

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const width = Math.floor(canvas.clientWidth * dpr)
      const height = Math.floor(canvas.clientHeight * dpr)
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width
        canvas.height = height
        gl.viewport(0, 0, width, height)
      }
    }

    const render = () => {
      const p = paramsRef.current
      time += 0.016 * (p.paused ? 0 : p.speed)
      const maxRipples = Math.max(1, Math.min(8, Math.round(p.maxRipples)))
      for (let i = maxRipples; i < 8; i++) ripples[i * 4 + 2] = -999
      resize()
      gl.uniform2f(uRes, canvas.width, canvas.height)
      gl.uniform1f(uTime, time)
      gl.uniform1f(uIntensity, p.intensity)
      if (uRipples) gl.uniform4fv(uRipples, ripples)
      gl.uniform1f(uCellPx, p.cellSize)
      gl.uniform1f(uDotScale, p.dotScale)
      gl.uniform1f(uLetterBrightness, p.letterBrightness)
      gl.uniform1f(uBackgroundDotOpacity, p.backgroundDotOpacity)
      gl.uniform1f(uRippleLife, p.rippleLife)
      gl.uniform1f(uRippleSharpness, p.rippleSharpness)
      gl.uniform1f(uRippleSpread, p.rippleSpread)
      gl.uniform1f(uTopFade, p.topFade)
      gl.uniform1f(uEdgeFade, p.edgeFade)
      gl.drawArrays(gl.TRIANGLES, 0, 6)
    }

    const loop = () => {
      if (visible) render()
      raf = requestAnimationFrame(loop)
    }

    const toLocal = (event: PointerEvent | MouseEvent) => {
      const rect = host.getBoundingClientRect()
      if (!rect || rect.width <= 0 || rect.height <= 0) return null
      return {
        x: (event.clientX - rect.left) / rect.width,
        y: 1.0 - (event.clientY - rect.top) / rect.height,
      }
    }

    const handlePointerMove = (event: PointerEvent) => {
      const p = paramsRef.current
      if (!p.interactive) return
      const point = toLocal(event)
      if (!point) return
      const moved = Math.hypot(point.x - lastRippleX, point.y - lastRippleY)
      if (moved > p.moveThreshold || time - lastRippleAt > 0.14) {
        addRipple(point.x, point.y, p.moveStrength)
        lastRippleAt = time
        lastRippleX = point.x
        lastRippleY = point.y
      }
    }

    const handleClick = (event: MouseEvent) => {
      const p = paramsRef.current
      if (!p.interactive) return
      const point = toLocal(event)
      if (point) addRipple(point.x, point.y, p.clickStrength)
    }

    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting
    }, { threshold: 0.05 })
    observer.observe(canvas)
    const resizeObserver = new ResizeObserver(resize)
    resizeObserver.observe(canvas)
    host.addEventListener('pointermove', handlePointerMove, { passive: true })
    host.addEventListener('click', handleClick)
    resize()
    raf = requestAnimationFrame(loop)

    return () => {
      cancelAnimationFrame(raf)
      observer.disconnect()
      resizeObserver.disconnect()
      host.removeEventListener('pointermove', handlePointerMove)
      host.removeEventListener('click', handleClick)
      gl.deleteTexture(texture)
      gl.deleteProgram(program)
      gl.deleteShader(vs)
      gl.deleteShader(fs)
      gl.deleteBuffer(buffer)
    }
  }, [fontFamily, fontSize, fontWeight, letterSpacing, text, textY])

  return (
    <div
      ref={hostRef}
      className={cn('relative overflow-hidden', className)}
      onPointerMove={(event) => {
        onPointerMoveProp?.(event)
      }}
      onClick={(event) => {
        onClickProp?.(event)
      }}
      {...props}
    >
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        style={{ filter: invertInLight ? 'invert(1)' : 'none' }}
        className="pointer-events-none absolute inset-0 z-0 size-full"
      />
      {children}
    </div>
  )
})

WordmarkRippleMatrix.displayName = 'WordmarkRippleMatrix'

