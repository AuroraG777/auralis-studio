import { useEffect, useRef, useState } from "react"
import JSZip from "jszip"
import {
  Play, Pause, Square, Download, Loader2, Volume2,
  Repeat, SkipBack, SkipForward, Music,
  Disc3, Bell, Keyboard, Archive, Mic, SlidersHorizontal,
  Activity, Guitar, FileAudio, Subtitles, AlignLeft, RotateCcw,
} from "lucide-react"
import type { AudioJob } from "../types/audio"
import { exportCustomMixWav } from "../utils/audioExport"

const peaksCache = new Map<string, number[]>()
const bufferCache = new Map<string, AudioBuffer>()
let sharedDecodeCtx: AudioContext | null = null

function getDecodeAudioContext(): AudioContext {
  if (!sharedDecodeCtx) {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    sharedDecodeCtx = new AudioCtx()
  }
  if (sharedDecodeCtx.state === "suspended") {
    sharedDecodeCtx.resume().catch(() => {})
  }
  return sharedDecodeCtx
}

async function decodeStemBuffer(url: string): Promise<AudioBuffer> {
  const cached = bufferCache.get(url)
  if (cached) return cached
  const res = await fetch(url)
  const buf = await res.arrayBuffer()
  const ctx = getDecodeAudioContext()
  const audioBuffer = await ctx.decodeAudioData(buf.slice(0))
  bufferCache.set(url, audioBuffer)
  return audioBuffer
}

