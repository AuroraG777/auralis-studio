import { useEffect, useRef, useState } from "react"
import JSZip from "jszip"
import * as Tone from "tone"
import {
  Play, Pause, Square, Download, Loader2, Volume2,
  Repeat, SkipBack, SkipForward, Music,
  Disc3, Bell, Keyboard, Archive, Mic, SlidersHorizontal,
  Activity, Guitar, FileAudio, Subtitles, AlignLeft, RotateCcw,
} from "lucide-react"
import type { AudioJob } from "../types/audio"
import { exportCustomMixWav, exportSingleStem, buildStemBlob, triggerDownload, downloadRemoteFile, type ExportFormat } from "../utils/audioExport"
import { fetchWithStemCache, getStemCacheKey } from "../utils/stemCache"
import type { StretchNode } from "signalsmith-stretch"
import { getDrumSourceEntries, exportDrumKitZip, exportDawPackZip } from "../utils/producerTools"
import { classifyStemBus, createLiveStretchNode } from "../utils/signalsmithEngine"
const peaksCache = new Map<string, number[]>()
let sharedDecodeCtx: AudioContext | null = null

function getDecodeAudioContext(): AudioContext {
  if (!sharedDecodeCtx) {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    sharedDecodeCtx = new AudioCtx()
  }
  return sharedDecodeCtx
}

async function extractPeaks(url: string, samples = 240): Promise<number[]> {
  const cached = peaksCache.get(url)
  if (cached) return cached

  const res = await fetchWithStemCache(url)
  const buf = await res.arrayBuffer()
  const ctx = getDecodeAudioContext()
  const audioBuffer = await ctx.decodeAudioData(buf.slice(0))
  const channel = audioBuffer.getChannelData(0)
  const blockSize = Math.max(1, Math.floor(channel.length / samples))
  const peaks: number[] = []
  let maxPeak = 0

  for (let i = 0; i < samples; i++) {
    const start = i * blockSize
    let peak = 0
    const step = Math.max(1, Math.floor(blockSize / 64))
    for (let j = 0; j < blockSize && start + j < channel.length; j += step) {
      const val = Math.abs(channel[start + j])
      if (val > peak) peak = val
    }
    peaks.push(peak)
    if (peak > maxPeak) maxPeak = peak
  }

  const normalized = maxPeak > 0 ? peaks.map((v) => v / maxPeak) : peaks
  peaksCache.set(url, normalized)
  return normalized
}

function gainToDbLabel(gain: number): string {
  if (gain <= 0.001) return "-inf"
  const db = 20 * Math.log10(gain)
  return `${db > 0 ? "+" : ""}${db.toFixed(1)} dB`
}

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00"
  const m = Math.floor(sec / 60)
  const s = Math.floor(sec % 60)
  return `${m}:${s.toString().padStart(2, "0")}`
}

