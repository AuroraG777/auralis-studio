import { useEffect, useRef, useState } from "react"
import JSZip from "jszip"
import {
  Play, Pause, Download, Loader2, Volume2, VolumeX,
  Repeat, RotateCcw, SkipBack, SkipForward, Music,
  Disc3, Bell, Keyboard, Archive, Mic, SlidersHorizontal,
  Activity, Guitar, FileAudio, Subtitles, AlignLeft,
} from "lucide-react"
import type { AudioJob } from "../types/audio"
import { exportCustomMixWav } from "../utils/audioExport"

const peaksCache = new Map<string, number[]>()
let sharedAudioCtx: AudioContext | null = null

function getDecodeAudioContext(): AudioContext {
  if (!sharedAudioCtx) {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    sharedAudioCtx = new AudioCtx()
  }
  return sharedAudioCtx
}

async function extractPeaks(url: string, samples = 220): Promise<number[]> {
  const cached = peaksCache.get(url)
  if (cached) return cached

  const res = await fetch(url)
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
  const [width, setWidth] = useState(400)

  useEffect(() => {
    let cancelled = false
    if (peaksCache.has(url)) {
      setPeaks(peaksCache.get(url) || null)
      return
    }
    extractPeaks(url, 220)
      .then((data) => {
        if (!cancelled) setPeaks(data)
      })
      .catch(() => {
        if (!cancelled) {
          // Fallback fino si el navegador no logra decodificar
          const fallback = Array.from({ length: 180 }, (_, i) =>
            0.12 + 0.55 * Math.abs(Math.sin(i * 0.27) * Math.cos(i * 0.11))
          )
          setPeaks(fallback)
        }
      })
    return () => { cancelled = true }
  }, [url])

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const update = () => setWidth(Math.max(120, Math.floor(el.clientWidth)))
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const height = 44
    const dpr = window.devicePixelRatio || 1
    canvas.width = width * dpr
    canvas.height = height * dpr
    const ctx = canvas.getContext("2d")
    if (!ctx) return

    ctx.scale(dpr, dpr)
    ctx.clearRect(0, 0, width, height)

    const midY = height / 2
    // Linea central sutil
    ctx.strokeStyle = "rgba(255,255,255,0.08)"
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.moveTo(0, midY)
    ctx.lineTo(width, midY)
    ctx.stroke()

    const data = peaks || Array.from({ length: 160 }, (_, i) => 0.08 + 0.12 * Math.abs(Math.sin(i * 0.25)))
    const count = data.length
    const step = width / count
    const barW = Math.max(1, step - 1)
    const playX = Math.max(0, Math.min(width, progress * width))

    for (let i = 0; i < count; i++) {
      const amp = Math.max(0.04, data[i])
      const barH = amp * (height - 6)
      const x = i * step
      const y = midY - barH / 2
      const isPlayed = x <= playX

      ctx.fillStyle = hex
      ctx.globalAlpha = silenced ? 0.2 : !peaks ? 0.25 : isPlayed ? 0.95 : 0.42
      ctx.fillRect(x, y, barW, barH)
    }

    // Playhead vertical fino
    if (progress > 0 && progress < 1) {
      ctx.globalAlpha = 0.95
      ctx.fillStyle = "#EDE9FE"
      ctx.fillRect(playX - 0.75, 0, 1.5, height)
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
      title="Clic para saltar a este punto"
      className="flex-1 min-w-0 h-11 cursor-pointer flex items-center"
    >
      <canvas ref={canvasRef} className="w-full h-11 block" />
    </div>
  )
}

function transposeKey(key: string | undefined, semitones: number): string | null {
  if (!key || !semitones) return null
  const [root, mode] = key.split(" ")
  const cleanNotes = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
  const idx = cleanNotes.indexOf(root)
  if (idx === -1) return null
  return `${cleanNotes[(idx + semitones + 12) % 12]}${mode ? ` ${mode}` : ""}`
}

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00"
  const m = Math.floor(sec / 60)
  const s = Math.floor(sec % 60)
  return `${m}:${s.toString().padStart(2, "0")}`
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