async function extractPeaks(url: string, samples = 240): Promise<number[]> {
  const cached = peaksCache.get(url)
  if (cached) return cached

  const audioBuffer = await decodeStemBuffer(url)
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
  if (s.includes("drum") || s.includes("kick") || s.includes("snare") || s.includes("hihat") || s.includes("cymbal") || s.includes("tom")) {
    return { hex: "#22D3EE", bar: "bg-cyan-400", tint: "from-cyan-500/12 via-cyan-500/[0.03] to-transparent", border: "border-cyan-400/25", label: "text-cyan-300" }
  }
  if (s.includes("bass")) {
    return { hex: "#38BDF8", bar: "bg-sky-400", tint: "from-sky-500/12 via-sky-500/[0.03] to-transparent", border: "border-sky-400/25", label: "text-sky-300" }
  }
  if (s.includes("guitar")) {
    return { hex: "#E879F9", bar: "bg-fuchsia-400", tint: "from-fuchsia-500/12 via-fuchsia-500/[0.03] to-transparent", border: "border-fuchsia-400/25", label: "text-fuchsia-300" }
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

interface GranularTrackEngine {
  buffer: AudioBuffer
  playhead: number // posicion en segundos dentro del AudioBuffer original
  grainPhase: number
  grainPhase2: number
  gain: GainNode
  panner: StereoPannerNode
  analyser: AnalyserNode
  processor: ScriptProcessorNode
}

export function Mixer({ job }: { job: AudioJob }) {
  const [isPlaying, setIsPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(job.duration_seconds || 0)

  const [liveSemitones, setLiveSemitones] = useState<number>(Number(job.parameters?.semitones || 0))
  const [liveTempo, setLiveTempo] = useState<number>(Number(job.parameters?.tempo_rate || 1.0))
  const [preparingAudio, setPreparingAudio] = useState(false)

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

  const buffersRef = useRef<Record<string, AudioBuffer>>({})
  const enginesRef = useRef<Record<string, GranularTrackEngine>>({})
  const playCtxRef = useRef<AudioContext | null>(null)
  const masterGainRef = useRef<GainNode | null>(null)
  const masterAnalyserRef = useRef<AnalyserNode | null>(null)
  const metroCtxRef = useRef<AudioContext | null>(null)

  const isPlayingRef = useRef<boolean>(false)
  const liveTempoRef = useRef<number>(liveTempo)
  const liveSemitonesRef = useRef<number>(liveSemitones)
  const volumesRef = useRef<Record<string, number>>(volumes)
  const pansRef = useRef<Record<string, number>>(pans)
  const mutedRef = useRef<Record<string, boolean>>(muted)
  const soloedRef = useRef<Record<string, boolean>>(soloed)
  const loopActiveRef = useRef<boolean>(loopActive)
  const loopARef = useRef<number | null>(loopA)
  const loopBRef = useRef<number | null>(loopB)
  const durationRef = useRef<number>(duration)

  useEffect(() => { liveTempoRef.current = liveTempo }, [liveTempo])
  useEffect(() => { liveSemitonesRef.current = liveSemitones }, [liveSemitones])
  useEffect(() => { volumesRef.current = volumes }, [volumes])
  useEffect(() => { pansRef.current = pans }, [pans])
  useEffect(() => { mutedRef.current = muted }, [muted])
  useEffect(() => { soloedRef.current = soloed }, [soloed])
  useEffect(() => { loopActiveRef.current = loopActive }, [loopActive])
  useEffect(() => { loopARef.current = loopA }, [loopA])
  useEffect(() => { loopBRef.current = loopB }, [loopB])
  useEffect(() => { durationRef.current = duration }, [duration])

  const allEntries = job.signed_urls ? Object.entries(job.signed_urls) : []
  const stems = allEntries.filter(([name]) => !name.includes("midi") && !name.includes("srt"))
  const midiUrl = job.signed_urls?.archivo_midi
  const srtUrl = job.signed_urls?.subtitulos_srt

  const hasDryWet = Boolean(job.signed_urls?.original_dry && (job.signed_urls?.clean_wet || job.signed_urls?.demo_vocal_pro))
  const wetKey = job.signed_urls?.clean_wet ? "clean_wet" : "demo_vocal_pro"
  const hasVocalGuide = Boolean(job.signed_urls?.vocals && job.signed_urls?.no_vocals)

  const analysis = job.parameters?.analysis as { lufs?: number; true_peak?: number; warnings?: string[] } | undefined
  const chords = (job.parameters?.chords as { time: number; chord: string }[] | undefined) || []
  const lyrics = (job.parameters?.lyrics as { start: number; end: number; text: string }[] | undefined) || []
  const vocalRange = job.parameters?.vocal_range as { min_note: string; max_note: string; suggestion: string } | undefined

  const stopActiveEngines = () => {
    Object.values(enginesRef.current).forEach((eng) => {
      try { eng.processor.disconnect() } catch { /* ignore */ }
      try { eng.gain.disconnect() } catch { /* ignore */ }
      try { eng.panner.disconnect() } catch { /* ignore */ }
      try { eng.analyser.disconnect() } catch { /* ignore */ }
    })
    enginesRef.current = {}
  }

  const ensurePlayContext = (): AudioContext => {
    if (!playCtxRef.current) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
      const ctx = new AudioCtx()
      const mGain = ctx.createGain()
      const mAnalyser = ctx.createAnalyser()
      mAnalyser.fftSize = 256
      mGain.connect(mAnalyser)
      mAnalyser.connect(ctx.destination)
      playCtxRef.current = ctx
      masterGainRef.current = mGain
      masterAnalyserRef.current = mAnalyser
    }
    if (playCtxRef.current.state === "suspended") {
      playCtxRef.current.resume().catch(() => {})
    }
    return playCtxRef.current
  }

  const createTrackEngine = (ctx: AudioContext, mGain: GainNode, stem: string, buf: AudioBuffer, startSec: number): GranularTrackEngine => {
    const bufferSize = 2048
    const processor = ctx.createScriptProcessor(bufferSize, 0, 2)
    const gain = ctx.createGain()
    const panner = ctx.createStereoPanner()
    const analyser = ctx.createAnalyser()
    analyser.fftSize = 256

    const numCh = buf.numberOfChannels
    const ch0 = buf.getChannelData(0)
    const ch1 = numCh > 1 ? buf.getChannelData(1) : ch0
    const sr = buf.sampleRate
    const totalSamples = buf.length

    const grainLenSamples = Math.max(256, Math.floor(sr * 0.045)) // 45ms ventana granular

    const engine: GranularTrackEngine = {
      buffer: buf,
      playhead: Math.max(0, Math.min(startSec, buf.duration)),
      grainPhase: 0,
      grainPhase2: grainLenSamples * 0.5,
      gain,
      panner,
      analyser,
      processor,
    }

    processor.onaudioprocess = (e) => {
      const outL = e.outputBuffer.getChannelData(0)
      const outR = e.outputBuffer.getChannelData(1)

      if (!isPlayingRef.current) {
        outL.fill(0)
        outR.fill(0)
        return
      }

      const anySolo = Object.values(soloedRef.current).some(Boolean)
      const silenced = Boolean(mutedRef.current[stem] || (anySolo && !soloedRef.current[stem]))
      const trackVol = volumesRef.current[stem] ?? 1
      gain.gain.value = silenced ? 0 : trackVol
      panner.pan.value = pansRef.current[stem] ?? 0

      // Separamos tono (pitchFactor) y velocidad (tempoRatio) de forma independiente
      const tempoRatio = Math.max(0.5, Math.min(2.0, liveTempoRef.current || 1.0))
      const pitchFactor = Math.pow(2, (liveSemitonesRef.current || 0) / 12)

      const lA = loopARef.current
      const lB = loopBRef.current
      const looping = loopActiveRef.current && lA !== null && lB !== null && lB > lA

      let cursorSample = engine.playhead * sr
      let g1 = engine.grainPhase
      let g2 = engine.grainPhase2

      for (let i = 0; i < bufferSize; i++) {
        // Avance real del tiempo de la cancion controlado SOLO por tempoRatio
        cursorSample += tempoRatio
        let curSec = cursorSample / sr

        if (looping && curSec >= lB!) {
          cursorSample = lA! * sr
          curSec = lA!
        } else if (cursorSample >= totalSamples) {
          outL.fill(0, i)
          outR.fill(0, i)
          cursorSample = totalSamples
          break
        }

        if (silenced) {
          outL[i] = 0
          outR[i] = 0
          g1 += pitchFactor
          g2 += pitchFactor
          continue
        }

        // Dos granos solapados con ventana Hann para cambiar tono sin alterar tempo
        const w1 = 0.5 * (1 - Math.cos((2 * Math.PI * (g1 % grainLenSamples)) / grainLenSamples))
        const w2 = 0.5 * (1 - Math.cos((2 * Math.PI * ((g1 + grainLenSamples * 0.5) % grainLenSamples)) / grainLenSamples))

        const idx1 = Math.min(totalSamples - 1, Math.max(0, Math.floor(cursorSample + (g1 % grainLenSamples) - grainLenSamples * 0.5)))
        const idx2 = Math.min(totalSamples - 1, Math.max(0, Math.floor(cursorSample + ((g1 + grainLenSamples * 0.5) % grainLenSamples) - grainLenSamples * 0.5)))

        const norm = (w1 + w2) > 0.001 ? 1 / (w1 + w2) : 1
        outL[i] = (ch0[idx1] * w1 + ch0[idx2] * w2) * norm * 0.75
        outR[i] = (ch1[idx1] * w1 + ch1[idx2] * w2) * norm * 0.75

        g1 += pitchFactor
        g2 += pitchFactor
      }

      engine.playhead = cursorSample / sr
      engine.grainPhase = g1
      engine.grainPhase2 = g2
    }

    processor.connect(gain)
    gain.connect(panner)
    panner.connect(analyser)
    analyser.connect(mGain)

    return engine
  }

  const startEnginesFrom = async (songOffsetSec: number, shouldSetPlaying: boolean) => {
    if (!stems.length) return
    const ctx = ensurePlayContext()
    const mGain = masterGainRef.current!
    stopActiveEngines()

    setPreparingAudio(true)
    const loaded: [string, AudioBuffer][] = []
    for (const [stem, url] of stems) {
      let buf = buffersRef.current[stem]
      if (!buf) {
        buf = await decodeStemBuffer(url)
        buffersRef.current[stem] = buf
      }
      loaded.push([stem, buf])
    }
    setPreparingAudio(false)

    const maxDur = Math.max(...loaded.map(([, b]) => b.duration), durationRef.current || 0)
    if (maxDur > 0) setDuration(maxDur)

    const safeOffset = Math.max(0, Math.min(songOffsetSec, Math.max(0, maxDur - 0.05)))
    if (masterGainRef.current) masterGainRef.current.gain.value = masterVol

    setCurrentTime(safeOffset)

    for (const [stem, buf] of loaded) {
      enginesRef.current[stem] = createTrackEngine(ctx, mGain, stem, buf, safeOffset)
    }

    if (shouldSetPlaying) {
      isPlayingRef.current = true
      setIsPlaying(true)
    }
  }

  useEffect(() => {
    stopActiveEngines()
    buffersRef.current = {}
    isPlayingRef.current = false
    setIsPlaying(false)
    setCurrentTime(0)
    setDuration(job.duration_seconds || 0)
    setLiveSemitones(Number(job.parameters?.semitones || 0))
    setLiveTempo(Number(job.parameters?.tempo_rate || 1.0))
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

    if (job.status === "completed" && stems.length > 0) {
      let cancelled = false
      Promise.all(
        stems.map(async ([stem, url]) => {
          const buf = await decodeStemBuffer(url)
          return [stem, buf] as const
        })
      )
        .then((pairs) => {
          if (cancelled) return
          let maxD = job.duration_seconds || 0
          for (const [stem, buf] of pairs) {
            buffersRef.current[stem] = buf
            if (buf.duration > maxD) maxD = buf.duration
          }
          if (maxD > 0) setDuration(maxD)
        })
        .catch(() => {})
      return () => { cancelled = true }
    }
  }, [job.id, job.status, hasDryWet, wetKey])

  useEffect(() => {
    if (masterGainRef.current) {
      masterGainRef.current.gain.value = masterVol
    }
  }, [masterVol])

  useEffect(() => {
    if (!isPlaying) return
    const timer = setInterval(() => {
      const engines = Object.values(enginesRef.current)
      if (!engines.length) return
      const pos = engines[0].playhead
      if (durationRef.current > 0 && pos >= durationRef.current) {
        stopActiveEngines()
        isPlayingRef.current = false
        setIsPlaying(false)
        setCurrentTime(0)
        return
      }
      setCurrentTime(pos)
    }, 50)

    return () => clearInterval(timer)
  }, [isPlaying])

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
      Object.entries(enginesRef.current).forEach(([stem, eng]) => {
        eng.analyser.getByteTimeDomainData(buf)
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
    setCurrentTime(clamped)
    const engines = Object.values(enginesRef.current)
    if (engines.length > 0) {
      engines.forEach((eng) => {
        eng.playhead = clamped
      })
    } else if (isPlayingRef.current) {
      startEnginesFrom(clamped, true)
    }
  }

  const togglePlayAll = () => {
    if (!stems.length) return
    if (isPlayingRef.current) {
      isPlayingRef.current = false
      setIsPlaying(false)
    } else if (Object.keys(enginesRef.current).length > 0) {
      ensurePlayContext()
      isPlayingRef.current = true
      setIsPlaying(true)
    } else {
      startEnginesFrom(currentTime, true)
    }
  }

  const stopAll = () => {
    isPlayingRef.current = false
    setIsPlaying(false)
    Object.values(enginesRef.current).forEach((eng) => {
      eng.playhead = 0
    })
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
      await exportCustomMixWav(stems, volumes, muted, soloed, job.title)
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : "No se pudo exportar la mezcla.")
    } finally {
      setExporting(false)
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
      for (const [name, url] of stems) {
        const res = await fetch(url)
        const blob = await res.blob()
        zip.file(`${prefix}_${name}.flac`, blob)
      }
      const content = await zip.generateAsync({ type: "blob" })
      const url = URL.createObjectURL(content)
      const a = document.createElement("a")
      a.href = url
      a.download = `${prefix}_Auralis_Stems.zip`
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
    } catch {
      alert("No se pudo generar el archivo ZIP.")
    } finally {
      setZipping(false)
    }
  }

    const newKey = transposeKey(job.detected_key, liveSemitones)
  const progressRatio = duration > 0 ? Math.min(1, currentTime / duration) : 0
  const progressPct = progressRatio * 100
  const dawPrefix = buildDawPrefix()
  const anySolo = Object.values(soloed).some(Boolean)

  return (
    <section className="glass-panel rounded-2xl p-5 space-y-4">
      {/* Cabecera del Proyecto */}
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
        </div>

        {job.status === "completed" && (
          <div className="flex items-center gap-2 flex-wrap">
            {midiUrl && (
              <a href={midiUrl} download={`${dawPrefix}.mid`} target="_blank" rel="noreferrer" className="px-2.5 py-1.5 bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/35 text-amber-200 rounded-lg text-xs font-medium flex items-center gap-1.5 transition">
                <FileAudio className="w-3.5 h-3.5" /> .MID
              </a>
            )}
            {srtUrl && (
              <a href={srtUrl} download={`${dawPrefix}.srt`} target="_blank" rel="noreferrer" className="px-2.5 py-1.5 bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-400/35 text-cyan-200 rounded-lg text-xs font-medium flex items-center gap-1.5 transition">
                <Subtitles className="w-3.5 h-3.5" /> .SRT
              </a>
            )}
            {stems.length > 0 && (
              <button onClick={handleBounceExport} disabled={exporting} className="px-3 py-1.5 bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 disabled:opacity-50 text-zinc-100 rounded-lg text-xs font-medium flex items-center gap-1.5 transition cursor-pointer">
                {exporting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Disc3 className="w-3.5 h-3.5 text-emerald-400" />}
                {exporting ? "Renderizando..." : "Mezcla WAV"}
              </button>
            )}
          </div>
        )}
      </div>

      {/* Barra de Tono y Velocidad en Tiempo Real */}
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

          <div className="md:col-span-2 flex justify-end">
            <button
              type="button"
              onClick={() => { setLiveSemitones(0); setLiveTempo(1.0) }}
              disabled={liveSemitones === 0 && Math.abs(liveTempo - 1.0) < 0.001}
              title="Restablecer tono (0 st) y velocidad (100%)"
              className="px-2.5 py-1.5 rounded-lg border border-white/10 bg-black/40 hover:bg-white/[0.08] disabled:opacity-35 text-[11px] text-zinc-300 hover:text-white flex items-center gap-1 cursor-pointer transition"
            >
              <RotateCcw className="w-3 h-3" /> Reset
            </button>
          </div>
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
                              <a
                                href={url}
                                download={`${dawPrefix}_${stem}.flac`}
                                target="_blank"
                                rel="noreferrer"
                                title={`Descargar solo ${stem}.flac`}
                                className="w-6 h-6 rounded-md border border-white/12 bg-black/45 hover:border-violet-400/60 hover:bg-violet-500/20 text-zinc-300 hover:text-white flex items-center justify-center transition"
                              >
                                <Download className="w-3 h-3" />
                              </a>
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

          {/* Dock Inferior */}
          <div className="glass-card rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-4">
            <div className="min-w-[140px]">
              <div className="flex items-center gap-2 font-mono text-xs text-white">
                <span>{formatTime(currentTime)}</span>
                <span className="text-zinc-500">/ {formatTime(duration)}</span>
              </div>
              <div className="text-[11px] text-zinc-400 truncate max-w-[180px] mt-0.5">
                {preparingAudio ? "Cargando stems..." : job.title}
              </div>
            </div>

            <div className="flex items-center gap-2 flex-wrap justify-center">
              <button onClick={() => seekAll(currentTime - 5)} title="-5s" className="p-2 text-zinc-400 hover:text-white rounded-lg hover:bg-white/[0.06] cursor-pointer transition">
                <SkipBack className="w-4 h-4" />
              </button>
              <button
                onClick={togglePlayAll}
                disabled={preparingAudio}
                className="w-10 h-10 rounded-full bg-gradient-to-r from-violet-600 to-indigo-600 hover:from-violet-500 hover:to-indigo-500 disabled:opacity-50 text-white flex items-center justify-center cursor-pointer transition glow-violet"
              >
                {preparingAudio ? <Loader2 className="w-4 h-4 animate-spin" /> : isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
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
              Espacio: Play/Pausa · ← / →: ±5s · Tono y Velocidad en tiempo real sin re-procesar
            </span>
            <span>Clic en cualquier onda para saltar · ↓ descarga pista individual</span>
          </div>
        </div>
      )}
    </section>
  )
}