function formatTimePrecise(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "00:00.00"
  const m = Math.floor(sec / 60)
  const s = Math.floor(sec % 60)
  const cs = Math.floor((sec % 1) * 100)
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(cs).padStart(2, "0")}`
}

function transposeKey(key: string | undefined, semitones: number): string | null {
  if (!key || !semitones) return null
  const [root, mode] = key.split(" ")
  const cleanNotes = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
  const idx = cleanNotes.indexOf(root)
  if (idx === -1) return null
  const shiftedIdx = (((idx + semitones) % 12) + 12) % 12
  return `${cleanNotes[shiftedIdx]}${mode ? ` ${mode}` : ""}`
}

function stemTheme(stem: string) {
  const s = stem.toLowerCase()
  if (s.includes("vocal") || s.includes("armonia") || s.includes("voz")) {
    return { hex: "#A78BFA", bar: "bg-violet-400", tint: "from-violet-500/12 via-violet-500/[0.03] to-transparent", border: "border-violet-400/25", label: "text-violet-300" }
  }
  if (s.includes("drum") || s.includes("kick") || s.includes("snare") || s.includes("hihat") || s.includes("cymbal") || s.includes("ride") || s.includes("crash") || s.includes("tom")) {
    return { hex: "#22D3EE", bar: "bg-cyan-400", tint: "from-cyan-500/12 via-cyan-500/[0.03] to-transparent", border: "border-cyan-400/25", label: "text-cyan-300" }
  }
  if (s.includes("bass")) {
    return { hex: "#38BDF8", bar: "bg-sky-400", tint: "from-sky-500/12 via-sky-500/[0.03] to-transparent", border: "border-sky-400/25", label: "text-sky-300" }
  }
  if (s.includes("guitar")) {
    return { hex: "#E879F9", bar: "bg-fuchsia-400", tint: "from-fuchsia-500/12 via-fuchsia-500/[0.03] to-transparent", border: "border-fuchsia-400/25", label: "text-fuchsia-300" }
  }
  if (s.includes("brass") || s.includes("bronce")) {
    return { hex: "#FB923C", bar: "bg-orange-400", tint: "from-orange-500/12 via-orange-500/[0.03] to-transparent", border: "border-orange-400/25", label: "text-orange-300" }
  }
  if (s.includes("string") || s.includes("cuerda")) {
    return { hex: "#34D399", bar: "bg-emerald-400", tint: "from-emerald-500/12 via-emerald-500/[0.03] to-transparent", border: "border-emerald-400/25", label: "text-emerald-300" }
  }
  if (s.includes("click") || s.includes("show_live")) {
    return { hex: "#FB7185", bar: "bg-rose-400", tint: "from-rose-500/12 via-rose-500/[0.03] to-transparent", border: "border-rose-400/25", label: "text-rose-300" }
  }
  if (s.includes("piano")) {
    return { hex: "#FBBF24", bar: "bg-amber-400", tint: "from-amber-500/12 via-amber-500/[0.03] to-transparent", border: "border-amber-400/25", label: "text-amber-300" }
  }
  return { hex: "#818CF8", bar: "bg-indigo-400", tint: "from-indigo-500/12 via-indigo-500/[0.03] to-transparent", border: "border-indigo-400/25", label: "text-indigo-300" }
}

function RotaryKnob({
  value,
  min,
  max,
  defaultValue,
  accentHex,
  label,
  size = 34,
  onChange,
}: {
  value: number
  min: number
  max: number
  defaultValue: number
  accentHex: string
  label?: string
  size?: number
  onChange: (v: number) => void
}) {
  const dragRef = useRef<{ startY: number; startVal: number } | null>(null)
  const norm = Math.max(0, Math.min(1, (value - min) / (max - min)))
  const angle = -135 + norm * 270
  const r = 14
  const circ = 2 * Math.PI * r
  const arcLen = circ * 0.75

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId)
    dragRef.current = { startY: e.clientY, startVal: value }
  }

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return
    const dy = dragRef.current.startY - e.clientY
    const next = Math.max(min, Math.min(max, dragRef.current.startVal + (dy / 110) * (max - min)))
    onChange(Number(next.toFixed(2)))
  }

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragRef.current) {
      e.currentTarget.releasePointerCapture(e.pointerId)
      dragRef.current = null
    }
  }

  return (
    <div className="flex flex-col items-center select-none shrink-0">
      <div
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onDoubleClick={() => onChange(defaultValue)}
        title="Arrastra arriba/abajo · Doble clic para centrar"
        style={{ width: size, height: size }}
        className="relative cursor-ns-resize flex items-center justify-center"
      >
        <svg viewBox="0 0 36 36" className="w-full h-full overflow-visible">
          <circle
            cx="18"
            cy="18"
            r={r}
            fill="none"
            stroke="rgba(255,255,255,0.12)"
            strokeWidth="2.4"
            strokeDasharray={`${arcLen} ${circ}`}
            strokeLinecap="round"
            transform="rotate(135 18 18)"
          />
          <circle
            cx="18"
            cy="18"
            r={r}
            fill="none"
            stroke={accentHex}
            strokeWidth="2.4"
            strokeDasharray={`${Math.max(0.5, arcLen * norm)} ${circ}`}
            strokeLinecap="round"
            transform="rotate(135 18 18)"
            style={{ filter: `drop-shadow(0 0 4px ${accentHex})` }}
          />
          <circle cx="18" cy="18" r="10.2" fill="#14141B" stroke="rgba(255,255,255,0.14)" strokeWidth="1" />
          <g transform={`rotate(${angle} 18 18)`}>
            <line x1="18" y1="18" x2="18" y2="10" stroke={accentHex} strokeWidth="1.8" strokeLinecap="round" />
          </g>
        </svg>
      </div>
      {label && (
        <span className="text-[9px] font-mono text-zinc-500 leading-none mt-0.5">{label}</span>
      )}
    </div>
  )
}

function VerticalFader({
  value,
  accentHex,
  onChange,
}: {
  value: number
  accentHex: string
  onChange: (v: number) => void
}) {
  const trackRef = useRef<HTMLDivElement | null>(null)
  const dragging = useRef(false)
  const maxGain = 1.25
  const pct = Math.max(0, Math.min(1, value / maxGain))

  const updateFromClientY = (clientY: number) => {
    const el = trackRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const ratio = 1 - Math.max(0, Math.min(1, (clientY - rect.top) / rect.height))
    onChange(Number((ratio * maxGain).toFixed(2)))
  }

  return (
    <div className="flex flex-col items-center select-none shrink-0 w-12">
      <div className="flex items-center gap-1.5">
        <div
          ref={trackRef}
          onPointerDown={(e) => {
            dragging.current = true
            e.currentTarget.setPointerCapture(e.pointerId)
            updateFromClientY(e.clientY)
          }}
          onPointerMove={(e) => {
            if (dragging.current) updateFromClientY(e.clientY)
          }}
          onPointerUp={(e) => {
            dragging.current = false
            e.currentTarget.releasePointerCapture(e.pointerId)
          }}
          onDoubleClick={() => onChange(1)}
          title="Volumen en dB · Doble clic para 0.0 dB"
          className="relative w-5 h-12 flex items-center justify-center cursor-ns-resize"
        >
          <div className="w-[3px] h-full rounded-full bg-white/10 overflow-hidden relative">
            <div
              className="absolute bottom-0 left-0 right-0 rounded-full"
              style={{ height: `${pct * 100}%`, backgroundColor: accentHex, opacity: 0.85 }}
            />
          </div>
          <div
            className="absolute left-1/2 -translate-x-1/2 w-4 h-2.5 rounded-[3px] bg-gradient-to-b from-zinc-200 to-zinc-400 border border-white/60 shadow-md flex items-center justify-center pointer-events-none"
            style={{ bottom: `calc(${pct * 100}% - 5px)`, boxShadow: `0 0 8px ${accentHex}66` }}
          >
            <span className="w-2.5 h-[1.5px] rounded-full" style={{ backgroundColor: accentHex }} />
          </div>
        </div>

        <div className="flex flex-col justify-between h-11 text-[8px] font-mono text-zinc-500 leading-none">
          <span>dB</span>
          <span>0</span>
          <span>-dB</span>
        </div>
      </div>

      <span className="text-[9px] font-mono text-zinc-400 mt-0.5 whitespace-nowrap">
        {gainToDbLabel(value)}
      </span>
    </div>
  )
}

function VerticalVuMeter({ level, accentHex }: { level: number; accentHex: string }) {
  const segments = 10
  const litL = Math.round(Math.min(1, level) * segments)
  const litR = Math.round(Math.min(1, level * 0.92) * segments)

  const segColor = (idxFromBottom: number) => {
    if (idxFromBottom >= 8) return "#FBBF24"
    if (idxFromBottom >= 5) return "#38BDF8"
    return accentHex
  }

  return (
    <div className="flex items-center gap-[3px] h-12 py-0.5 shrink-0">
      {[litL, litR].map((lit, col) => (
        <div key={col} className="flex flex-col-reverse gap-[2px] h-full">
          {Array.from({ length: segments }).map((_, i) => {
            const on = i < lit
            return (
              <span
                key={i}
                className="w-1.5 flex-1 rounded-[1px] transition-opacity duration-75"
                style={{
                  backgroundColor: on ? segColor(i) : "rgba(255,255,255,0.08)",
                  opacity: on ? 0.95 : 1,
                }}
              />
            )
          })}
        </div>
      ))}
    </div>
  )
}

function MasterVuMeter({ level }: { level: number }) {
  const segments = 24
  const litL = Math.round(Math.min(1, level) * segments)
  const litR = Math.round(Math.min(1, level * 0.94) * segments)

  const segColor = (i: number) => {
    if (i >= 20) return "#FBBF24"
    if (i >= 14) return "#22D3EE"
    return "#A78BFA"
  }

  return (
    <div className="hidden md:flex flex-col gap-1 shrink-0">
      {[litL, litR].map((lit, row) => (
        <div key={row} className="flex items-center gap-[2px]">
          {Array.from({ length: segments }).map((_, i) => (
            <span
              key={i}
              className="w-[3px] h-2 rounded-[1px]"
              style={{
                backgroundColor: i < lit ? segColor(i) : "rgba(255,255,255,0.1)",
              }}
            />
          ))}
        </div>
      ))}
    </div>
  )
}

function StemWaveform({
  url,
  hex,
  progress,
  duration,
  silenced,
  onSeek,
}: {
  url: string
  hex: string
  progress: number
  duration: number
  silenced: boolean
  onSeek: (time: number) => void
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [peaks, setPeaks] = useState<number[] | null>(() => peaksCache.get(url) || null)
  const [width, setWidth] = useState(500)

  useEffect(() => {
    let cancelled = false
    if (peaksCache.has(url)) {
      setPeaks(peaksCache.get(url) || null)
      return
    }
    extractPeaks(url, 240)
      .then((data) => {
        if (!cancelled) setPeaks(data)
      })
      .catch(() => {
        if (!cancelled) {
          const fallback = Array.from({ length: 200 }, (_, i) =>
            0.1 + 0.55 * Math.abs(Math.sin(i * 0.27) * Math.cos(i * 0.11))
          )
          setPeaks(fallback)
        }
      })
    return () => { cancelled = true }
  }, [url])

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const update = () => setWidth(Math.max(140, Math.floor(el.clientWidth)))
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const height = 56
    const dpr = window.devicePixelRatio || 1
    canvas.width = width * dpr
    canvas.height = height * dpr
    const ctx = canvas.getContext("2d")
    if (!ctx) return

    ctx.scale(dpr, dpr)
    ctx.clearRect(0, 0, width, height)

    const midY = height / 2
    ctx.strokeStyle = "rgba(255,255,255,0.08)"
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.moveTo(0, midY)
    ctx.lineTo(width, midY)
    ctx.stroke()

    const data = peaks || Array.from({ length: 180 }, (_, i) => 0.06 + 0.1 * Math.abs(Math.sin(i * 0.24)))
    const count = data.length
    const step = width / count
    const barW = Math.max(1, step - 0.9)
    const playX = Math.max(0, Math.min(width, progress * width))

    for (let i = 0; i < count; i++) {
      const amp = Math.max(0.03, data[i])
      const barH = amp * (height - 8)
      const x = i * step
      const y = midY - barH / 2
      const isPlayed = x <= playX

      ctx.fillStyle = hex
      ctx.globalAlpha = silenced ? 0.18 : !peaks ? 0.22 : isPlayed ? 0.95 : 0.45
      ctx.fillRect(x, y, barW, barH)
    }

    ctx.globalAlpha = 1
  }, [peaks, width, progress, hex, silenced])

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!duration || !containerRef.current) return
    const rect = containerRef.current.getBoundingClientRect()
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
    onSeek(ratio * duration)
  }

  return (
    <div
      ref={containerRef}
      onClick={handleClick}
      title="Clic en la onda para saltar a ese segundo"
      className="flex-1 min-w-0 h-14 cursor-pointer flex items-center relative"
    >
      <canvas ref={canvasRef} className="w-full h-14 block" />
    </div>
  )
}

interface TrackAudioNode {
  gain: GainNode
  panner: StereoPannerNode
  lowFilter: BiquadFilterNode
  highFilter: BiquadFilterNode
  analyser: AnalyserNode
}

const EQ_BANDS = [
  { freq: 60, label: "60Hz" },
  { freq: 230, label: "230Hz" },
  { freq: 910, label: "910Hz" },
  { freq: 3600, label: "3.6kHz" },
  { freq: 8000, label: "8kHz" },
  { freq: 14000, label: "14kHz" },
]

const EQ_PRESETS: Record<string, { label: string; gains: number[] }> = {
  flat: { label: "Plano", gains: [0, 0, 0, 0, 0, 0] },
  vocal: { label: "Vocal Boost", gains: [-2, 0, 3, 4, 2, 1] },
  bass: { label: "Bass Boost", gains: [6, 4, 0, -1, 0, 1] },
  karaoke: { label: "Karaoke / Brillo", gains: [-1, 1, 2, 4, 4, 3] },
  warm: { label: "Cálido", gains: [3, 2, 1, -1, -2, -1] },
  pop: { label: "Pop / Punch", gains: [3, 1, -1, 2, 3, 2] },
}

function buildSmoothEqPath(pts: { x: number; y: number }[], minY: number, maxY: number): string {
  if (pts.length === 0) return ""
  const clampY = (v: number) => Math.max(minY, Math.min(maxY, v))
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)]
    const p1 = pts[i]
    const p2 = pts[i + 1]
    const p3 = pts[Math.min(pts.length - 1, i + 2)]
    const cp1x = p1.x + (p2.x - p0.x) / 6
    const cp1y = clampY(p1.y + (p2.y - p0.y) / 6)
    const cp2x = p2.x - (p3.x - p1.x) / 6
    const cp2y = clampY(p2.y - (p3.y - p1.y) / 6)
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`
  }
  return d
}

interface EqPointerEventLike {
  clientX: number
  clientY: number
  pointerId: number
  currentTarget: SVGSVGElement
  preventDefault: () => void
}