export function Mixer({ job }: { job: AudioJob }) {
  const [isPlaying, setIsPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(job.duration_seconds || 0)

  const [volumes, setVolumes] = useState<Record<string, number>>({})
  const [muted, setMuted] = useState<Record<string, boolean>>({})
  const [soloed, setSoloed] = useState<Record<string, boolean>>({})
  const [dryWet, setDryWet] = useState(100)

  const [loopA, setLoopA] = useState<number | null>(null)
  const [loopB, setLoopB] = useState<number | null>(null)
  const [loopActive, setLoopActive] = useState(false)

  const [metronomeOn, setMetronomeOn] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [zipping, setZipping] = useState(false)

  const audioRefs = useRef<Record<string, HTMLAudioElement>>({})
  const metroCtxRef = useRef<AudioContext | null>(null)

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

  useEffect(() => {
    Object.values(audioRefs.current).forEach((a) => a.pause())
    audioRefs.current = {}
    setIsPlaying(false)
    setCurrentTime(0)
    setDuration(job.duration_seconds || 0)
    setMuted({})
    setSoloed({})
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
    Object.entries(audioRefs.current).forEach(([stem, audio]) => {
      const isMutedBySolo = anySolo && !soloed[stem]
      audio.muted = Boolean(muted[stem] || isMutedBySolo)
      audio.volume = volumes[stem] ?? 1
    })
  }, [muted, soloed, volumes])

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
    if (!isPlaying || !metronomeOn || !job.detected_bpm) return

    const tempoRate = Number(job.parameters?.tempo_rate || 1.0)
    const effectiveBpm = job.detected_bpm * tempoRate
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
  }, [isPlaying, metronomeOn, job.detected_bpm, job.parameters?.tempo_rate])

  const seekAll = (time: number) => {
    const clamped = Math.max(0, Math.min(time, duration || 0))
    Object.values(audioRefs.current).forEach((a) => { a.currentTime = clamped })
    setCurrentTime(clamped)
  }

  const togglePlayAll = () => {
    const audios = Object.values(audioRefs.current)
    if (!audios.length) return

    if (isPlaying) {
      audios.forEach((a) => a.pause())
      setIsPlaying(false)
    } else {
      const targetTime = audios[0].currentTime
      audios.forEach((a) => {
        a.currentTime = targetTime
        a.play().catch(() => {})
      })
      setIsPlaying(true)
    }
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
    const bpmTag = job.detected_bpm ? `_${Math.round(job.detected_bpm)}BPM` : ""
    const keyTag = job.detected_key
      ? `_${job.detected_key.replace(" Major", "Maj").replace(" minor", "m").replace(/\s+/g, "")}`
      : ""
    return `${base}${bpmTag}${keyTag}`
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

  const semitones = Number(job.parameters?.semitones || 0)
  const newKey = transposeKey(job.detected_key, semitones)
  const progressRatio = duration > 0 ? Math.min(1, currentTime / duration) : 0
  const progressPct = progressRatio * 100
  const dawPrefix = buildDawPrefix()
  const anySolo = Object.values(soloed).some(Boolean)

  return (
    <section className="glass-panel rounded-2xl p-5 space-y-5">
      {/* Cabecera de Pista */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-4">
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-2.5 flex-wrap">
            <Music className="w-4 h-4 text-violet-400 shrink-0" />
            <h2 className="font-semibold text-base text-white truncate">{job.title}</h2>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-medium uppercase tracking-wide border ${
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

          <div className="flex flex-wrap items-center gap-3 text-xs text-zinc-400">
            {duration > 0 && <span className="font-mono text-zinc-300">{formatTime(duration)}</span>}
            {stems.length > 0 && <span>· {stems.length} pistas</span>}
            {job.detected_bpm && <span>· <strong className="text-zinc-200">{job.detected_bpm} BPM</strong></span>}
            {job.detected_key && (
              <span>
                · <strong className="text-zinc-200">{job.detected_key}</strong>
                {newKey && <span className="text-violet-300"> → {newKey}</span>}
              </span>
            )}
            {vocalRange && (
              <span className="text-amber-300">
                · Rango: <strong>{vocalRange.min_note} – {vocalRange.max_note}</strong>
              </span>
            )}
          </div>
        </div>

        {job.status === "completed" && (
          <div className="flex items-center gap-2 flex-wrap">
            {midiUrl && (
              <a href={midiUrl} download={`${dawPrefix}.mid`} target="_blank" rel="noreferrer" className="px-3 py-1.5 bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/35 text-amber-200 rounded-xl text-xs font-medium flex items-center gap-1.5 transition">
                <FileAudio className="w-3.5 h-3.5" /> .MID
              </a>
            )}
            {srtUrl && (
              <a href={srtUrl} download={`${dawPrefix}.srt`} target="_blank" rel="noreferrer" className="px-3 py-1.5 bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-400/35 text-cyan-200 rounded-xl text-xs font-medium flex items-center gap-1.5 transition">
                <Subtitles className="w-3.5 h-3.5" /> .SRT
              </a>
            )}
            {stems.length > 0 && (
              <button onClick={handleBounceExport} disabled={exporting} className="px-3 py-1.5 bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 disabled:opacity-50 text-zinc-100 rounded-xl text-xs font-medium flex items-center gap-1.5 transition cursor-pointer">
                {exporting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Disc3 className="w-3.5 h-3.5 text-emerald-400" />}
                {exporting ? "Renderizando..." : "Mezcla WAV"}
              </button>
            )}
          </div>
        )}
      </div>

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
          <div className="max-h-40 overflow-y-auto space-y-1 pr-1">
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

          {/* Regla de Tiempo + Línea de Progreso */}
          <div className="space-y-2 px-1">
            <div className="flex items-center justify-between text-[10px] font-mono text-zinc-500">
              <span>0:00</span>
              <span>{formatTime(duration * 0.25)}</span>
              <span className="px-2 py-0.5 rounded bg-violet-600/80 text-white font-semibold shadow-sm shadow-violet-500/50">
                {formatTime(currentTime)}
              </span>
              <span>{formatTime(duration * 0.75)}</span>
              <span>{formatTime(duration)}</span>
            </div>
            <div className="relative h-2 w-full bg-white/[0.06] rounded-full overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-violet-500 via-fuchsia-400 to-cyan-400 transition-all duration-75"
                style={{ width: `${progressPct}%` }}
              />
              <input
                type="range"
                min={0}
                max={duration || 100}
                step={0.1}
                value={currentTime}
                onChange={(e) => seekAll(Number(e.target.value))}
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
              />
            </div>
          </div>

          {/* Canales Multipista con Onda Real en Canvas + Descarga Individual */}
          <div className="space-y-2.5">
            {stems.map(([stem, url], index) => {
              const isMuted = Boolean(muted[stem])
              const isSolo = Boolean(soloed[stem])
              const silenced = isMuted || (anySolo && !isSolo)
              const vol = volumes[stem] ?? 1
              const theme = stemTheme(stem)
              const trackNum = String(index + 1).padStart(2, "0")

              return (
                <div
                  key={stem}
                  className={`relative rounded-xl border ${theme.border} bg-gradient-to-r ${theme.tint} px-3.5 py-2.5 transition overflow-hidden ${
                    silenced ? "opacity-45" : "opacity-100"
                  }`}
                >
                  <audio
                    ref={(el) => { if (el) audioRefs.current[stem] = el }}
                    src={url}
                    crossOrigin="anonymous"
                    preload="auto"
                    onLoadedMetadata={(e) => {
                      const d = e.currentTarget.duration
                      if (d && Number.isFinite(d) && d > duration) setDuration(d)
                    }}
                  />

                  <div className="flex flex-wrap sm:flex-nowrap items-center gap-3">
                    {/* Identificador y Controles S / M / Descarga Individual */}
                    <div className="flex items-center gap-2.5 w-36 shrink-0">
                      <span className={`w-1 h-9 rounded-full shrink-0 ${theme.bar}`} />
                      <div className="space-y-1.5 min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="text-[10px] font-mono text-zinc-500">{trackNum}</span>
                          <span className={`text-xs font-semibold uppercase tracking-wide truncate ${theme.label}`}>
                            {stem.replace(/_/g, " ")}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            onClick={() => setSoloed((p) => ({ ...p, [stem]: !p[stem] }))}
                            title="Solo"
                            className={`w-6 h-6 rounded-md text-[10px] font-bold flex items-center justify-center border cursor-pointer transition ${
                              isSolo
                                ? "border-violet-400 bg-violet-500/30 text-white shadow-[0_0_10px_rgba(139,92,246,0.6)]"
                                : "border-white/10 bg-black/40 text-zinc-400 hover:text-white"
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
                                : "border-white/10 bg-black/40 text-zinc-400 hover:text-white"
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
                            className="w-6 h-6 rounded-md border border-white/10 bg-black/40 hover:border-violet-400/60 hover:bg-violet-500/20 text-zinc-300 hover:text-white flex items-center justify-center transition"
                          >
                            <Download className="w-3 h-3" />
                          </a>
                        </div>
                      </div>
                    </div>

                    {/* Onda Real de Audio (Canvas Retina) */}
                    <StemWaveform
                      url={url}
                      hex={theme.hex}
                      progress={progressRatio}
                      duration={duration}
                      silenced={silenced}
                      onSeek={seekAll}
                    />

                    {/* Control de Volumen */}
                    <div className="flex items-center gap-2 w-full sm:w-32 shrink-0">
                      {isMuted ? (
                        <VolumeX className="w-3.5 h-3.5 text-zinc-600 shrink-0" />
                      ) : (
                        <Volume2 className="w-3.5 h-3.5 text-violet-300 shrink-0" />
                      )}
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        value={vol}
                        onChange={(e) => setVolumes((p) => ({ ...p, [stem]: Number(e.target.value) }))}
                        className="flex-1 min-w-0 auralis-slider"
                      />
                      <span className="text-[10px] font-mono text-zinc-400 w-8 text-right shrink-0">
                        {Math.round(vol * 100)}%
                      </span>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>

          {/* Dock Inferior de Transporte + Exportar ZIP */}
          <div className="glass-card rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <button onClick={() => seekAll(0)} title="Reiniciar" className="p-2 text-zinc-400 hover:text-white bg-black/40 hover:bg-white/10 rounded-lg cursor-pointer transition"><RotateCcw className="w-3.5 h-3.5" /></button>
              <button onClick={() => seekAll(currentTime - 5)} title="-5s" className="p-2 text-zinc-400 hover:text-white bg-black/40 hover:bg-white/10 rounded-lg cursor-pointer transition"><SkipBack className="w-3.5 h-3.5" /></button>
              <button
                onClick={togglePlayAll}
                className="w-10 h-10 rounded-full bg-gradient-to-r from-violet-600 to-indigo-600 hover:from-violet-500 hover:to-indigo-500 text-white flex items-center justify-center cursor-pointer transition glow-violet"
              >
                {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
              </button>
              <button onClick={() => seekAll(currentTime + 5)} title="+5s" className="p-2 text-zinc-400 hover:text-white bg-black/40 hover:bg-white/10 rounded-lg cursor-pointer transition"><SkipForward className="w-3.5 h-3.5" /></button>

              {job.detected_bpm && (
                <button
                  onClick={() => setMetronomeOn(!metronomeOn)}
                  className={`px-2.5 py-1.5 rounded-lg border text-xs flex items-center gap-1 cursor-pointer transition ${
                    metronomeOn ? "border-amber-400/60 bg-amber-500/20 text-amber-200" : "border-white/10 bg-black/40 text-zinc-400 hover:text-white"
                  }`}
                >
                  <Bell className="w-3.5 h-3.5" /> Click
                </button>
              )}
            </div>

            {/* Loop A-B */}
            <div className="flex items-center gap-1.5 text-[11px]">
              <button onClick={() => setLoopA(currentTime)} className={`px-2 py-1 rounded-lg border cursor-pointer transition ${loopA !== null ? "border-violet-400/60 text-violet-200 bg-violet-500/15" : "border-white/10 bg-black/40 text-zinc-400"}`}>
                A {loopA !== null ? formatTime(loopA) : ""}
              </button>
              <button onClick={() => setLoopB(currentTime)} className={`px-2 py-1 rounded-lg border cursor-pointer transition ${loopB !== null ? "border-violet-400/60 text-violet-200 bg-violet-500/15" : "border-white/10 bg-black/40 text-zinc-400"}`}>
                B {loopB !== null ? formatTime(loopB) : ""}
              </button>
              <button onClick={() => setLoopActive(!loopActive)} disabled={loopA === null || loopB === null} className={`p-1.5 rounded-lg border disabled:opacity-35 cursor-pointer transition ${loopActive ? "border-emerald-400/60 bg-emerald-500/20 text-emerald-300" : "border-white/10 bg-black/40 text-zinc-400"}`}>
                <Repeat className="w-3.5 h-3.5" />
              </button>
              {(loopA !== null || loopB !== null) && (
                <button onClick={() => { setLoopA(null); setLoopB(null); setLoopActive(false) }} className="text-zinc-500 hover:text-zinc-300 px-1 cursor-pointer">
                  ×
                </button>
              )}
            </div>

            {/* Exportar Stems ZIP */}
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

          <div className="flex items-center justify-between text-[10px] text-zinc-500 px-1">
            <span className="flex items-center gap-1.5">
              <Keyboard className="w-3 h-3" />
              Atajos: Espacio (Play/Pausa) · ← / → (±5s) · L (Loop A-B)
            </span>
            <span>Clic en cualquier onda para saltar · ↓ descarga individual</span>
          </div>
        </div>
      )}
    </section>
  )
}
