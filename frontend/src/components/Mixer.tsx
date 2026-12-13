import { useEffect, useRef, useState } from 'react'
import JSZip from 'jszip'
import {
  Play, Pause, Download, Loader2, Volume2, VolumeX,
  Repeat, RotateCcw, SkipBack, SkipForward, Music,
  Disc3, Bell, Keyboard, Archive, Mic, SlidersHorizontal,
  Activity, Guitar, FileAudio, Subtitles, AlignLeft,
} from 'lucide-react'
import type { AudioJob } from '../types/audio'
import { exportCustomMixWav } from '../utils/audioExport'

function transposeKey(key: string | undefined, semitones: number): string | null {
  if (!key || !semitones) return null
  const [root, mode] = key.split(' ')
  const cleanNotes = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
  const idx = cleanNotes.indexOf(root)
  if (idx === -1) return null
  return `${cleanNotes[(idx + semitones + 12) % 12]}${mode ? ` ${mode}` : ''}`
}

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00'
  const m = Math.floor(sec / 60)
  const s = Math.floor(sec % 60)
  return `${m}:${s.toString().padStart(2, '0')}`
}

function stemBadgeColor(stem: string): string {
  const s = stem.toLowerCase()
  if (s.includes('vocal') || s.includes('armonia') || s.includes('voz')) return 'bg-fuchsia-500'
  if (s.includes('bass')) return 'bg-cyan-400'
  if (s.includes('drum')) return 'bg-amber-400'
  if (s.includes('guitar') || s.includes('piano')) return 'bg-emerald-400'
  return 'bg-violet-400'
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
  const stems = allEntries.filter(([name]) => !name.includes('midi') && !name.includes('srt'))
  const midiUrl = job.signed_urls?.archivo_midi
  const srtUrl = job.signed_urls?.subtitulos_srt

  const hasDryWet = Boolean(job.signed_urls?.original_dry && (job.signed_urls?.clean_wet || job.signed_urls?.demo_vocal_pro))
  const wetKey = job.signed_urls?.clean_wet ? 'clean_wet' : 'demo_vocal_pro'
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
    }, 80)

    return () => clearInterval(timer)
  }, [isPlaying, loopActive, loopA, loopB])

  useEffect(() => {
    if (!isPlaying || !metronomeOn || !job.detected_bpm) return

    const tempoRate = Number(job.parameters?.tempo_rate || 1.0)
    const effectiveBpm = job.detected_bpm * tempoRate
    const intervalMs = (60 / effectiveBpm) * 1000

    if (!metroCtxRef.current) metroCtxRef.current = new AudioContext()
    const ctx = metroCtxRef.current
    if (ctx.state === 'suspended') ctx.resume()

    let beat = 0
    const playClick = () => {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'triangle'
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
      if (tag === 'INPUT' || tag === 'TEXTAREA') return

      if (e.code === 'Space') {
        e.preventDefault()
        togglePlayAll()
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault()
        seekAll(currentTime - 5)
      } else if (e.code === 'ArrowRight') {
        e.preventDefault()
        seekAll(currentTime + 5)
      } else if (e.code === 'KeyL' && loopA !== null && loopB !== null) {
        setLoopActive((prev) => !prev)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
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
    } catch (err: any) {
      alert(err.message || 'No se pudo exportar la mezcla.')
    } finally {
      setExporting(false)
    }
  }

  const buildDawPrefix = () => {
    const base = job.title.replace(/\.[^/.]+$/, '').replace(/[^a-zA-Z0-9_-]/g, '_')
    const bpmTag = job.detected_bpm ? `_${Math.round(job.detected_bpm)}BPM` : ''
    const keyTag = job.detected_key
      ? `_${job.detected_key.replace(' Major', 'Maj').replace(' minor', 'm').replace(/\s+/g, '')}`
      : ''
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
      const content = await zip.generateAsync({ type: 'blob' })
      const url = URL.createObjectURL(content)
      const a = document.createElement('a')
      a.href = url
      a.download = `${prefix}_Auralis_Stems.zip`
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
    } catch {
      alert('No se pudo generar el archivo ZIP.')
    } finally {
      setZipping(false)
    }
  }

  const semitones = Number(job.parameters?.semitones || 0)
  const newKey = transposeKey(job.detected_key, semitones)
  const progressPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0
  const dawPrefix = buildDawPrefix()

  return (
    <section className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5 space-y-5">
      {/* Encabezado y Exportaciones */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 pb-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Music className="w-4 h-4 text-violet-400 shrink-0" />
            <h2 className="font-semibold text-base text-white truncate">{job.title}</h2>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs text-zinc-400 mt-1">
            <span>Estado: <strong className="text-violet-400 uppercase">{job.status}</strong></span>
            {job.detected_bpm && <span>BPM: <strong className="text-white">{job.detected_bpm}</strong></span>}
            {job.detected_key && (
              <span>
                Key: <strong className="text-white">{job.detected_key}</strong>
                {newKey && <span className="text-violet-400"> → {newKey}</span>}
              </span>
            )}
            {vocalRange && (
              <span className="text-amber-300">
                Rango: <strong>{vocalRange.min_note} – {vocalRange.max_note}</strong>
              </span>
            )}
            {duration > 0 && <span>Duración: <strong className="text-white">{formatTime(duration)}</strong></span>}
          </div>
        </div>

        {job.status === 'completed' && (
          <div className="flex items-center gap-2 flex-wrap">
            {midiUrl && (
              <a href={midiUrl} download={`${dawPrefix}.mid`} target="_blank" rel="noreferrer" className="px-3 py-2 bg-amber-600/20 hover:bg-amber-600/30 border border-amber-500/40 text-amber-200 rounded-xl text-xs font-medium flex items-center gap-1.5">
                <FileAudio className="w-3.5 h-3.5" /> .MID
              </a>
            )}
            {srtUrl && (
              <a href={srtUrl} download={`${dawPrefix}.srt`} target="_blank" rel="noreferrer" className="px-3 py-2 bg-cyan-600/20 hover:bg-cyan-600/30 border border-cyan-500/40 text-cyan-200 rounded-xl text-xs font-medium flex items-center gap-1.5">
                <Subtitles className="w-3.5 h-3.5" /> .SRT
              </a>
            )}
            {stems.length > 1 && (
              <button onClick={handleZipDownload} disabled={zipping} className="px-3 py-2 bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-zinc-100 rounded-xl text-xs font-medium flex items-center gap-1.5 cursor-pointer">
                {zipping ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Archive className="w-3.5 h-3.5" />}
                {zipping ? 'Comprimiendo...' : 'Stems DAW (.ZIP)'}
              </button>
            )}
            {stems.length > 0 && (
              <button onClick={handleBounceExport} disabled={exporting} className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white rounded-xl text-xs font-medium flex items-center gap-1.5 cursor-pointer">
                {exporting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Disc3 className="w-3.5 h-3.5" />}
                {exporting ? 'Renderizando...' : 'Exportar Mezcla WAV'}
              </button>
            )}
          </div>
        )}
      </div>

      {/* Sugerencia de Rango Vocal */}
      {job.status === 'completed' && vocalRange && (
        <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-3 text-xs text-amber-200">
          <strong>Tesitura detectada ({vocalRange.min_note} – {vocalRange.max_note}):</strong> {vocalRange.suggestion}
        </div>
      )}

      {/* Asistente de Mezcla */}
      {job.status === 'completed' && analysis && (
        <div className="bg-zinc-950 border border-zinc-800 rounded-xl p-3.5 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="flex items-center gap-1.5 font-medium text-zinc-200">
              <Activity className="w-3.5 h-3.5 text-emerald-400" /> Asistente de Mezcla
            </span>
            <div className="flex items-center gap-3 font-mono text-[11px]">
              {analysis.lufs !== undefined && analysis.lufs !== null && (
                <span className="px-2 py-0.5 rounded bg-zinc-900 text-cyan-300 border border-zinc-800">{analysis.lufs} LUFS</span>
              )}
              {analysis.true_peak !== undefined && analysis.true_peak !== null && (
                <span className="px-2 py-0.5 rounded bg-zinc-900 text-amber-300 border border-zinc-800">{analysis.true_peak} dBTP</span>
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

      {/* Letra Karaoke Sincronizada (clic para saltar) */}
      {job.status === 'completed' && lyrics.length > 0 && (
        <div className="bg-zinc-950 border border-zinc-800 rounded-xl p-3.5 space-y-2">
          <div className="flex items-center gap-1.5 text-xs font-medium text-cyan-300">
            <AlignLeft className="w-3.5 h-3.5" /> Letra Sincronizada (clic en una frase para saltar)
          </div>
          <div className="max-h-44 overflow-y-auto space-y-1 pr-1">
            {lyrics.map((line, idx) => {
              const active = currentTime >= line.start && currentTime <= line.end
              return (
                <button
                  key={`${line.start}-${idx}`}
                  onClick={() => seekAll(line.start)}
                  className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs transition cursor-pointer flex items-baseline gap-2 ${
                    active ? 'bg-violet-600/25 text-white font-semibold' : 'text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200'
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

      {/* Progresión de Acordes */}
      {job.status === 'completed' && chords.length > 0 && (
        <div className="bg-zinc-950 border border-zinc-800 rounded-xl p-3 space-y-2">
          <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-300">
            <Guitar className="w-3.5 h-3.5 text-violet-400" /> Progresión de Acordes (clic para saltar)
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
                    isCurrent ? 'border-violet-500 bg-violet-600/25 text-white' : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-white'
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

      {(job.status === 'queued' || job.status === 'processing') && (
        <div className="flex items-center gap-3 text-xs text-zinc-300 bg-zinc-950 p-4 rounded-xl border border-zinc-800">
          <Loader2 className="w-4 h-4 animate-spin text-violet-400 shrink-0" />
          Procesando audio en Modal... (esta vista se actualiza automáticamente).
        </div>
      )}

      {job.status === 'failed' && (
        <p className="text-xs text-red-400 bg-red-950/40 p-4 rounded-xl border border-red-900">
          Error en el procesamiento: {job.error_message || 'Error desconocido'}
        </p>
      )}

      {job.status === 'completed' && stems.length > 0 && (
        <div className="space-y-4">
          {/* Transporte */}
          <div className="bg-zinc-950 p-4 rounded-xl border border-zinc-800 space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <button onClick={() => seekAll(0)} className="p-2 text-zinc-400 hover:text-white bg-zinc-900 rounded-lg cursor-pointer"><RotateCcw className="w-4 h-4" /></button>
                <button onClick={() => seekAll(currentTime - 5)} className="p-2 text-zinc-400 hover:text-white bg-zinc-900 rounded-lg cursor-pointer"><SkipBack className="w-4 h-4" /></button>
                <button onClick={togglePlayAll} className="px-4 py-2 bg-violet-600 hover:bg-violet-500 text-white rounded-xl text-xs font-medium flex items-center gap-2 cursor-pointer">
                  {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                  {isPlaying ? 'Pausar' : 'Reproducir'}
                </button>
                <button onClick={() => seekAll(currentTime + 5)} className="p-2 text-zinc-400 hover:text-white bg-zinc-900 rounded-lg cursor-pointer"><SkipForward className="w-4 h-4" /></button>
                {job.detected_bpm && (
                  <button onClick={() => setMetronomeOn(!metronomeOn)} className={`px-2.5 py-2 rounded-lg border text-xs flex items-center gap-1.5 cursor-pointer ${metronomeOn ? 'border-amber-500 bg-amber-500/15 text-amber-300' : 'border-zinc-800 text-zinc-400 hover:text-white'}`}>
                    <Bell className="w-3.5 h-3.5" /> Click
                  </button>
                )}
              </div>

              <div className="flex items-center gap-1.5 text-xs">
                <button onClick={() => setLoopA(currentTime)} className={`px-2.5 py-1.5 rounded-lg border cursor-pointer ${loopA !== null ? 'border-violet-500 text-violet-300 bg-violet-500/10' : 'border-zinc-800 text-zinc-400'}`}>A {loopA !== null ? formatTime(loopA) : ''}</button>
                <button onClick={() => setLoopB(currentTime)} className={`px-2.5 py-1.5 rounded-lg border cursor-pointer ${loopB !== null ? 'border-violet-500 text-violet-300 bg-violet-500/10' : 'border-zinc-800 text-zinc-400'}`}>B {loopB !== null ? formatTime(loopB) : ''}</button>
                <button onClick={() => setLoopActive(!loopActive)} disabled={loopA === null || loopB === null} className={`p-1.5 rounded-lg border disabled:opacity-40 cursor-pointer ${loopActive ? 'border-emerald-500 bg-emerald-500/20 text-emerald-300' : 'border-zinc-800 text-zinc-400'}`}>
                  <Repeat className="w-4 h-4" />
                </button>
                {(loopA !== null || loopB !== null) && (
                  <button onClick={() => { setLoopA(null); setLoopB(null); setLoopActive(false) }} className="text-[11px] text-zinc-500 hover:text-zinc-300 px-1 cursor-pointer">Limpiar</button>
                )}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="h-2 w-full bg-zinc-900 rounded-full overflow-hidden">
                <div className="h-full bg-gradient-to-r from-violet-600 to-fuchsia-500 transition-all duration-75" style={{ width: `${progressPct}%` }} />
              </div>
              <div className="flex items-center gap-3">
                <span className="text-[11px] font-mono text-zinc-400 w-10">{formatTime(currentTime)}</span>
                <input type="range" min={0} max={duration || 100} step={0.1} value={currentTime} onChange={(e) => seekAll(Number(e.target.value))} className="flex-1 accent-violet-500 cursor-pointer" />
                <span className="text-[11px] font-mono text-zinc-400 w-10 text-right">{formatTime(duration)}</span>
              </div>
            </div>

            <div className="flex items-center gap-1.5 text-[10px] text-zinc-500">
              <Keyboard className="w-3 h-3" />
              <span>Atajos: Espacio (Play/Pausa) • ← / → (±5s) • L (Loop A-B)</span>
            </div>
          </div>

          {hasVocalGuide && (
            <div className="flex flex-wrap items-center justify-between gap-2 bg-violet-500/10 border border-violet-500/30 p-3 rounded-xl">
              <div className="flex items-center gap-2 text-xs text-violet-200">
                <Mic className="w-4 h-4 text-violet-400" />
                <span>Modo Karaoke Inteligente:</span>
              </div>
              <div className="flex items-center gap-1.5 text-xs">
                <button onClick={() => applyVocalGuide(0)} className="px-2.5 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-zinc-200 cursor-pointer">Karaoke 0%</button>
                <button onClick={() => applyVocalGuide(0.15)} className="px-2.5 py-1 rounded-lg bg-violet-600 hover:bg-violet-500 text-white font-medium cursor-pointer">Guía Vocal 15%</button>
                <button onClick={() => applyVocalGuide(1)} className="px-2.5 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-zinc-200 cursor-pointer">Original 100%</button>
              </div>
            </div>
          )}

          {hasDryWet && (
            <div className="bg-zinc-950 border border-zinc-800 p-3.5 rounded-xl space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-1.5 text-zinc-300 font-medium">
                  <SlidersHorizontal className="w-3.5 h-3.5 text-violet-400" />
                  Mezcla Dry / Wet (Original vs Procesado)
                </span>
                <span className="font-mono text-violet-400">Dry {100 - dryWet}% / Wet {dryWet}%</span>
              </div>
              <input type="range" min={0} max={100} step={5} value={dryWet} onChange={(e) => handleDryWetChange(Number(e.target.value))} className="w-full accent-violet-500" />
            </div>
          )}

          {/* Canales / Stems */}
          <div className="space-y-2">
            {stems.map(([stem, url]) => {
              const isMuted = Boolean(muted[stem])
              const isSolo = Boolean(soloed[stem])
              return (
                <div key={stem} className="flex items-center gap-3 bg-zinc-950 p-3 rounded-xl border border-zinc-800">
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
                  <span className={`w-1.5 h-7 rounded-full shrink-0 ${stemBadgeColor(stem)}`} />
                  <button onClick={() => setMuted((p) => ({ ...p, [stem]: !p[stem] }))} className={`w-7 h-7 rounded-lg text-xs font-bold flex items-center justify-center border cursor-pointer ${isMuted ? 'border-red-500 bg-red-500/20 text-red-400' : 'border-zinc-800 text-zinc-400 hover:text-white'}`}>M</button>
                  <button onClick={() => setSoloed((p) => ({ ...p, [stem]: !p[stem] }))} className={`w-7 h-7 rounded-lg text-xs font-bold flex items-center justify-center border cursor-pointer ${isSolo ? 'border-amber-500 bg-amber-500/20 text-amber-400' : 'border-zinc-800 text-zinc-400 hover:text-white'}`}>S</button>
                  <span className="w-32 text-xs font-medium capitalize text-zinc-200 truncate">{stem.replace(/_/g, ' ')}</span>
                  <div className="flex items-center gap-2 flex-1">
                    {isMuted ? <VolumeX className="w-3.5 h-3.5 text-zinc-600 shrink-0" /> : <Volume2 className="w-3.5 h-3.5 text-violet-400 shrink-0" />}
                    <input type="range" min={0} max={1} step={0.05} value={volumes[stem] ?? 1} onChange={(e) => setVolumes((p) => ({ ...p, [stem]: Number(e.target.value) }))} className="flex-1 accent-violet-500" />
                  </div>
                  <a href={url} download={`${dawPrefix}_${stem}.flac`} target="_blank" rel="noreferrer" className="p-2 text-zinc-400 hover:text-white rounded-lg hover:bg-zinc-900" title="Descargar Stem">
                    <Download className="w-4 h-4" />
                  </a>
                </div>
              )
            })}
          </div>
        </div>
      )}
    </section>
  )
}