function EqCurveEditor({
  gains,
  enabled,
  preset,
  onToggleEnabled,
  onSelectPreset,
  onChangeBand,
}: {
  gains: number[]
  enabled: boolean
  preset: string
  onToggleEnabled: () => void
  onSelectPreset: (key: string) => void
  onChangeBand: (idx: number, val: number) => void
}) {
  const dragIdxRef = useRef<number | null>(null)
  const [activeIdx, setActiveIdx] = useState<number | null>(null)

  const VB_W = 640
  const VB_H = 188
  const PAD_L = 52
  const PAD_R = 24
  const PAD_T = 22
  const PAD_B = 28
  const plotW = VB_W - PAD_L - PAD_R
  const plotH = VB_H - PAD_T - PAD_B
  const bottomY = PAD_T + plotH

  const bandX = (i: number) => PAD_L + ((i + 0.5) / EQ_BANDS.length) * plotW
  const gainToY = (g: number) => PAD_T + ((12 - g) / 24) * plotH
  const yToGain = (y: number) => Math.max(-12, Math.min(12, Math.round(12 - ((y - PAD_T) / plotH) * 24)))

  const toSvgCoords = (svg: SVGSVGElement, clientX: number, clientY: number) => {
    const rect = svg.getBoundingClientRect()
    return {
      x: ((clientX - rect.left) / Math.max(1, rect.width)) * VB_W,
      y: ((clientY - rect.top) / Math.max(1, rect.height)) * VB_H,
    }
  }

  const nearestBand = (x: number) => {
    let best = 0
    let bestDist = Infinity
    for (let i = 0; i < EQ_BANDS.length; i++) {
      const dist = Math.abs(x - bandX(i))
      if (dist < bestDist) {
        bestDist = dist
        best = i
      }
    }
    return best
  }

  const handlePointerDown = (e: EqPointerEventLike) => {
    e.preventDefault()
    const svg = e.currentTarget
    const { x, y } = toSvgCoords(svg, e.clientX, e.clientY)
    const idx = nearestBand(x)
    dragIdxRef.current = idx
    setActiveIdx(idx)
    svg.setPointerCapture(e.pointerId)
    onChangeBand(idx, yToGain(y))
  }

  const handlePointerMove = (e: EqPointerEventLike) => {
    const { x, y } = toSvgCoords(e.currentTarget, e.clientX, e.clientY)
    if (dragIdxRef.current !== null) {
      onChangeBand(dragIdxRef.current, yToGain(y))
    } else if (x >= PAD_L && x <= PAD_L + plotW) {
      setActiveIdx(nearestBand(x))
    }
  }

  const handlePointerUp = () => {
    dragIdxRef.current = null
  }

  const handleDoubleClick = (e: { clientX: number; clientY: number; currentTarget: SVGSVGElement }) => {
    const { x } = toSvgCoords(e.currentTarget, e.clientX, e.clientY)
    onChangeBand(nearestBand(x), 0)
  }

  const nodes = EQ_BANDS.map((band, i) => ({
    ...band,
    x: bandX(i),
    y: gainToY(gains[i] ?? 0),
    gain: gains[i] ?? 0,
  }))
  const curvePts = [
    { x: PAD_L, y: nodes[0].y },
    ...nodes.map((n) => ({ x: n.x, y: n.y })),
    { x: PAD_L + plotW, y: nodes[nodes.length - 1].y },
  ]
  const linePath = buildSmoothEqPath(curvePts, PAD_T, bottomY)
  const areaPath = `${linePath} L ${(PAD_L + plotW).toFixed(1)} ${bottomY.toFixed(1)} L ${PAD_L.toFixed(1)} ${bottomY.toFixed(1)} Z`

  return (
    <div className="md:col-span-12 mt-2 rounded-2xl border border-white/[0.08] bg-[#0b0b12]/90 overflow-hidden shadow-lg shadow-black/40">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-white/[0.07] bg-white/[0.02]">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold tracking-tight text-white">EQ Master</span>
          <span
            className={`w-1.5 h-1.5 rounded-full transition ${
              enabled ? "bg-violet-400 shadow-[0_0_8px_#a78bfa]" : "bg-zinc-600"
            }`}
          />
          {activeIdx !== null && (
            <span className="ml-1 text-[10px] font-mono text-zinc-400">
              {EQ_BANDS[activeIdx].label}:{" "}
              <span className="text-cyan-300">
                {(gains[activeIdx] ?? 0) > 0 ? `+${gains[activeIdx]}` : gains[activeIdx] ?? 0} dB
              </span>
            </span>
          )}
        </div>
        <div className="flex items-center gap-2.5">
          <select
            value={preset}
            onChange={(e) => onSelectPreset(e.target.value)}
            aria-label="Preset de ecualizador"
            className="rounded-lg border border-white/10 bg-black/60 px-2.5 py-1 text-[11px] font-medium text-zinc-200 outline-none focus:border-violet-400/50 cursor-pointer"
          >
            {Object.entries(EQ_PRESETS).map(([key, p]) => (
              <option key={key} value={key} className="bg-zinc-950 text-zinc-100">
                {p.label}
              </option>
            ))}
            {preset === "custom" && (
              <option value="custom" className="bg-zinc-950 text-zinc-100">
                Personalizado
              </option>
            )}
          </select>
          <button
            type="button"
            onClick={onToggleEnabled}
            aria-pressed={enabled}
            className={`relative inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[10px] font-mono font-semibold cursor-pointer transition ${
              enabled
                ? "border-emerald-400/50 bg-emerald-500/20 text-emerald-200 shadow-[0_0_12px_rgba(16,185,129,0.28)]"
                : "border-white/10 bg-black/50 text-zinc-400"
            }`}
          >
            <span>{enabled ? "ON" : "OFF"}</span>
            <span className={`w-3 h-3 rounded-full transition ${enabled ? "bg-emerald-400" : "bg-zinc-600"}`} />
          </button>
        </div>
      </div>

      <div className="px-2 pt-2 pb-1.5">
        <svg
          viewBox={`0 0 ${VB_W} ${VB_H}`}
          className={`w-full h-[188px] select-none touch-none cursor-crosshair transition-opacity ${
            enabled ? "opacity-100" : "opacity-35"
          }`}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onPointerLeave={() => {
            if (dragIdxRef.current === null) setActiveIdx(null)
          }}
          onDoubleClick={handleDoubleClick}
        >
          <defs>
            <linearGradient id="auralisEqStroke" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#a855f7" />
              <stop offset="50%" stopColor="#818cf8" />
              <stop offset="100%" stopColor="#22d3ee" />
            </linearGradient>
            <linearGradient id="auralisEqFill" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#9333ea" stopOpacity="0.28" />
              <stop offset="55%" stopColor="#6366f1" stopOpacity="0.18" />
              <stop offset="100%" stopColor="#06b6d4" stopOpacity="0.22" />
            </linearGradient>
            <filter id="auralisEqGlow" x="-20%" y="-20%" width="140%" height="140%">
              <feGaussianBlur stdDeviation="2.5" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>

          <rect
            x={PAD_L}
            y={PAD_T}
            width={plotW}
            height={plotH}
            fill="rgba(255,255,255,0.015)"
            stroke="rgba(255,255,255,0.08)"
            strokeWidth="1"
          />

          {[12, 6, 0, -6, -12].map((db) => {
            const y = gainToY(db)
            return (
              <g key={db}>
                <line
                  x1={PAD_L}
                  y1={y}
                  x2={PAD_L + plotW}
                  y2={y}
                  stroke={db === 0 ? "rgba(255,255,255,0.18)" : "rgba(255,255,255,0.05)"}
                  strokeWidth="1"
                />
                {(db === 12 || db === 0 || db === -12) && (
                  <text
                    x={PAD_L - 8}
                    y={y + 3}
                    textAnchor="end"
                    fontSize="10"
                    fill="#71717a"
                    style={{ fontFamily: "ui-monospace, SFMono-Regular, monospace" }}
                  >
                    {db > 0 ? `+${db} dB` : `${db} dB`}
                  </text>
                )}
              </g>
            )
          })}

          {nodes.map((n, i) => (
            <g key={n.freq}>
              <line
                x1={n.x}
                y1={n.y}
                x2={n.x}
                y2={bottomY}
                stroke={activeIdx === i ? "rgba(167,139,250,0.45)" : "rgba(255,255,255,0.14)"}
                strokeWidth="1"
                strokeDasharray="3 4"
              />
              <text
                x={n.x}
                y={bottomY + 18}
                textAnchor="middle"
                fontSize="10"
                fill={activeIdx === i ? "#e4e4e7" : "#a1a1aa"}
                style={{ fontFamily: "ui-monospace, SFMono-Regular, monospace" }}
              >
                {n.label}
              </text>
            </g>
          ))}

          <path d={areaPath} fill="url(#auralisEqFill)" />
          <path
            d={linePath}
            fill="none"
            stroke="url(#auralisEqStroke)"
            strokeWidth="2.5"
            filter="url(#auralisEqGlow)"
          />

          {nodes.map((n, i) => {
            const isHi = activeIdx === i
            const color = i < 2 ? "#a855f7" : i < 4 ? "#60a5fa" : "#22d3ee"
            return (
              <g key={n.freq}>
                <circle cx={n.x} cy={n.y} r={isHi ? 12 : 9} fill={color} fillOpacity={isHi ? 0.25 : 0.14} />
                <circle cx={n.x} cy={n.y} r={isHi ? 6.5 : 5.5} fill="#09090f" stroke={color} strokeWidth="2" />
                <circle cx={n.x} cy={n.y} r="2.6" fill={color} />
                {(isHi || n.gain !== 0) && (
                  <text
                    x={n.x}
                    y={Math.max(12, n.y - 12)}
                    textAnchor="middle"
                    fontSize="9.5"
                    fill={isHi ? "#f4f4f5" : "#a1a1aa"}
                    style={{ fontFamily: "ui-monospace, SFMono-Regular, monospace" }}
                  >
                    {n.gain > 0 ? `+${n.gain}` : n.gain}
                  </text>
                )}
              </g>
            )
          })}
        </svg>
        <div className="px-2 pb-0.5 text-center text-[10px] text-zinc-500">
          Arrastra los puntos para ecualizar · Doble clic en una banda para volver a 0 dB
        </div>
      </div>
    </div>
  )
}

