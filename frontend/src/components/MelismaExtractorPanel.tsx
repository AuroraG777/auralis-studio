import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Upload,
  Play,
  Square,
  Scissors,
  Trash2,
  AlertCircle,
  CheckCircle2,
  Loader2,
  Music,
  Sparkles,
  Plus,
  Minus,
  X,
} from 'lucide-react'
import {
  analyzeMelismasFromBuffer,
  buildRiffFromMelisma,
  formatDegrees,
  formatTimeMMSS,
  type ExtractedMelisma,
  type SavedCustomRiff,
  type StereoMode,
} from '../utils/melismaExtractor'
import { midiToFreq, midiToNote, scheduleWarmNote } from '../utils/vocalGymPatterns'

interface MelismaExtractorPanelProps {
  customRiffs: SavedCustomRiff[]
  onUseRiff: (riff: SavedCustomRiff, keepOriginalKey: boolean) => void
  onDeleteRiff: (riffId: string) => void
}

function getAudioContextConstructor(): typeof AudioContext {
  return (
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
  )
}

export function MelismaExtractorPanel({
  customRiffs,
  onUseRiff,
  onDeleteRiff,
}: MelismaExtractorPanelProps) {
  const [fileName, setFileName] = useState('')
  const [durationSec, setDurationSec] = useState(0)
  const [isStereo, setIsStereo] = useState(false)
  const [startSec, setStartSec] = useState(0)
  const [endSec, setEndSec] = useState(0)
  const [stereoMode, setStereoMode] = useState<StereoMode>('mid_strict')
  const [sideThreshold, setSideThreshold] = useState(0.55)
  const [minClarity, setMinClarity] = useState(0.62)
  const [minNotes, setMinNotes] = useState(4)

  const [decoding, setDecoding] = useState(false)
  const [analyzing, setAnalyzing] = useState(false)
  const [progressPct, setProgressPct] = useState(0)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [wideFramesPct, setWideFramesPct] = useState<number | null>(null)
  const [melismas, setMelismas] = useState<ExtractedMelisma[]>([])
  const [hasScanned, setHasScanned] = useState(false)

  const [playingId, setPlayingId] = useState<string | null>(null)
  const [selectedChip, setSelectedChip] = useState<{ melismaId: string; noteIdx: number } | null>(null)
  const [nameDrafts, setNameDrafts] = useState<Record<string, string>>({})

  const audioBufferRef = useRef<AudioBuffer | null>(null)
  const playCtxRef = useRef<AudioContext | null>(null)
  const srcNodeRef = useRef<AudioBufferSourceNode | null>(null)
  const previewTimersRef = useRef<number[]>([])
  const previewOscsRef = useRef<OscillatorNode[]>([])

  const stopPreview = useCallback(() => {
    if (srcNodeRef.current) {
      try {
        srcNodeRef.current.stop()
      } catch {
        // ignore
      }
      try {
        srcNodeRef.current.disconnect()
      } catch {
        // ignore
      }
      srcNodeRef.current = null
    }
    previewTimersRef.current.forEach((id) => window.clearTimeout(id))
    previewTimersRef.current = []
    previewOscsRef.current.forEach((osc) => {
      try {
        osc.stop()
      } catch {
        // ignore
      }
      try {
        osc.disconnect()
      } catch {
        // ignore
      }
    })
    previewOscsRef.current = []
    setPlayingId(null)
  }, [])

  useEffect(() => {
    return () => {
      stopPreview()
      if (playCtxRef.current) {
        void playCtxRef.current.close().catch(() => {})
        playCtxRef.current = null
      }
    }
  }, [stopPreview])

  const ensurePlayCtx = useCallback((): AudioContext => {
    if (!playCtxRef.current) {
      const AudioCtx = getAudioContextConstructor()
      playCtxRef.current = new AudioCtx()
    }
    if (playCtxRef.current.state === 'suspended') {
      void playCtxRef.current.resume()
    }
    return playCtxRef.current
  }, [])

  const handleFileChange = async (file: File | null) => {
    if (!file) return
    stopPreview()
    setErrorMsg(null)
    setMelismas([])
    setHasScanned(false)
    setWideFramesPct(null)
    setSelectedChip(null)
    setDecoding(true)

    try {
      const arrayBuf = await file.arrayBuffer()
      const AudioCtx = getAudioContextConstructor()
      const decodeCtx = new AudioCtx()
      let decoded: AudioBuffer
      try {
        decoded = await decodeCtx.decodeAudioData(arrayBuf)
      } finally {
        await decodeCtx.close().catch(() => {})
      }

      audioBufferRef.current = decoded
      const dur = Number(decoded.duration.toFixed(1))
      setFileName(file.name)
      setDurationSec(dur)
      setIsStereo(decoded.numberOfChannels >= 2)
      setStereoMode(decoded.numberOfChannels >= 2 ? 'mid_strict' : 'mix')
      setStartSec(0)
      setEndSec(Math.min(dur, 90))
    } catch {
      setErrorMsg('No se pudo leer este audio. Prueba con WAV, MP3 o FLAC.')
    } finally {
      setDecoding(false)
    }
  }

  const handleAnalyze = async () => {
    const buffer = audioBufferRef.current
    if (!buffer || analyzing) return
    stopPreview()
    setErrorMsg(null)
    setAnalyzing(true)
    setProgressPct(2)
    setSelectedChip(null)

    try {
      const result = await analyzeMelismasFromBuffer(buffer, {
        startSec,
        endSec,
        stereoMode,
        sideThreshold,
        minClarity,
        minNotes,
        onProgress: setProgressPct,
      })
      setMelismas(result.melismas)
      setWideFramesPct(result.wideFramesPct)
      setHasScanned(true)
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Error analizando el stem.')
    } finally {
      setAnalyzing(false)
      setProgressPct(0)
    }
  }

  const playOriginalClip = (mel: ExtractedMelisma) => {
    const buffer = audioBufferRef.current
    if (!buffer) return
    const tag = `orig:${mel.id}`
    if (playingId === tag) {
      stopPreview()
      return
    }
    stopPreview()

    const ctx = ensurePlayCtx()
    const start = Math.max(0, mel.startSec - 0.08)
    const dur = Math.max(0.2, Math.min(buffer.duration - start, mel.endSec - mel.startSec + 0.2))
    const src = ctx.createBufferSource()
    src.buffer = buffer
    src.connect(ctx.destination)
    src.onended = () => {
      setPlayingId((curr) => (curr === tag ? null : curr))
    }
    src.start(0, start, dur)
    srcNodeRef.current = src
    setPlayingId(tag)
  }

  const playPianoPreview = (mel: ExtractedMelisma) => {
    const tag = `piano:${mel.id}`
    if (playingId === tag) {
      stopPreview()
      return
    }
    stopPreview()

    const ctx = ensurePlayCtx()
    const stepSec = Math.max(0.18, Math.min(0.42, 30 / mel.estimatedBpm))
    let offset = 0.04
    mel.notes.forEach((midi, idx) => {
      const isLast = idx === mel.notes.length - 1
      const dur = isLast ? stepSec * 1.8 : stepSec * 0.88
      const oscs = scheduleWarmNote(ctx, ctx.destination, midiToFreq(midi), ctx.currentTime + offset, dur, 0.22)
      previewOscsRef.current.push(...oscs)
      offset += isLast ? stepSec * 2 : stepSec
    })
    setPlayingId(tag)
    previewTimersRef.current.push(
      window.setTimeout(() => {
        setPlayingId((curr) => (curr === tag ? null : curr))
      }, Math.round((offset + 0.15) * 1000))
    )
  }

  const updateMelismaNotes = (melId: string, nextNotes: number[]) => {
    if (nextNotes.length < 2) return
    setMelismas((prev) =>
      prev.map((m) => {
        if (m.id !== melId) return m
        const safe = nextNotes.map((n) => Math.max(36, Math.min(84, n)))
        const rootMidi = safe[0]
        const offsets = safe.map((n) => n - rootMidi)
        return {
          ...m,
          notes: safe,
          rootMidi,
          offsets,
          degrees: formatDegrees(offsets),
        }
      })
    )
  }

  const shiftNote = (mel: ExtractedMelisma, noteIdx: number, delta: number) => {
    const next = mel.notes.map((n, idx) => (idx === noteIdx ? n + delta : n))
    updateMelismaNotes(mel.id, next)
  }

  const removeNote = (mel: ExtractedMelisma, noteIdx: number) => {
    if (mel.notes.length <= 2) return
    const next = mel.notes.filter((_n, idx) => idx !== noteIdx)
    updateMelismaNotes(mel.id, next)
    setSelectedChip(null)
  }

  const handleSendToGym = (mel: ExtractedMelisma, keepOriginalKey: boolean) => {
    stopPreview()
    const riff = buildRiffFromMelisma(mel, fileName || 'stem', nameDrafts[mel.id])
    onUseRiff(riff, keepOriginalKey)
  }

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
      <aside className="xl:col-span-4 space-y-5">
        <div className="glass-panel rounded-2xl p-5 space-y-4">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-white flex items-center gap-2">
              <Scissors className="w-4 h-4 text-violet-300" />
              <span>Extraer melismas de un stem</span>
            </h2>
            <p className="text-xs text-zinc-400 leading-relaxed">
              Sube un stem <span className="text-zinc-200 font-mono">lead_vocals</span> (en Vocal Lab usa modo{' '}
              <span className="text-zinc-200 font-mono">lead_backing</span> para reducir coros). Todo se analiza en tu navegador.
            </p>
          </div>

          <label className="block rounded-xl border border-dashed border-violet-400/35 bg-violet-500/[0.06] hover:bg-violet-500/[0.11] p-4 text-center cursor-pointer transition">
            <input
              type="file"
              accept="audio/*,.wav,.mp3,.flac,.m4a"
              onChange={(e) => void handleFileChange(e.target.files?.[0] ?? null)}
              className="hidden"
            />
            <div className="flex flex-col items-center gap-2">
              {decoding ? (
                <Loader2 className="w-5 h-5 animate-spin text-violet-300" />
              ) : (
                <Upload className="w-5 h-5 text-violet-300" />
              )}
              <div className="text-xs font-medium text-white">
                {decoding ? 'Leyendo audio...' : fileName || 'Elegir archivo de voz (WAV, MP3, FLAC)'}
              </div>
              {durationSec > 0 && (
                <div className="text-[11px] font-mono text-zinc-400">
                  {formatTimeMMSS(durationSec)} · {isStereo ? 'Estéreo (filtro Mid/Side disponible)' : 'Mono'}
                </div>
              )}
            </div>
          </label>

          {durationSec > 0 && (
            <div className="space-y-4 pt-1">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-zinc-400">Desde</span>
                    <span className="font-mono text-white">{formatTimeMMSS(startSec)}</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={Math.max(0, durationSec - 1)}
                    step={0.5}
                    value={startSec}
                    onChange={(e) => {
                      const val = Number(e.target.value)
                      setStartSec(val)
                      if (val >= endSec - 1) setEndSec(Math.min(durationSec, val + 5))
                    }}
                    className="w-full auralis-slider"
                  />
                </div>
                <div className="space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-zinc-400">Hasta</span>
                    <span className="font-mono text-white">{formatTimeMMSS(endSec)}</span>
                  </div>
                  <input
                    type="range"
                    min={Math.min(durationSec, startSec + 1)}
                    max={durationSec}
                    step={0.5}
                    value={endSec}
                    onChange={(e) => setEndSec(Number(e.target.value))}
                    className="w-full auralis-slider"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <span className="text-[11px] text-zinc-400">Estrategia anti-coros</span>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    disabled={!isStereo}
                    onClick={() => setStereoMode('mid_strict')}
                    className={`px-2.5 py-1.5 rounded-lg text-[11px] border transition cursor-pointer disabled:opacity-40 ${
                      stereoMode === 'mid_strict'
                        ? 'bg-violet-500/20 border-violet-400/45 text-white'
                        : 'bg-black/35 border-white/[0.08] text-zinc-400 hover:text-white'
                    }`}
                  >
                    Solo centro (Mid)
                  </button>
                  <button
                    type="button"
                    onClick={() => setStereoMode('mix')}
                    className={`px-2.5 py-1.5 rounded-lg text-[11px] border transition cursor-pointer ${
                      stereoMode === 'mix'
                        ? 'bg-violet-500/20 border-violet-400/45 text-white'
                        : 'bg-black/35 border-white/[0.08] text-zinc-400 hover:text-white'
                    }`}
                  >
                    Suma L+R
                  </button>
                </div>
              </div>

              {isStereo && stereoMode === 'mid_strict' && (
                <div className="space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-zinc-400">Exigencia de centro</span>
                    <span className="font-mono text-white">Side máx. {Math.round(sideThreshold * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0.25}
                    max={0.95}
                    step={0.05}
                    value={sideThreshold}
                    onChange={(e) => setSideThreshold(Number(e.target.value))}
                    className="w-full auralis-slider"
                  />
                  <p className="text-[10px] text-zinc-500">
                    Más bajo descarta más armonías abiertas; más alto deja pasar tramos con reverb o dobles suaves.
                  </p>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-zinc-400">Claridad mín.</span>
                    <span className="font-mono text-white">{Math.round(minClarity * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0.45}
                    max={0.85}
                    step={0.02}
                    value={minClarity}
                    onChange={(e) => setMinClarity(Number(e.target.value))}
                    className="w-full auralis-slider"
                  />
                </div>
                <div className="space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-zinc-400">Notas mín.</span>
                    <span className="font-mono text-white">{minNotes}</span>
                  </div>
                  <input
                    type="range"
                    min={3}
                    max={8}
                    step={1}
                    value={minNotes}
                    onChange={(e) => setMinNotes(Number(e.target.value))}
                    className="w-full auralis-slider"
                  />
                </div>
              </div>

              <button
                type="button"
                onClick={() => void handleAnalyze()}
                disabled={analyzing || decoding}
                className="w-full py-2.5 px-4 rounded-xl bg-violet-600 hover:bg-violet-500 disabled:opacity-50 text-white text-xs font-medium flex items-center justify-center gap-2 glow-violet transition cursor-pointer"
              >
                {analyzing ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Buscando runs... {progressPct}%</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Detectar melismas ({formatTimeMMSS(endSec - startSec)})</span>
                  </>
                )}
              </button>
            </div>
          )}

          {errorMsg && (
            <div className="rounded-lg bg-rose-500/10 border border-rose-400/35 px-3 py-2 text-xs text-rose-200 flex items-center gap-2">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}
        </div>

        {customRiffs.length > 0 && (
          <div className="glass-panel rounded-2xl p-4 space-y-2.5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
              Riffs guardados ({customRiffs.length})
            </h3>
            <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1">
              {customRiffs.map((riff) => (
                <div
                  key={riff.id}
                  className="rounded-xl bg-black/35 border border-white/[0.07] p-2.5 flex items-center justify-between gap-2"
                >
                  <button
                    type="button"
                    onClick={() => onUseRiff(riff, true)}
                    className="min-w-0 text-left flex-1 cursor-pointer"
                  >
                    <div className="text-xs font-medium text-white truncate">{riff.name}</div>
                    <div className="text-[10px] font-mono text-violet-300 truncate">{riff.degrees}</div>
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteRiff(riff.id)}
                    title="Eliminar riff guardado"
                    className="p-1 text-zinc-500 hover:text-rose-300 rounded-md hover:bg-white/[0.06] cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </aside>

      <div className="xl:col-span-8 glass-panel rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-white">Melismas detectados</h2>
            <p className="text-xs text-zinc-400">
              {hasScanned
                ? `${melismas.length} ${melismas.length === 1 ? 'candidato encontrado' : 'candidatos encontrados'}${
                    isStereo && wideFramesPct !== null
                      ? ` · ${wideFramesPct}% del tramo tenía energía estéreo (coros/reverb)`
                      : ''
                  }`
                : 'Carga un stem y pulsa "Detectar melismas". Después compara Original vs Piano y corrige cualquier nota antes de practicar.'}
            </p>
          </div>
        </div>

        <div className="rounded-xl bg-black/35 border border-white/[0.07] px-3.5 py-2.5 text-[11px] text-zinc-300 leading-relaxed">
          <span className="text-violet-300 font-medium">Tip para coros del mismo cantante (ej. Beyoncé):</span> si un pasaje mezcla voz principal y armonías en el centro, baja el fragmento a los 2–5 s donde quede más limpia la voz, alterna <span className="text-white">Original</span> / <span className="text-white">Piano</span> y toca cualquier nota desviada para ajustarla <span className="font-mono">±1 st</span> o quitarla.
        </div>

        {hasScanned && melismas.length === 0 ? (
          <div className="rounded-xl bg-black/35 border border-white/[0.07] p-8 text-center space-y-2">
            <Music className="w-6 h-6 text-zinc-500 mx-auto" />
            <p className="text-xs text-zinc-300">No aparecieron runs limpios con estos filtros.</p>
            <p className="text-[11px] text-zinc-500">
              Prueba bajar <span className="text-zinc-300">Claridad mín.</span>, subir <span className="text-zinc-300">Side máx.</span> (o cambiar a <span className="text-zinc-300">Suma L+R</span>) o recortar un tramo donde canten menos coros.
            </p>
          </div>
        ) : (
          <div className="space-y-3 max-h-[640px] overflow-y-auto pr-1">
            {melismas.map((mel) => {
              const origTag = `orig:${mel.id}`
              const pianoTag = `piano:${mel.id}`
              const badge =
                mel.backingRisk === 'low'
                  ? { label: 'Limpio', cls: 'bg-emerald-500/15 border-emerald-400/35 text-emerald-300' }
                  : mel.backingRisk === 'medium'
                    ? { label: 'Parcial', cls: 'bg-amber-500/15 border-amber-400/35 text-amber-200' }
                    : { label: 'Posibles coros', cls: 'bg-rose-500/15 border-rose-400/35 text-rose-200' }

              const activeIdx = selectedChip?.melismaId === mel.id ? selectedChip.noteIdx : null

              return (
                <div key={mel.id} className="glass-card rounded-xl p-4 space-y-3 border border-white/[0.08]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="px-2 py-0.5 rounded-md bg-black/50 border border-white/[0.08] font-mono text-white">
                        {formatTimeMMSS(mel.startSec)} – {formatTimeMMSS(mel.endSec)}
                      </span>
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-medium border flex items-center gap-1 ${badge.cls}`}>
                        {mel.backingRisk === 'low' ? (
                          <CheckCircle2 className="w-3 h-3" />
                        ) : (
                          <AlertCircle className="w-3 h-3" />
                        )}
                        {badge.label} · {Math.round(mel.avgClarity * 100)}%
                      </span>
                      <span className="text-[11px] font-mono text-zinc-400">
                        ~{mel.estimatedBpm} BPM · {mel.notes.length} notas
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => playOriginalClip(mel)}
                        className="px-2.5 py-1 rounded-lg bg-black/45 hover:bg-white/[0.08] border border-white/[0.1] text-[11px] text-zinc-200 flex items-center gap-1 cursor-pointer"
                      >
                        {playingId === origTag ? (
                          <Square className="w-3 h-3 text-rose-300" />
                        ) : (
                          <Play className="w-3 h-3 text-emerald-300" />
                        )}
                        <span>Original</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => playPianoPreview(mel)}
                        className="px-2.5 py-1 rounded-lg bg-black/45 hover:bg-white/[0.08] border border-white/[0.1] text-[11px] text-zinc-200 flex items-center gap-1 cursor-pointer"
                      >
                        {playingId === pianoTag ? (
                          <Square className="w-3 h-3 text-rose-300" />
                        ) : (
                          <Play className="w-3 h-3 text-violet-300" />
                        )}
                        <span>Piano</span>
                      </button>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex flex-wrap gap-1.5">
                      {mel.notes.map((midi, idx) => {
                        const isSel = activeIdx === idx
                        return (
                          <button
                            key={`${mel.id}-${idx}`}
                            type="button"
                            onClick={() =>
                              setSelectedChip(isSel ? null : { melismaId: mel.id, noteIdx: idx })
                            }
                            className={`px-2 py-0.5 rounded-md text-[11px] font-mono border transition cursor-pointer ${
                              isSel
                                ? 'bg-violet-500/30 border-violet-300 text-white'
                                : idx === 0
                                  ? 'bg-emerald-500/15 border-emerald-400/35 text-emerald-200 hover:bg-emerald-500/25'
                                  : 'bg-black/40 border-white/[0.1] text-zinc-200 hover:border-white/25'
                            }`}
                          >
                            {midiToNote(midi)}
                          </button>
                        )
                      })}
                    </div>

                    {activeIdx !== null && mel.notes[activeIdx] !== undefined && (
                      <div className="inline-flex flex-wrap items-center gap-1.5 rounded-lg bg-black/55 border border-violet-400/30 px-2.5 py-1 text-[11px]">
                        <span className="font-mono text-violet-200">
                          Nota {activeIdx + 1}: {midiToNote(mel.notes[activeIdx])}
                        </span>
                        <button
                          type="button"
                          onClick={() => shiftNote(mel, activeIdx, -1)}
                          className="px-1.5 py-0.5 rounded bg-white/[0.08] hover:bg-white/[0.14] text-zinc-200 flex items-center gap-0.5 cursor-pointer"
                        >
                          <Minus className="w-3 h-3" /> 1 st
                        </button>
                        <button
                          type="button"
                          onClick={() => shiftNote(mel, activeIdx, 1)}
                          className="px-1.5 py-0.5 rounded bg-white/[0.08] hover:bg-white/[0.14] text-zinc-200 flex items-center gap-0.5 cursor-pointer"
                        >
                          <Plus className="w-3 h-3" /> 1 st
                        </button>
                        <button
                          type="button"
                          disabled={mel.notes.length <= 2}
                          onClick={() => removeNote(mel, activeIdx)}
                          className="px-1.5 py-0.5 rounded bg-rose-500/15 hover:bg-rose-500/25 disabled:opacity-40 text-rose-200 flex items-center gap-0.5 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" /> Quitar
                        </button>
                        <button
                          type="button"
                          onClick={() => setSelectedChip(null)}
                          className="p-0.5 text-zinc-400 hover:text-white cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    )}

                    <div className="text-[11px] font-mono text-violet-300/90">{mel.degrees}</div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-white/[0.06]">
                    <input
                      type="text"
                      placeholder={`Nombre (ej. Riff ${midiToNote(mel.rootMidi)})`}
                      value={nameDrafts[mel.id] ?? ''}
                      onChange={(e) =>
                        setNameDrafts((prev) => ({ ...prev, [mel.id]: e.target.value }))
                      }
                      className="flex-1 min-w-[150px] rounded-lg bg-zinc-950/90 border border-white/[0.1] px-2.5 py-1.5 text-[11px] text-white placeholder:text-zinc-500 outline-none focus:border-violet-400"
                    />
                    <button
                      type="button"
                      onClick={() => handleSendToGym(mel, true)}
                      className="px-3 py-1.5 rounded-lg bg-emerald-600/85 hover:bg-emerald-500 text-white text-[11px] font-medium transition cursor-pointer"
                    >
                      Tono original
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSendToGym(mel, false)}
                      className="px-3 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-[11px] font-medium transition cursor-pointer"
                    >
                      Como ejercicio
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