export function Mixer({ job }: { job: AudioJob }) {
  const [isPlaying, setIsPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(job.duration_seconds || 0)

  const [liveSemitones, setLiveSemitones] = useState<number>(0)
  const [liveTempo, setLiveTempo] = useState<number>(1.0)
  const [exportFormat, setExportFormat] = useState<ExportFormat>("mp3")
  const [downloadingStem, setDownloadingStem] = useState<string | null>(null)

  const [volumes, setVolumes] = useState<Record<string, number>>({})
  const [pans, setPans] = useState<Record<string, number>>({})
  const [masterVol, setMasterVol] = useState(1)
  const [muted, setMuted] = useState<Record<string, boolean>>({})
  const [soloed, setSoloed] = useState<Record<string, boolean>>({})
  const [dryWet, setDryWet] = useState(100)
  const [levels, setLevels] = useState<Record<string, number>>({})
  const [masterLevel, setMasterLevel] = useState(0)

  const [loopA, setLoopA] = useState<number | null>(null)
  const [loopB, setLoopB] = useState<number | null>(null)
  const [loopActive, setLoopActive] = useState(false)

  const [metronomeOn, setMetronomeOn] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [zipping, setZipping] = useState(false)
  const [extractingKit, setExtractingKit] = useState(false)
  const [packingDaw, setPackingDaw] = useState(false)
  const [producerProgress, setProducerProgress] = useState("")
  const [kitToast, setKitToast] = useState<string | null>(null)

  const audioRefs = useRef<Record<string, HTMLAudioElement>>({})
  const nodesRef = useRef<Record<string, TrackAudioNode>>({})
  const playCtxRef = useRef<AudioContext | null>(null)
  const masterGainRef = useRef<GainNode | null>(null)
  const masterAnalyserRef = useRef<AnalyserNode | null>(null)
  const pitchShiftRef = useRef<Tone.PitchShift | null>(null)
  const vocalBusRef = useRef<GainNode | null>(null)
  const musicBusRef = useRef<GainNode | null>(null)
  const percBusRef = useRef<GainNode | null>(null)
  const vocalBypassGainRef = useRef<GainNode | null>(null)
  const vocalWetGainRef = useRef<GainNode | null>(null)
  const musicBypassGainRef = useRef<GainNode | null>(null)
  const musicWetGainRef = useRef<GainNode | null>(null)
  const vocalStretchDelayRef = useRef<DelayNode | null>(null)
  const musicStretchDelayRef = useRef<DelayNode | null>(null)
  const percDelayRef = useRef<DelayNode | null>(null)
  const vocalStretchRef = useRef<{ node: StretchNode; latencySec: number } | null>(null)
  const musicStretchRef = useRef<{ node: StretchNode; latencySec: number } | null>(null)
  const stretchInitPromiseRef = useRef<Promise<boolean> | null>(null)
  const liveSemitonesRef = useRef<number>(0)
  const [pitchEngineStatus, setPitchEngineStatus] = useState<"idle" | "loading" | "wasm" | "fallback">("idle")
  const eqNodesRef = useRef<BiquadFilterNode[]>([])
  const [eqOpen, setEqOpen] = useState(false)
  const [eqEnabled, setEqEnabled] = useState(true)
  const [eqPreset, setEqPreset] = useState<string>("flat")
  const [eqGains, setEqGains] = useState<number[]>([0, 0, 0, 0, 0, 0])
  const metroCtxRef = useRef<AudioContext | null>(null)

  const allEntries = job.signed_urls ? Object.entries(job.signed_urls) : []
  const stems = allEntries.filter(([name]) => !name.includes("midi") && !name.includes("srt"))
  const [localStemUrls, setLocalStemUrls] = useState<Record<string, string>>({})
  const stemsCacheSig = stems.map(([name, u]) => `${name}:${getStemCacheKey(u)}`).join("|")

  useEffect(() => {
    let cancelled = false
    const createdBlobUrls: string[] = []
    setLocalStemUrls({})

    if (!stems.length) return

    stems.forEach(([stemName, remoteUrl]) => {
      void (async () => {
        try {
          const res = await fetchWithStemCache(remoteUrl)
          if (!res.ok) throw new Error(`HTTP ${res.status}`)
          const blob = await res.blob()
          const objectUrl = URL.createObjectURL(blob)
          if (cancelled) {
            URL.revokeObjectURL(objectUrl)
            return
          }
          createdBlobUrls.push(objectUrl)
          setLocalStemUrls((prev) => ({ ...prev, [stemName]: objectUrl }))
        } catch {
          if (!cancelled) {
            setLocalStemUrls((prev) => ({ ...prev, [stemName]: remoteUrl }))
          }
        }
      })()
    })

    return () => {
      cancelled = true
      createdBlobUrls.forEach((u) => URL.revokeObjectURL(u))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job.id, stemsCacheSig])
  const midiUrl = job.signed_urls?.archivo_midi
  const srtUrl = job.signed_urls?.subtitulos_srt

  const hasDryWet = Boolean(job.signed_urls?.original_dry && (job.signed_urls?.clean_wet || job.signed_urls?.demo_vocal_pro))
  const wetKey = job.signed_urls?.clean_wet ? "clean_wet" : "demo_vocal_pro"
  const hasVocalGuide = Boolean(job.signed_urls?.vocals && job.signed_urls?.no_vocals)

  const analysis = job.parameters?.analysis as { lufs?: number; true_peak?: number; warnings?: string[] } | undefined
  const chords = (job.parameters?.chords as { time: number; chord: string }[] | undefined) || []
  const lyrics = (job.parameters?.lyrics as { start: number; end: number; text: string }[] | undefined) || []
  const vocalRange = job.parameters?.vocal_range as { min_note: string; max_note: string; suggestion: string } | undefined

  useEffect(() => {
    eqNodesRef.current.forEach((node, idx) => {
      node.gain.value = eqEnabled ? (eqGains[idx] ?? 0) : 0
    })
  }, [eqGains, eqEnabled])

  const applyEqPreset = (key: string) => {
    const preset = EQ_PRESETS[key]
    if (!preset) return
    setEqPreset(key)
    setEqGains([...preset.gains])
    setEqEnabled(true)
  }

  const updateEqBand = (idx: number, val: number) => {
    setEqPreset("custom")
    setEqEnabled(true)
    setEqGains((prev) => prev.map((g, i) => (i === idx ? val : g)))
  }
  const ensureWasmStretchNodes = async (ctx: AudioContext): Promise<boolean> => {
    if (vocalStretchRef.current && musicStretchRef.current) return true
    if (stretchInitPromiseRef.current) return stretchInitPromiseRef.current

    setPitchEngineStatus("loading")
    const initPromise = (async () => {
      try {
        const [vocal, music] = await Promise.all([
          createLiveStretchNode(ctx, { isVocal: true }),
          createLiveStretchNode(ctx, { isVocal: false }),
        ])
        vocalStretchRef.current = vocal
        musicStretchRef.current = music

        if (vocalBusRef.current && vocalWetGainRef.current && vocalStretchDelayRef.current) {
          vocalBusRef.current.connect(vocal.node)
          vocal.node.connect(vocalStretchDelayRef.current)
          vocalStretchDelayRef.current.connect(vocalWetGainRef.current)
        }
        if (musicBusRef.current && musicWetGainRef.current && musicStretchDelayRef.current) {
          musicBusRef.current.connect(music.node)
          music.node.connect(musicStretchDelayRef.current)
          musicStretchDelayRef.current.connect(musicWetGainRef.current)
        }
        return true
      } catch (err) {
        console.warn("[Auralis] Signalsmith WASM fallback a Tone.PitchShift:", err)
        return false
      }
    })()

    stretchInitPromiseRef.current = initPromise
    const ok = await initPromise
    if (!ok) {
      stretchInitPromiseRef.current = null
      setPitchEngineStatus("fallback")
    }
    return ok
  }

  const syncPitchEngine = async (semitones: number) => {
    const ctx = playCtxRef.current
    const vBypass = vocalBypassGainRef.current
    const vWet = vocalWetGainRef.current
    const mBypass = musicBypassGainRef.current
    const mWet = musicWetGainRef.current
    const pDelay = percDelayRef.current
    const vDelay = vocalStretchDelayRef.current
    const mDelay = musicStretchDelayRef.current
    if (!ctx || !vBypass || !vWet || !mBypass || !mWet || !pDelay || !vDelay || !mDelay) return

    const now = ctx.currentTime
    if (Math.abs(semitones) < 1e-4) {
      vBypass.gain.setTargetAtTime(1, now, 0.008)
      vWet.gain.setTargetAtTime(0, now, 0.008)
      mBypass.gain.setTargetAtTime(1, now, 0.008)
      mWet.gain.setTargetAtTime(0, now, 0.008)
      pDelay.delayTime.setValueAtTime(0, now)
      if (pitchShiftRef.current) {
        pitchShiftRef.current.pitch = 0
        pitchShiftRef.current.wet.value = 0
      }
      if (vocalStretchRef.current) {
        void vocalStretchRef.current.node.schedule({ active: false, semitones: 0 })
      }
      if (musicStretchRef.current) {
        void musicStretchRef.current.node.schedule({ active: false, semitones: 0 })
      }
      setPitchEngineStatus("idle")
      return
    }

    const ok = await ensureWasmStretchNodes(ctx)
    const latest = liveSemitonesRef.current
    if (Math.abs(latest) < 1e-4) {
      return
    }

    const t = ctx.currentTime
    if (ok && vocalStretchRef.current && musicStretchRef.current) {
      const vLat = vocalStretchRef.current.latencySec
      const mLat = musicStretchRef.current.latencySec
      const maxLat = Math.max(vLat, mLat)

      vDelay.delayTime.setValueAtTime(Math.max(0, maxLat - vLat), t)
      mDelay.delayTime.setValueAtTime(Math.max(0, maxLat - mLat), t)
      pDelay.delayTime.setValueAtTime(maxLat, t)

      liveSemitonesRef.current = liveSemitones
      void syncPitchEngine(liveSemitones)

      await Promise.all([
        vocalStretchRef.current.node.schedule({
          active: true,
          semitones: latest,
          tonalityHz: 8000,
          formantCompensation: true,
          formantBaseHz: 0,
        }),
        musicStretchRef.current.node.schedule({
          active: true,
          semitones: latest,
          tonalityHz: 8000,
          formantCompensation: false,
          formantBaseHz: 0,
        }),
      ])

      if (Math.abs(liveSemitonesRef.current) < 1e-4) return
      const sw = ctx.currentTime
      vBypass.gain.setTargetAtTime(0, sw, 0.008)
      vWet.gain.setTargetAtTime(1, sw, 0.008)
      mBypass.gain.setTargetAtTime(0, sw, 0.008)
      mWet.gain.setTargetAtTime(1, sw, 0.008)
      setPitchEngineStatus("wasm")
    } else if (pitchShiftRef.current) {
      vBypass.gain.setTargetAtTime(1, t, 0.008)
      vWet.gain.setTargetAtTime(0, t, 0.008)
      mBypass.gain.setTargetAtTime(1, t, 0.008)
      mWet.gain.setTargetAtTime(0, t, 0.008)
      pDelay.delayTime.setValueAtTime(0, t)
      pitchShiftRef.current.pitch = latest
      pitchShiftRef.current.wet.value = 1
      setPitchEngineStatus("fallback")
    }
  }

  const attachWebAudioNodes = () => {
    try {
      if (!playCtxRef.current) {
        const toneCtx = Tone.getContext()
        const ctx = toneCtx.rawContext as AudioContext
        const vocalBus = ctx.createGain()
        const musicBus = ctx.createGain()
        const percBus = ctx.createGain()

        const vocalBypass = ctx.createGain()
        const vocalWet = ctx.createGain()
        vocalWet.gain.value = 0

        const musicBypass = ctx.createGain()
        const musicWet = ctx.createGain()
        musicWet.gain.value = 0

        const vStretchDelay = ctx.createDelay(1.0)
        const mStretchDelay = ctx.createDelay(1.0)
        const pDelay = ctx.createDelay(1.0)

        const tonalBypassSum = ctx.createGain()
        const mGain = ctx.createGain()
        const mAnalyser = ctx.createAnalyser()
        mAnalyser.fftSize = 256

        const fallbackShifter = new Tone.PitchShift({
          pitch: 0,
          windowSize: 0.12,
          delayTime: 0,
          feedback: 0,
          wet: 0,
        })

        const eqFilters = EQ_BANDS.map((band, idx) => {
          const f = ctx.createBiquadFilter()
          f.type = idx === 0 ? "lowshelf" : idx === EQ_BANDS.length - 1 ? "highshelf" : "peaking"
          f.frequency.value = band.freq
          if (f.type === "peaking") f.Q.value = 1.2
          f.gain.value = eqEnabled ? eqGains[idx] : 0
          return f
        })

        vocalBus.connect(vocalBypass)
        musicBus.connect(musicBypass)
        vocalBypass.connect(tonalBypassSum)
        musicBypass.connect(tonalBypassSum)
        Tone.connect(tonalBypassSum, fallbackShifter)
        Tone.connect(fallbackShifter, mGain)

        vocalWet.connect(mGain)
        musicWet.connect(mGain)

        percBus.connect(pDelay)
        pDelay.connect(mGain)

        mGain.connect(eqFilters[0])
        for (let i = 0; i < eqFilters.length - 1; i++) {
          eqFilters[i].connect(eqFilters[i + 1])
        }
        eqFilters[eqFilters.length - 1].connect(mAnalyser)
        mAnalyser.connect(ctx.destination)

        playCtxRef.current = ctx
        vocalBusRef.current = vocalBus
        musicBusRef.current = musicBus
        percBusRef.current = percBus
        vocalBypassGainRef.current = vocalBypass
        vocalWetGainRef.current = vocalWet
        musicBypassGainRef.current = musicBypass
        musicWetGainRef.current = musicWet
        vocalStretchDelayRef.current = vStretchDelay
        musicStretchDelayRef.current = mStretchDelay
        percDelayRef.current = pDelay
        masterGainRef.current = mGain
        masterAnalyserRef.current = mAnalyser
        pitchShiftRef.current = fallbackShifter
        eqNodesRef.current = eqFilters
      }
      const ctx = playCtxRef.current
      const mGain = masterGainRef.current
      if (!ctx || !mGain) return
      if (ctx.state === "suspended") ctx.resume().catch(() => {})

      Object.entries(audioRefs.current).forEach(([stem, audioEl]) => {
        if (!nodesRef.current[stem]) {
          const src = ctx.createMediaElementSource(audioEl)
          const lowFilter = ctx.createBiquadFilter()
          lowFilter.type = "lowshelf"
          lowFilter.frequency.value = 260

          const highFilter = ctx.createBiquadFilter()
          highFilter.type = "highshelf"
          highFilter.frequency.value = 3200

          const gain = ctx.createGain()
          const panner = ctx.createStereoPanner()
          const analyser = ctx.createAnalyser()
          analyser.fftSize = 256

          const busType = classifyStemBus(stem)
          const targetBus =
            busType === "vocal"
              ? vocalBusRef.current
              : busType === "perc"
                ? percBusRef.current
                : musicBusRef.current

          src.connect(lowFilter)
          lowFilter.connect(highFilter)
          highFilter.connect(gain)
          gain.connect(panner)
          panner.connect(analyser)
          analyser.connect(targetBus || mGain)

          nodesRef.current[stem] = { gain, panner, lowFilter, highFilter, analyser }
        }
      })

      if (Math.abs(liveSemitonesRef.current) > 1e-4) {
        void syncPitchEngine(liveSemitonesRef.current)
      }
    } catch (err) {
      console.warn("[Auralis] Error iniciando grafo Web Audio / Signalsmith:", err)
    }
  }
  

  useEffect(() => {
    Object.values(audioRefs.current).forEach((a) => a.pause())
    audioRefs.current = {}
    nodesRef.current = {}
    setIsPlaying(false)
    setCurrentTime(0)
    setDuration(job.duration_seconds || 0)
    setLiveSemitones(0)
    setLiveTempo(1.0)
    setMuted({})
    setSoloed({})
    setPans({})
    setLevels({})
    setMasterLevel(0)
    setLoopA(null)
    setLoopB(null)
    setLoopActive(false)
    setMetronomeOn(false)
    setDryWet(100)

    if (hasDryWet) {
      setVolumes({ original_dry: 0, [wetKey]: 1 })
    } else {
      setVolumes({})
    }
  }, [job.id, hasDryWet, wetKey])

  useEffect(() => {
    const anySolo = Object.values(soloed).some(Boolean)
    if (masterGainRef.current) {
      masterGainRef.current.gain.value = masterVol
    }

    if (pitchShiftRef.current) {
      pitchShiftRef.current.pitch = liveSemitones
      pitchShiftRef.current.wet.value = liveSemitones === 0 ? 0 : 1
    }

    Object.entries(audioRefs.current).forEach(([stem, audio]) => {
      const isMutedBySolo = anySolo && !soloed[stem]
      const silenced = Boolean(muted[stem] || isMutedBySolo)
      const trackVol = volumes[stem] ?? 1
      const trackPan = pans[stem] ?? 0

      audio.muted = silenced
      audio.preservesPitch = true
      audio.playbackRate = liveTempo

      const node = nodesRef.current[stem]
      if (node) {
        node.gain.gain.value = silenced ? 0 : trackVol
        node.panner.pan.value = trackPan
        audio.volume = 1
      } else {
        audio.volume = Math.max(0, Math.min(1, trackVol * masterVol))
      }
    })
  }, [muted, soloed, volumes, pans, masterVol, liveTempo, liveSemitones])

  useEffect(() => {
    if (!isPlaying) return
    const timer = setInterval(() => {
      const audios = Object.values(audioRefs.current)
      if (!audios.length) return
      const master = audios[0]
      const t = master.currentTime
      setCurrentTime(t)

      if (loopActive && loopA !== null && loopB !== null && loopB > loopA && t >= loopB) {
        audios.forEach((a) => { a.currentTime = loopA })
        setCurrentTime(loopA)
      } else if (master.ended) {
        setIsPlaying(false)
      }
    }, 60)

    return () => clearInterval(timer)
  }, [isPlaying, loopActive, loopA, loopB])

  useEffect(() => {
    if (!isPlaying) {
      setLevels({})
      setMasterLevel(0)
      return
    }
    let rafId = 0
    const buf = new Uint8Array(128)

    const tick = () => {
      const nextLevels: Record<string, number> = {}
      Object.entries(nodesRef.current).forEach(([stem, node]) => {
        node.analyser.getByteTimeDomainData(buf)
        let sum = 0
        for (let i = 0; i < buf.length; i++) {
          const v = (buf[i] - 128) / 128
          sum += v * v
        }
        nextLevels[stem] = Math.min(1, Math.sqrt(sum / buf.length) * 3.4)
      })
      setLevels(nextLevels)

      if (masterAnalyserRef.current) {
        masterAnalyserRef.current.getByteTimeDomainData(buf)
        let sum = 0
        for (let i = 0; i < buf.length; i++) {
          const v = (buf[i] - 128) / 128
          sum += v * v
        }
        setMasterLevel(Math.min(1, Math.sqrt(sum / buf.length) * 3.4))
      }

      rafId = requestAnimationFrame(tick)
    }

    rafId = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafId)
  }, [isPlaying])

  useEffect(() => {
    if (!isPlaying || !metronomeOn || !job.detected_bpm) return

    const effectiveBpm = Math.max(30, job.detected_bpm * liveTempo)
    const intervalMs = (60 / effectiveBpm) * 1000

    if (!metroCtxRef.current) metroCtxRef.current = new AudioContext()
    const ctx = metroCtxRef.current
    if (ctx.state === "suspended") ctx.resume()

    let beat = 0
    const playClick = () => {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = "triangle"
      osc.frequency.value = beat % 4 === 0 ? 1200 : 850
      gain.gain.setValueAtTime(0.18, ctx.currentTime)
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.05)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start()
      osc.stop(ctx.currentTime + 0.05)
      beat++
    }

    playClick()
    const id = setInterval(playClick, intervalMs)
    return () => clearInterval(id)
  }, [isPlaying, metronomeOn, job.detected_bpm, liveTempo])

  const seekAll = (time: number) => {
    const clamped = Math.max(0, Math.min(time, duration || 0))
    Object.values(audioRefs.current).forEach((a) => { a.currentTime = clamped })
    setCurrentTime(clamped)
  }

  const togglePlayAll = () => {
    const audios = Object.values(audioRefs.current)
    if (!audios.length) return

    attachWebAudioNodes()

    if (isPlaying) {
      audios.forEach((a) => a.pause())
      setIsPlaying(false)
    } else {
      const targetTime = audios[0].currentTime
      audios.forEach((a) => {
        a.currentTime = targetTime
        a.preservesPitch = true
        a.playbackRate = liveTempo
        a.play().catch(() => {})
      })
      setIsPlaying(true)
    }
  }

  const stopAll = () => {
    Object.values(audioRefs.current).forEach((a) => {
      a.pause()
      a.currentTime = 0
    })
    setIsPlaying(false)
    setCurrentTime(0)
  }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === "INPUT" || tag === "TEXTAREA") return

      if (e.code === "Space") {
        e.preventDefault()
        togglePlayAll()
      } else if (e.code === "ArrowLeft") {
        e.preventDefault()
        seekAll(currentTime - 5)
      } else if (e.code === "ArrowRight") {
        e.preventDefault()
        seekAll(currentTime + 5)
      } else if (e.code === "KeyL" && loopA !== null && loopB !== null) {
        setLoopActive((prev) => !prev)
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  })

  const handleDryWetChange = (val: number) => {
    setDryWet(val)
    const wetVol = val / 100
    const dryVol = 1 - wetVol
    setVolumes((prev) => ({ ...prev, original_dry: dryVol, [wetKey]: wetVol }))
  }

  const applyVocalGuide = (level: number) => {
    setMuted((p) => ({ ...p, vocals: false, no_vocals: false }))
    setSoloed({})
    setVolumes((p) => ({ ...p, vocals: level, no_vocals: 1 }))
  }

  const handleBounceExport = async () => {
    if (!stems.length) return
    setExporting(true)
    try {
      await exportCustomMixWav(stems, volumes, muted, soloed, job.title, exportFormat, liveSemitones, liveTempo)
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : "No se pudo exportar la mezcla.")
    } finally {
      setExporting(false)
    }
  }

  const handleStemExport = async (stemName: string, url: string) => {
    if (downloadingStem) return
    setDownloadingStem(stemName)
    try {
      await exportSingleStem(stemName, url, dawPrefix, exportFormat, liveSemitones, liveTempo)
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : "No se pudo descargar la pista.")
    } finally {
      setDownloadingStem(null)
    }
  }

  const buildDawPrefix = () => {
    const base = job.title.replace(/\.[^/.]+$/, "").replace(/[^a-zA-Z0-9_-]/g, "_")
    const bpmTag = job.detected_bpm ? `_${Math.round(job.detected_bpm * liveTempo)}BPM` : ""
    const pitchTag = liveSemitones !== 0 ? `_${liveSemitones > 0 ? "+" : ""}${liveSemitones}st` : ""
    return `${base}${bpmTag}${pitchTag}`
  }

  const handleZipDownload = async () => {
    if (!stems.length) return
    setZipping(true)
    try {
      const zip = new JSZip()
      const prefix = buildDawPrefix()
      const pitchTag = Math.abs(liveSemitones) > 1e-4 ? `_${liveSemitones > 0 ? "+" : ""}${liveSemitones}st` : ""
      let actualExt: string = exportFormat
      for (const [name, url] of stems) {
        const { blob, ext } = await buildStemBlob(name, url, exportFormat, liveSemitones, liveTempo)
        actualExt = ext
        zip.file(`${prefix}_${name}${pitchTag}.${ext}`, blob)
      }
      const content = await zip.generateAsync({ type: "blob" })
      triggerDownload(content, `${prefix}_Auralis_Stems_${actualExt.toUpperCase()}${pitchTag}.zip`)
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : "No se pudo generar el archivo ZIP.")
    } finally {
      setZipping(false)
    }
  }

  const newKey = transposeKey(job.detected_key, liveSemitones)
  const drumSources = getDrumSourceEntries(stems)

  const showKitToast = (msg: string) => {
    setKitToast(msg)
    window.setTimeout(() => setKitToast((curr) => (curr === msg ? null : curr)), 4500)
  }

  const handleDrumKitExport = async () => {
    if (!drumSources.entries.length || extractingKit || packingDaw) return
    setExtractingKit(true)
    setProducerProgress("Analizando...")
    try {
      const kitPrefix = `${job.title.replace(/\.[^/.]+$/, "").replace(/[^a-zA-Z0-9_-]/g, "_")}${job.detected_bpm ? `_${Math.round(job.detected_bpm)}BPM` : ""}`
      const { totalHits, pieces } = await exportDrumKitZip({
        stems,
        prefix: kitPrefix,
        bpm: job.detected_bpm,
        musicalKey: job.detected_key,
        onProgress: setProducerProgress,
      })
      showKitToast(`Drum Kit listo: ${totalHits} one-shots (${pieces.join(", ")}) + .sfz`)
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : "No se pudo extraer el Drum Kit.")
    } finally {
      setExtractingKit(false)
      setProducerProgress("")
    }
  }

  const handleDawPackExport = async () => {
    if (!stems.length || packingDaw || extractingKit) return
    setPackingDaw(true)
    setProducerProgress("Preparando...")
    try {
      await exportDawPackZip({
        stems,
        prefix: buildDawPrefix(),
        midiUrl,
        srtUrl,
        bpm: job.detected_bpm,
        originalKey: job.detected_key,
        transposedKey: newKey,
        liveSemitones,
        liveTempo,
        monoSubBass: true,
        onProgress: setProducerProgress,
      })
      showKitToast("Pack DAW exportado (WAV desde 0:00, bajo mono <120 Hz + metadatos)")
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : "No se pudo generar el Pack DAW.")
    } finally {
      setPackingDaw(false)
      setProducerProgress("")
    }
  }
  const progressRatio = duration > 0 ? Math.min(1, currentTime / duration) : 0
  const progressPct = progressRatio * 100
  const dawPrefix = buildDawPrefix()
  const anySolo = Object.values(soloed).some(Boolean)

  return (
    <section className="glass-panel rounded-2xl p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-3.5">
        <div className="min-w-0 flex items-center gap-2.5 flex-wrap">
          <Music className="w-4 h-4 text-violet-400 shrink-0" />
          <h2 className="font-semibold text-sm sm:text-base text-white truncate max-w-[300px] sm:max-w-[400px]">
            {job.title}
          </h2>
          <span className="text-xs text-zinc-400 font-mono">
            {duration > 0 ? `· ${formatTime(duration)}` : ""}
            {stems.length > 0 ? ` · ${stems.length} Stems` : ""}
            {job.detected_bpm ? ` · ${Math.round(job.detected_bpm * liveTempo)} BPM` : ""}
            {job.detected_key ? ` · ${job.detected_key}${newKey ? ` → ${newKey}` : ""}` : ""}
          </span>
          <span
            className={`px-2 py-0.5 rounded-full text-[10px] font-medium border ${
              job.status === "completed"
                ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                : job.status === "failed"
                  ? "bg-red-500/15 text-red-300 border-red-500/30"
                  : "bg-violet-500/15 text-violet-300 border-violet-500/30"
            }`}
          >
            {job.status === "completed" ? "Separación Completa" : job.status}
          </span>
          {Number(job.parameters?.semitones || 0) !== 0 && (
            <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold border bg-violet-500/20 text-violet-200 border-violet-400/35">
              Procesado en {Number(job.parameters?.semitones) > 0 ? `+${job.parameters?.semitones}` : job.parameters?.semitones} st
            </span>
          )}
        </div>

        {job.status === "completed" && (
          <div className="flex items-center gap-2 flex-wrap">
            {midiUrl && (
              <button
                type="button"
                onClick={() => {
                  downloadRemoteFile(midiUrl, `${dawPrefix}.mid`).catch((err: unknown) => {
                    alert(err instanceof Error ? err.message : "No se pudo descargar el archivo .MID.")
                  })
                }}
                className="px-2.5 py-1.5 bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/35 text-amber-200 rounded-lg text-xs font-medium flex items-center gap-1.5 transition cursor-pointer"
              >
                <FileAudio className="w-3.5 h-3.5" /> .MID
              </button>
            )}
            {srtUrl && (
              <button
                type="button"
                onClick={() => {
                  downloadRemoteFile(srtUrl, `${dawPrefix}.srt`).catch((err: unknown) => {
                    alert(err instanceof Error ? err.message : "No se pudo descargar el archivo .SRT.")
                  })
                }}
                className="px-2.5 py-1.5 bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-400/35 text-cyan-200 rounded-lg text-xs font-medium flex items-center gap-1.5 transition cursor-pointer"
              >
                <Subtitles className="w-3.5 h-3.5" /> .SRT
              </button>
            )}
            {stems.length > 0 && (
              <div className="inline-flex items-center rounded-lg border border-white/10 bg-black/30 overflow-hidden">
                {(["mp3", "wav", "flac"] as const).map((fmt, idx) => (
                  <button
                    key={fmt}
                    type="button"
                    onClick={() => setExportFormat(fmt)}
                    disabled={exporting || zipping || downloadingStem !== null}
                    className={`px-2 py-1.5 text-[11px] font-mono font-semibold transition cursor-pointer disabled:opacity-50 ${
                      idx > 0 ? "border-l border-white/10" : ""
                    } ${
                      exportFormat === fmt
                        ? "bg-violet-500/25 text-violet-200"
                        : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    {fmt.toUpperCase()}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={handleBounceExport}
                  disabled={exporting}
                  title={
                    exportFormat === "flac"
                      ? "La mezcla combinada se exporta en WAV sin pérdida; los stems y el ZIP usan FLAC original"
                      : undefined
                  }
                  className="px-3 py-1.5 bg-white/[0.06] hover:bg-white/[0.12] border-l border-white/10 disabled:opacity-50 text-zinc-100 text-xs font-medium flex items-center gap-1.5 transition cursor-pointer"
                >
                  {exporting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Disc3 className="w-3.5 h-3.5 text-emerald-400" />}
                  {exporting ? "Renderizando..." : `Mezcla ${exportFormat === "flac" ? "WAV" : exportFormat.toUpperCase()}`}
                </button>
              </div>
            )}
            {drumSources.entries.length > 0 && (
              <button
                type="button"
                onClick={handleDrumKitExport}
                disabled={extractingKit || packingDaw || exporting || zipping}
                title={
                  drumSources.isDrumSep
                    ? "Extrae golpes limpios de cada pieza DrumSep en WAV (-0.3 dBFS) + archivo .sfz"
                    : "Extrae one-shots de la pista drums en WAV (-0.3 dBFS) + archivo .sfz"
                }
                className="px-2.5 py-1.5 bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/35 disabled:opacity-50 text-amber-200 rounded-lg text-xs font-medium flex items-center gap-1.5 transition cursor-pointer"
              >
                {extractingKit ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Activity className="w-3.5 h-3.5" />}
                {extractingKit ? (producerProgress || "Extrayendo...") : "Drum Kit"}
              </button>
            )}
            {stems.length > 0 && (
              <button
                type="button"
                onClick={handleDawPackExport}
                disabled={packingDaw || extractingKit || exporting || zipping}
                title="Exporta todos los stems en WAV alineados desde 0:00 (BPM + tonalidad), bajo mono <120 Hz, .mid y .srt"
                className="px-2.5 py-1.5 bg-fuchsia-500/15 hover:bg-fuchsia-500/25 border border-fuchsia-400/35 disabled:opacity-50 text-fuchsia-200 rounded-lg text-xs font-medium flex items-center gap-1.5 transition cursor-pointer"
              >
                {packingDaw ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Archive className="w-3.5 h-3.5" />}
                {packingDaw ? (producerProgress || "Empaquetando...") : "Pack DAW"}
              </button>
            )}
          </div>
        )}
      </div>

      {kitToast && (
        <div className="rounded-xl border border-emerald-400/35 bg-emerald-500/10 px-3.5 py-2 text-xs text-emerald-200">
          {kitToast}
        </div>
      )}

      {job.status === "completed" && stems.length > 0 && (
        <div className="glass-card rounded-xl px-4 py-3 grid grid-cols-1 md:grid-cols-12 gap-4 items-center">
          <div className="md:col-span-5 space-y-1">
            <div className="flex items-center justify-between text-xs">
              <span className="text-zinc-300 font-medium">Tono en vivo (Pitch)</span>
              <span className="font-mono text-violet-300 font-semibold">
                {liveSemitones > 0 ? `+${liveSemitones}` : liveSemitones} st
                {newKey ? ` (${newKey})` : ""}
              </span>
            </div>
            <input
              type="range"
              min={-12}
              max={12}
              step={1}
              value={liveSemitones}
              onChange={(e) => setLiveSemitones(Number(e.target.value))}
              className="w-full auralis-slider"
            />
          </div>

          <div className="md:col-span-5 space-y-1">
            <div className="flex items-center justify-between text-xs">
              <span className="text-zinc-300 font-medium">Velocidad en vivo (Tempo)</span>
              <span className="font-mono text-cyan-300 font-semibold">
                {Math.round(liveTempo * 100)}% ({liveTempo.toFixed(2)}x)
              </span>
            </div>
            <input
              type="range"
              min={0.75}
              max={1.25}
              step={0.05}
              value={liveTempo}
              onChange={(e) => setLiveTempo(Number(e.target.value))}
              className="w-full auralis-slider"
            />
          </div>

          <div className="md:col-span-2 flex items-center justify-end gap-1.5 whitespace-nowrap">
            <button
              type="button"
              onClick={() => setEqOpen((v) => !v)}
              className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-medium flex items-center gap-1.5 cursor-pointer transition ${
                eqOpen
                  ? "border-violet-400/50 bg-violet-500/20 text-violet-100"
                  : "border-white/10 bg-black/40 hover:bg-white/[0.08] text-zinc-300 hover:text-white"
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  eqEnabled && eqPreset !== "flat"
                    ? "bg-emerald-400 shadow-[0_0_6px_#34d399]"
                    : "bg-zinc-600"
                }`}
              />
              EQ
            </button>
            <button
              type="button"
              onClick={() => { setLiveSemitones(0); setLiveTempo(1.0) }}
              disabled={liveSemitones === 0 && Math.abs(liveTempo - 1.0) < 0.001}
              title="Restablecer"
              className="px-2.5 py-1.5 rounded-lg border border-white/10 bg-black/40 hover:bg-white/[0.08] disabled:opacity-35 text-[11px] text-zinc-300 hover:text-white flex items-center gap-1 cursor-pointer transition"
            >
              <RotateCcw className="w-3 h-3" /> Reset
            </button>
          </div>

          {eqOpen && (
            <EqCurveEditor
              gains={eqGains}
              enabled={eqEnabled}
              preset={eqPreset}
              onToggleEnabled={() => setEqEnabled((v) => !v)}
              onSelectPreset={applyEqPreset}
              onChangeBand={updateEqBand}
            />
          )}

{liveSemitones !== 0 && (
            <div className="md:col-span-12 rounded-lg border border-violet-400/25 bg-violet-500/10 px-3 py-2 text-[11px] text-violet-200 flex flex-wrap items-center justify-between gap-2">
              <span>
                <strong>
                  {pitchEngineStatus === "wasm"
                    ? "Signalsmith Stretch WASM activo"
                    : pitchEngineStatus === "loading"
                      ? "Cargando motor Signalsmith WASM..."
                      : pitchEngineStatus === "fallback"
                        ? "Modo respaldo (Tone.PitchShift)"
                        : "Cambio de tono listo (dale Play para activar WASM)"}{" "}
                  ({liveSemitones > 0 ? `+${liveSemitones}` : liveSemitones} st{newKey ? ` · ${newKey}` : ""}):
                </strong>{" "}
                voces con preservación de formantes; batería, piezas DrumSep y click_track se mantienen en su afinación original con compensación de latencia. Para cambios extremos (≥5 st), también puedes renderizar con Rubber Band en el servidor.
              </span>
            </div>
          )}
        </div>
      )}


      {job.status === "completed" && vocalRange && (
        <div className="bg-amber-500/10 border border-amber-500/25 rounded-xl p-3 text-xs text-amber-200">
          <strong>Tesitura detectada ({vocalRange.min_note} – {vocalRange.max_note}):</strong> {vocalRange.suggestion}
        </div>
      )}

      {job.status === "completed" && analysis && (
        <div className="glass-card rounded-xl p-3.5 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="flex items-center gap-1.5 font-medium text-zinc-200">
              <Activity className="w-3.5 h-3.5 text-emerald-400" /> Asistente de Mezcla
            </span>
            <div className="flex items-center gap-2 font-mono text-[11px]">
              {analysis.lufs !== undefined && analysis.lufs !== null && (
                <span className="px-2 py-0.5 rounded bg-black/50 text-cyan-300 border border-white/10">{analysis.lufs} LUFS</span>
              )}
              {analysis.true_peak !== undefined && analysis.true_peak !== null && (
                <span className="px-2 py-0.5 rounded bg-black/50 text-amber-300 border border-white/10">{analysis.true_peak} dBTP</span>
              )}
            </div>
          </div>
          {analysis.warnings && analysis.warnings.length > 0 && (
            <ul className="text-[11px] text-zinc-400 space-y-1 list-disc list-inside">
              {analysis.warnings.map((w, idx) => <li key={idx}>{w}</li>)}
            </ul>
          )}
        </div>
      )}

      {job.status === "completed" && lyrics.length > 0 && (
        <div className="glass-card rounded-xl p-3.5 space-y-2">
          <div className="flex items-center gap-1.5 text-xs font-medium text-cyan-300">
            <AlignLeft className="w-3.5 h-3.5" /> Letra Sincronizada (clic para saltar)
          </div>
          <div className="max-h-36 overflow-y-auto space-y-1 pr-1">
            {lyrics.map((line, idx) => {
              const active = currentTime >= line.start && currentTime <= line.end
              return (
                <button
                  key={`${line.start}-${idx}`}
                  onClick={() => seekAll(line.start)}
                  className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs transition cursor-pointer flex items-baseline gap-2 ${
                    active ? "bg-violet-500/25 text-white font-semibold" : "text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-200"
                  }`}
                >
                  <span className="font-mono text-[10px] text-zinc-500 shrink-0">{formatTime(line.start)}</span>
                  <span>{line.text}</span>
                </button>
              )
            })}
          </div>
        </div>
      )}

      {job.status === "completed" && chords.length > 0 && (
        <div className="glass-card rounded-xl p-3 space-y-2">
          <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-300">
            <Guitar className="w-3.5 h-3.5 text-violet-400" /> Progresión de Acordes
          </div>
          <div className="flex gap-1.5 overflow-x-auto pb-1">
            {chords.map((c, idx) => {
              const nextTime = chords[idx + 1]?.time ?? Infinity
              const isCurrent = currentTime >= c.time && currentTime < nextTime
              return (
                <button
                  key={`${c.time}-${idx}`}
                  onClick={() => seekAll(c.time)}
                  className={`px-2.5 py-1 rounded-lg border text-xs font-mono shrink-0 cursor-pointer transition ${
                    isCurrent ? "border-violet-400 bg-violet-500/25 text-white" : "border-white/10 bg-black/40 text-zinc-400 hover:text-white"
                  }`}
                >
                  <span className="font-semibold">{c.chord}</span>
                  <span className="text-[10px] text-zinc-500 ml-1">{formatTime(c.time)}</span>
                </button>
              )
            })}
          </div>
        </div>
      )}

      {(job.status === "queued" || job.status === "processing") && (
        <div className="flex items-center gap-3 text-xs text-violet-200 bg-violet-500/10 p-4 rounded-xl border border-violet-400/25">
          <Loader2 className="w-4 h-4 animate-spin text-violet-300 shrink-0" />
          Procesando audio en GPU T4 de Modal... esta consola se actualizará automáticamente al terminar.
        </div>
      )}

      {job.status === "failed" && (
        <p className="text-xs text-red-300 bg-red-950/40 p-4 rounded-xl border border-red-500/30">
          Error en el procesamiento: {job.error_message || "Error desconocido"}
        </p>
      )}

      {job.status === "completed" && stems.length > 0 && (
        <div className="space-y-4">
          {hasVocalGuide && (
            <div className="flex flex-wrap items-center justify-between gap-2 bg-violet-500/10 border border-violet-400/25 p-3 rounded-xl">
              <div className="flex items-center gap-2 text-xs text-violet-200">
                <Mic className="w-4 h-4 text-violet-300" />
                <span>Modo Karaoke Inteligente</span>
              </div>
              <div className="flex items-center gap-1.5 text-xs">
                <button onClick={() => applyVocalGuide(0)} className="px-2.5 py-1 rounded-lg bg-black/50 hover:bg-black/70 text-zinc-200 cursor-pointer">Karaoke 0%</button>
                <button onClick={() => applyVocalGuide(0.15)} className="px-2.5 py-1 rounded-lg bg-violet-600 hover:bg-violet-500 text-white font-medium cursor-pointer">Guía Vocal 15%</button>
                <button onClick={() => applyVocalGuide(1)} className="px-2.5 py-1 rounded-lg bg-black/50 hover:bg-black/70 text-zinc-200 cursor-pointer">Original 100%</button>
              </div>
            </div>
          )}

          {hasDryWet && (
            <div className="glass-card p-3.5 rounded-xl space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-1.5 text-zinc-300 font-medium">
                  <SlidersHorizontal className="w-3.5 h-3.5 text-violet-400" />
                  Mezcla Dry / Wet
                </span>
                <span className="font-mono text-violet-300">Dry {100 - dryWet}% / Wet {dryWet}%</span>
              </div>
              <input type="range" min={0} max={100} step={5} value={dryWet} onChange={(e) => handleDryWetChange(Number(e.target.value))} className="w-full auralis-slider" />
            </div>
          )}

          <div className="relative space-y-2.5">
            <div className="hidden md:flex items-end gap-3 px-3.5 pb-1 border-b border-white/[0.06]">
              <div className="w-[270px] shrink-0 text-[10px] font-mono uppercase tracking-wider text-zinc-500">
                Canales · Pan · dB · VU
              </div>
              <div className="relative flex-1 h-5 flex items-end justify-between text-[10px] font-mono text-zinc-500 select-none">
                {[0, 0.2, 0.4, 0.6, 0.8, 1].map((frac) => (
                  <div key={frac} className="flex flex-col items-center">
                    <span>{formatTime(duration * frac)}</span>
                    <span className="w-px h-1.5 bg-white/15 mt-0.5" />
                  </div>
                ))}
                <div
                  className="absolute -top-0.5 -translate-x-1/2 px-1.5 py-0.5 rounded bg-violet-600 text-[9px] font-mono font-semibold text-white shadow-[0_0_12px_rgba(139,92,246,0.9)] pointer-events-none z-20"
                  style={{ left: `${progressPct}%` }}
                >
                  {formatTimePrecise(currentTime)}
                </div>
                <input
                  type="range"
                  min={0}
                  max={duration || 100}
                  step={0.1}
                  value={currentTime}
                  onChange={(e) => seekAll(Number(e.target.value))}
                  className="absolute inset-0 w-full h-full opacity-0 cursor-pointer z-30"
                />
              </div>
            </div>

            <div className="relative space-y-2">
              <div className="hidden md:flex pointer-events-none absolute inset-y-0 left-0 right-0 px-3.5 gap-3 z-10">
                <div className="w-[270px] shrink-0" />
                <div className="relative flex-1">
                  <div
                    className="absolute top-0 bottom-0 w-[1.5px] bg-violet-400 shadow-[0_0_10px_rgba(167,139,250,0.95)]"
                    style={{ left: `${progressPct}%` }}
                  />
                </div>
              </div>

              {stems.map(([stem, url], index) => {
                const isMuted = Boolean(muted[stem])
                const isSolo = Boolean(soloed[stem])
                const silenced = isMuted || (anySolo && !isSolo)
                const vol = volumes[stem] ?? 1
                const pan = pans[stem] ?? 0
                const theme = stemTheme(stem)
                const trackNum = String(index + 1).padStart(2, "0")
                const panLabel = Math.abs(pan) < 0.05 ? "L <> R" : pan < 0 ? `L ${Math.round(-pan * 100)}` : `R ${Math.round(pan * 100)}`

                return (
                  <div
                    key={stem}
                    className={`relative rounded-xl border ${theme.border} bg-gradient-to-r ${theme.tint} px-3.5 py-2.5 transition overflow-hidden ${
                      silenced ? "opacity-45" : "opacity-100"
                    }`}
                  >
                    <audio
                      ref={(el) => { if (el) audioRefs.current[stem] = el }}
                      src={localStemUrls[stem] || undefined}
                      crossOrigin="anonymous"
                      preload="auto"
                      onLoadedMetadata={(e) => {
                        const d = e.currentTarget.duration
                        if (d && Number.isFinite(d) && d > duration) setDuration(d)
                      }}
                    />

                    <div className="flex flex-col md:flex-row md:items-center gap-3">
                      <div className="flex items-center justify-between md:justify-start gap-3 md:w-[270px] shrink-0">
                        <div className="flex items-center gap-2.5 min-w-[126px]">
                          <span className={`w-1 h-12 rounded-full shrink-0 ${theme.bar}`} />
                          <div className="space-y-1.5 min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="text-[10px] font-mono text-zinc-500">{trackNum} |</span>
                              <span className={`text-[11px] font-semibold uppercase tracking-wide truncate ${theme.label}`}>
                                {stem.replace(/_/g, " ")}
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <button
                                onClick={() => setSoloed((p) => ({ ...p, [stem]: !p[stem] }))}
                                title="Solo"
                                className={`w-6 h-6 rounded-md text-[10px] font-bold flex items-center justify-center border cursor-pointer transition ${
                                  isSolo
                                    ? "border-violet-400 bg-violet-500/35 text-white shadow-[0_0_10px_rgba(139,92,246,0.7)]"
                                    : "border-white/12 bg-black/45 text-zinc-400 hover:text-white"
                                }`}
                              >
                                S
                              </button>
                              <button
                                onClick={() => setMuted((p) => ({ ...p, [stem]: !p[stem] }))}
                                title="Mutear"
                                className={`w-6 h-6 rounded-md text-[10px] font-bold flex items-center justify-center border cursor-pointer transition ${
                                  isMuted
                                    ? "border-red-500/70 bg-red-500/25 text-red-300"
                                    : "border-white/12 bg-black/45 text-zinc-400 hover:text-white"
                                }`}
                              >
                                M
                              </button>
                              <button
                                type="button"
                                onClick={() => handleStemExport(stem, url)}
                                disabled={downloadingStem !== null}
                                title={`Descargar solo ${stem}.${exportFormat === "flac" && (Math.abs(liveSemitones) > 1e-4 || Math.abs(liveTempo - 1.0) > 1e-4) ? "wav" : exportFormat}`}
                                className="w-6 h-6 rounded-md border border-white/12 bg-black/45 hover:border-violet-400/60 hover:bg-violet-500/20 disabled:opacity-50 text-zinc-300 hover:text-white flex items-center justify-center transition cursor-pointer"
                              >
                                {downloadingStem === stem ? (
                                  <Loader2 className="w-3 h-3 animate-spin text-violet-300" />
                                ) : (
                                  <Download className="w-3 h-3" />
                                )}
                              </button>
                            </div>
                          </div>
                        </div>

                        <RotaryKnob
                          value={pan}
                          min={-1}
                          max={1}
                          defaultValue={0}
                          accentHex={theme.hex}
                          label={panLabel}
                          size={34}
                          onChange={(val) => setPans((p) => ({ ...p, [stem]: val }))}
                        />

                        <VerticalFader
                          value={vol}
                          accentHex={theme.hex}
                          onChange={(val) => setVolumes((p) => ({ ...p, [stem]: val }))}
                        />

                        <VerticalVuMeter
                          level={silenced ? 0 : levels[stem] || 0}
                          accentHex={theme.hex}
                        />
                      </div>

                      <StemWaveform
                        url={url}
                        hex={theme.hex}
                        progress={progressRatio}
                        duration={duration}
                        silenced={silenced}
                        onSeek={seekAll}
                      />
                    </div>
                  </div>
                )
              })}
            </div>
          </div>

          <div className="glass-card rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-4">
            <div className="min-w-[140px]">
              <div className="flex items-center gap-2 font-mono text-xs text-white">
                <span>{formatTime(currentTime)}</span>
                <span className="text-zinc-500">/ {formatTime(duration)}</span>
              </div>
              <div className="text-[11px] text-zinc-400 truncate max-w-[180px] mt-0.5">
                {job.title}
              </div>
            </div>

            <div className="flex items-center gap-2 flex-wrap justify-center">
              <button onClick={() => seekAll(currentTime - 5)} title="-5s" className="p-2 text-zinc-400 hover:text-white rounded-lg hover:bg-white/[0.06] cursor-pointer transition">
                <SkipBack className="w-4 h-4" />
              </button>
              <button
                onClick={togglePlayAll}
                className="w-10 h-10 rounded-full bg-gradient-to-r from-violet-600 to-indigo-600 hover:from-violet-500 hover:to-indigo-500 text-white flex items-center justify-center cursor-pointer transition glow-violet"
              >
                {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
              </button>
              <button onClick={stopAll} title="Detener y volver al inicio" className="p-2 text-zinc-400 hover:text-white rounded-lg hover:bg-white/[0.06] cursor-pointer transition">
                <Square className="w-3.5 h-3.5 fill-current" />
              </button>
              <button
                onClick={() => {
                  if (loopA === null) { setLoopA(currentTime); return }
                  if (loopB === null) { setLoopB(currentTime); setLoopActive(true); return }
                  setLoopActive(!loopActive)
                }}
                onDoubleClick={() => { setLoopA(null); setLoopB(null); setLoopActive(false) }}
                title="Loop A-B (1er clic marca A, 2do marca B, doble clic limpia)"
                className={`p-2 rounded-lg cursor-pointer transition ${
                  loopActive ? "text-emerald-300 bg-emerald-500/15" : loopA !== null ? "text-violet-300 bg-violet-500/15" : "text-zinc-400 hover:text-white hover:bg-white/[0.06]"
                }`}
              >
                <Repeat className="w-4 h-4" />
              </button>
              <button onClick={() => seekAll(currentTime + 5)} title="+5s" className="p-2 text-zinc-400 hover:text-white rounded-lg hover:bg-white/[0.06] cursor-pointer transition">
                <SkipForward className="w-4 h-4" />
              </button>
              {job.detected_bpm && (
                <button
                  onClick={() => setMetronomeOn(!metronomeOn)}
                  title="Metrónomo / Click"
                  className={`px-2 py-1 rounded-lg border text-[11px] flex items-center gap-1 cursor-pointer transition ${
                    metronomeOn ? "border-amber-400/60 bg-amber-500/20 text-amber-200" : "border-white/10 bg-black/40 text-zinc-400 hover:text-white"
                  }`}
                >
                  <Bell className="w-3 h-3" /> Click
                </button>
              )}
            </div>

            <div className="flex items-center gap-3">
              <MasterVuMeter level={masterLevel} />
              <div className="flex items-center gap-1.5">
                <Volume2 className="w-3.5 h-3.5 text-zinc-400" />
                <RotaryKnob
                  value={masterVol}
                  min={0}
                  max={1.25}
                  defaultValue={1}
                  accentHex="#A78BFA"
                  size={30}
                  onChange={setMasterVol}
                />
              </div>
              {stems.length > 1 && (
                <button
                  onClick={handleZipDownload}
                  disabled={zipping}
                  className="px-4 py-2 bg-gradient-to-r from-violet-600 to-indigo-600 hover:from-violet-500 hover:to-indigo-500 disabled:opacity-50 text-white rounded-xl text-xs font-semibold flex items-center gap-2 cursor-pointer transition glow-violet"
                >
                  {zipping ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Archive className="w-3.5 h-3.5" />}
                  {zipping ? "Comprimiendo..." : "Exportar Stems (ZIP)"}
                </button>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-zinc-500 px-1">
            <span className="flex items-center gap-1.5">
              <Keyboard className="w-3 h-3" />
              Espacio: Play/Pausa · ← / →: ±5s · Tono y velocidad independientes en tiempo real
            </span>
            <span>Clic en cualquier onda para saltar · ↓ descarga pista individual</span>
          </div>
        </div>
      )}
    </section>
  )
}
