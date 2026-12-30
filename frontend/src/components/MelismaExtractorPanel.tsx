import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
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
  Layers,
  BookmarkPlus,
  ArrowRight,
  Check,
  Folder,
  Pencil,
} from 'lucide-react'
import {
  analyzeDualStems,
  buildRiffFromMelisma,
  cleanSourceName,
  formatDegrees,
  formatTimeMMSS,
  getRiffFolder,
  getRiffSignature,
  getSourceLabel,
  suggestSongTitle,
  type BackingRisk,
  type DualStemMode,
  type ExtractedMelisma,
  type MelismaSource,
  type SavedCustomRiff,
  type StereoMode,
} from '../utils/melismaExtractor'
import { midiToFreq, midiToNote, scheduleWarmNote } from '../utils/vocalGymPatterns'

interface MelismaExtractorPanelProps {
  customRiffs: SavedCustomRiff[]
  onUseRiff: (riff: SavedCustomRiff, keepOriginalKey: boolean) => void
  onSaveRiffs: (riffs: SavedCustomRiff[]) => number
  onDeleteRiff: (riffId: string) => void
  onRenameFolder: (oldName: string, newName: string) => void
  onGoToCustomRiffs: (folder?: string) => void
}

function getAudioContextConstructor(): typeof AudioContext {
  return (
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
  )
}

function sourceBadgeClass(source: MelismaSource): string {
  if (source === 'backing') return 'bg-fuchsia-500/15 border-fuchsia-400/35 text-fuchsia-200'
  if (source === 'both') return 'bg-sky-500/15 border-sky-400/35 text-sky-200'
  return 'bg-violet-500/15 border-violet-400/35 text-violet-200'
}

export function MelismaExtractorPanel({
  customRiffs,
  onUseRiff,
  onSaveRiffs,
  onDeleteRiff,
  onRenameFolder,
  onGoToCustomRiffs,
}: MelismaExtractorPanelProps) {
  const [leadName, setLeadName] = useState('')
  const [songFolderTitle, setSongFolderTitle] = useState('')
  const [lastSavedFolder, setLastSavedFolder] = useState<string | null>(null)
  const [leadDuration, setLeadDuration] = useState(0)
  const [leadStereo, setLeadStereo] = useState(false)

  const [backingName, setBackingName] = useState('')
  const [backingDuration, setBackingDuration] = useState(0)
  const [backingStereo, setBackingStereo] = useState(false)

  const [startSec, setStartSec] = useState(0)
  const [endSec, setEndSec] = useState(0)
  const [stereoMode, setStereoMode] = useState<StereoMode>('mid_strict')
  const [dualMode, setDualMode] = useState<DualStemMode>('smart')
  const [sideThreshold, setSideThreshold] = useState(0.55)
  const [minClarity, setMinClarity] = useState(0.62)
  const [minNotes, setMinNotes] = useState(4)
  const [sortBy, setSortBy] = useState<'time' | 'quality'>('time')

  const [decodingLead, setDecodingLead] = useState(false)
  const [decodingBacking, setDecodingBacking] = useState(false)
  const [analyzing, setAnalyzing] = useState(false)
  const [progressPct, setProgressPct] = useState(0)
  const [progressLabel, setProgressLabel] = useState('')
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [wideFramesPct, setWideFramesPct] = useState<number | null>(null)
  const [usedDualResult, setUsedDualResult] = useState(false)
  const [melismas, setMelismas] = useState<ExtractedMelisma[]>([])
  const [hasScanned, setHasScanned] = useState(false)

  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [saveBanner, setSaveBanner] = useState<string | null>(null)
  const [playingId, setPlayingId] = useState<string | null>(null)
  const [selectedChip, setSelectedChip] = useState<{ melismaId: string; noteIdx: number } | null>(
    null
  )
  const [nameDrafts, setNameDrafts] = useState<Record<string, string>>({})

  const leadBufferRef = useRef<AudioBuffer | null>(null)
  const backingBufferRef = useRef<AudioBuffer | null>(null)
  const playCtxRef = useRef<AudioContext | null>(null)
  const srcNodesRef = useRef<AudioBufferSourceNode[]>([])
  const previewTimersRef = useRef<number[]>([])
  const previewOscsRef = useRef<OscillatorNode[]>([])

  const durationSec = Math.max(leadDuration, backingDuration)
  const isStereo = leadStereo || backingStereo
  const hasBacking = backingDuration > 0

  const savedSigs = useMemo(
    () => new Set(customRiffs.map((r) => getRiffSignature(r))),
    [customRiffs]
  )

  const cleanLeadSrc = useMemo(() => cleanSourceName(leadName || 'stem'), [leadName])
  const activeFolder = songFolderTitle.trim() || cleanLeadSrc

  const groupedSavedRiffs = useMemo(() => {
    const map = new Map<string, SavedCustomRiff[]>()
    for (const r of customRiffs) {
      const folder = getRiffFolder(r)
      const list = map.get(folder) || []
      list.push(r)
      map.set(folder, list)
    }
    return Array.from(map.entries())
  }, [customRiffs])

  const isMelismaSaved = useCallback(
    (mel: ExtractedMelisma) =>
      savedSigs.has(
        getRiffSignature({
          notes: mel.notes,
          sourceName: cleanLeadSrc,
          songTitle: activeFolder,
          startSec: Number(mel.startSec.toFixed(1)),
        })
      ),
    [savedSigs, cleanLeadSrc, activeFolder]
  )

  const displayedMelismas = useMemo(() => {
    const list = [...melismas]
    if (sortBy === 'quality') {
      const w: Record<BackingRisk, number> = { low: 2, medium: 1, high: 0 }
      list.sort((a, b) => {
        const sa = w[a.backingRisk] * 2 + a.avgClarity + Math.min(a.notes.length, 10) * 0.08
        const sb = w[b.backingRisk] * 2 + b.avgClarity + Math.min(b.notes.length, 10) * 0.08
        return sb - sa
      })
    } else {
      list.sort((a, b) => a.startSec - b.startSec)
    }
    return list
  }, [melismas, sortBy])

  const stopPreview = useCallback(() => {
    srcNodesRef.current.forEach((src) => {
      try {
        src.stop()
      } catch {
        // ignore
      }
      try {
        src.disconnect()
      } catch {
        // ignore
      }
    })
    srcNodesRef.current = []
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

  const decodeAudioFile = async (file: File): Promise<AudioBuffer> => {
    const arrayBuf = await file.arrayBuffer()
    const AudioCtx = getAudioContextConstructor()
    const decodeCtx = new AudioCtx()
    try {
      return await decodeCtx.decodeAudioData(arrayBuf)
    } finally {
      await decodeCtx.close().catch(() => {})
    }
  }

  const handleLeadFile = async (file: File | null) => {
    if (!file) return
    stopPreview()
    setErrorMsg(null)
    setMelismas([])
    setSelectedIds(new Set())
    setSaveBanner(null)
    setHasScanned(false)
    setWideFramesPct(null)
    setSelectedChip(null)
    setDecodingLead(true)

    try {
      const decoded = await decodeAudioFile(file)
      leadBufferRef.current = decoded
      const dur = Number(decoded.duration.toFixed(1))
      const maxDur = Math.max(dur, backingDuration)
      setLeadName(file.name)
      setSongFolderTitle(suggestSongTitle(file.name))
      setLastSavedFolder(null)
      setLeadDuration(dur)
      setLeadStereo(decoded.numberOfChannels >= 2)
      setStereoMode(decoded.numberOfChannels >= 2 || backingStereo ? 'mid_strict' : 'mix')
      setStartSec(0)
      setEndSec(Math.min(maxDur, 120))
    } catch {
      setErrorMsg('No se pudo leer la voz principal. Prueba con WAV, MP3 o FLAC.')
    } finally {
      setDecodingLead(false)
    }
  }

  const handleBackingFile = async (file: File | null) => {
    if (!file) return
    stopPreview()
    setErrorMsg(null)
    setSaveBanner(null)
    setDecodingBacking(true)

    try {
      const decoded = await decodeAudioFile(file)
      backingBufferRef.current = decoded
      const dur = Number(decoded.duration.toFixed(1))
      const maxDur = Math.max(leadDuration, dur)
      setBackingName(file.name)
      setBackingDuration(dur)
      setBackingStereo(decoded.numberOfChannels >= 2)
      if (decoded.numberOfChannels >= 2) setStereoMode('mid_strict')
      if (endSec === 0) setEndSec(Math.min(maxDur, 120))
    } catch {
      setErrorMsg('No se pudo leer la pista de coros. Prueba con WAV, MP3 o FLAC.')
    } finally {
      setDecodingBacking(false)
    }
  }

  const clearBackingFile = () => {
    stopPreview()
    backingBufferRef.current = null
    setBackingName('')
    setBackingDuration(0)
    setBackingStereo(false)
    if (leadDuration > 0 && endSec > leadDuration) setEndSec(leadDuration)
  }

  const handleAnalyze = async () => {
    const leadBuf = leadBufferRef.current
    if (!leadBuf || analyzing) return
    stopPreview()
    setErrorMsg(null)
    setSaveBanner(null)
    setAnalyzing(true)
    setProgressPct(2)
    setProgressLabel('Preparando audio...')
    setSelectedChip(null)
    setSelectedIds(new Set())

    try {
      const result = await analyzeDualStems(leadBuf, backingBufferRef.current, {
        startSec,
        endSec,
        stereoMode,
        dualMode,
        sideThreshold,
        minClarity,
        minNotes,
        onProgress: (pct, label) => {
          setProgressPct(pct)
          if (label) setProgressLabel(label)
        },
      })
      setMelismas(result.melismas)
      setWideFramesPct(result.wideFramesPct)
      setUsedDualResult(result.usedDualStem)
      setHasScanned(true)
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Error analizando los stems.')
    } finally {
      setAnalyzing(false)
      setProgressPct(0)
      setProgressLabel('')
    }
  }

  const playBuffersClip = (mel: ExtractedMelisma, forceMix: boolean) => {
    const leadBuf = leadBufferRef.current
    const backBuf = backingBufferRef.current
    const tag = forceMix ? `mix:${mel.id}` : `orig:${mel.id}`
    if (playingId === tag) {
      stopPreview()
      return
    }
    stopPreview()

    const targets: AudioBuffer[] = []
    if (forceMix || mel.source === 'both') {
      if (leadBuf) targets.push(leadBuf)
      if (backBuf) targets.push(backBuf)
    } else if (mel.source === 'backing' && backBuf) {
      targets.push(backBuf)
    } else if (leadBuf) {
      targets.push(leadBuf)
    }
    if (!targets.length) return

    const ctx = ensurePlayCtx()
    const start = Math.max(0, mel.startSec - 0.08)
    const dur = Math.max(0.25, mel.endSec - mel.startSec + 0.22)
    const when = ctx.currentTime + 0.02
    const activeNodes: AudioBufferSourceNode[] = []
    let remaining = 0

    targets.forEach((buf) => {
      if (start >= buf.duration) return
      const src = ctx.createBufferSource()
      src.buffer = buf
      src.connect(ctx.destination)
      remaining += 1
      src.onended = () => {
        remaining -= 1
        if (remaining <= 0) {
          setPlayingId((curr) => (curr === tag ? null : curr))
        }
      }
      src.start(when, start, Math.min(dur, buf.duration - start))
      activeNodes.push(src)
    })

    if (!activeNodes.length) return
    srcNodesRef.current = activeNodes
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
      const oscs = scheduleWarmNote(
        ctx,
        ctx.destination,
        midiToFreq(midi),
        ctx.currentTime + offset,
        dur,
        0.22
      )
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
    updateMelismaNotes(
      mel.id,
      mel.notes.map((n, idx) => (idx === noteIdx ? n + delta : n))
    )
  }

  const removeNote = (mel: ExtractedMelisma, noteIdx: number) => {
    if (mel.notes.length <= 2) return
    updateMelismaNotes(
      mel.id,
      mel.notes.filter((_n, idx) => idx !== noteIdx)
    )
    setSelectedChip(null)
  }

  const toggleSelectId = (melId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(melId)) next.delete(melId)
      else next.add(melId)
      return next
    })
  }

  const selectAllVisible = () => {
    setSelectedIds(new Set(displayedMelismas.map((m) => m.id)))
  }

  const selectCleanOnly = () => {
    setSelectedIds(
      new Set(displayedMelismas.filter((m) => m.backingRisk === 'low').map((m) => m.id))
    )
  }

  const clearSelection = () => {
    setSelectedIds(new Set())
  }

  const handleSaveSelected = () => {
    const chosen = displayedMelismas.filter((m) => selectedIds.has(m.id))
    if (!chosen.length) return
    const riffs = chosen.map((m) =>
      buildRiffFromMelisma(m, leadName || 'stem', nameDrafts[m.id], activeFolder)
    )
    const added = onSaveRiffs(riffs)
    const skipped = riffs.length - added
    setLastSavedFolder(activeFolder)
    setSelectedIds(new Set())
    if (added === 0) {
      setSaveBanner(`Esos riffs ya estaban guardados en "${activeFolder}".`)
    } else if (skipped > 0) {
      setSaveBanner(
        `${added} ${added === 1 ? 'riff guardado' : 'riffs guardados'} en "${activeFolder}" (${skipped} ya estaban).`
      )
    } else {
      setSaveBanner(
        `${added} ${added === 1 ? 'riff guardado' : 'riffs guardados'} en "${activeFolder}".`
      )
    }
  }

  const handleSendToGym = (mel: ExtractedMelisma, keepOriginalKey: boolean) => {
    stopPreview()
    const riff = buildRiffFromMelisma(mel, leadName || 'stem', nameDrafts[mel.id], activeFolder)
    onUseRiff(riff, keepOriginalKey)
  }

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
      <aside className="xl:col-span-4 space-y-5">
        <div className="glass-panel rounded-2xl p-5 space-y-4">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-white flex items-center gap-2">
              <Scissors className="w-4 h-4 text-violet-300" />
              <span>Extraer melismas</span>
            </h2>
            <p className="text-xs text-zinc-400 leading-relaxed">
              Sube <span className="text-zinc-200 font-mono">lead_vocals</span> y, si un melisma se repartió con los coros, suma también <span className="text-zinc-200 font-mono">backing_vocals</span>. Todo corre en tu navegador.
            </p>
          </div>

          <div className="space-y-2.5">
            <label className="block rounded-xl border border-dashed border-violet-400/35 bg-violet-500/[0.06] hover:bg-violet-500/[0.11] p-3.5 text-center cursor-pointer transition">
              <input
                type="file"
                accept="audio/*,.wav,.mp3,.flac,.m4a"
                onChange={(e) => void handleLeadFile(e.target.files?.[0] ?? null)}
                className="hidden"
              />
              <div className="flex flex-col items-center gap-1.5">
                {decodingLead ? (
                  <Loader2 className="w-4 h-4 animate-spin text-violet-300" />
                ) : (
                  <Upload className="w-4 h-4 text-violet-300" />
                )}
                <div className="text-[11px] font-medium text-white truncate max-w-full">
                  {decodingLead
                    ? 'Leyendo voz principal...'
                    : leadName || '1. Voz principal (lead_vocals)'}
                </div>
                {leadDuration > 0 && (
                  <div className="text-[10px] font-mono text-zinc-400">
                    {formatTimeMMSS(leadDuration)} · {leadStereo ? 'Estéreo' : 'Mono'}
                  </div>
                )}
              </div>
            </label>

            <div className="relative">
              <label className="block rounded-xl border border-dashed border-fuchsia-400/30 bg-fuchsia-500/[0.04] hover:bg-fuchsia-500/[0.09] p-3 text-center cursor-pointer transition">
                <input
                  type="file"
                  accept="audio/*,.wav,.mp3,.flac,.m4a"
                  onChange={(e) => void handleBackingFile(e.target.files?.[0] ?? null)}
                  className="hidden"
                />
                <div className="flex flex-col items-center gap-1">
                  {decodingBacking ? (
                    <Loader2 className="w-4 h-4 animate-spin text-fuchsia-300" />
                  ) : (
                    <Layers className="w-4 h-4 text-fuchsia-300" />
                  )}
                  <div className="text-[11px] font-medium text-zinc-100 truncate max-w-full px-5">
                    {decodingBacking
                      ? 'Leyendo coros...'
                      : backingName || '2. Coros / armonías (opcional)'}
                  </div>
                  {backingDuration > 0 && (
                    <div className="text-[10px] font-mono text-zinc-400">
                      {formatTimeMMSS(backingDuration)} · {backingStereo ? 'Estéreo' : 'Mono'}
                    </div>
                  )}
                </div>
              </label>
              {hasBacking && (
                <button
                  type="button"
                  onClick={clearBackingFile}
                  title="Quitar pista de coros"
                  className="absolute top-2 right-2 p-1 rounded-md bg-black/60 text-zinc-400 hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {leadDuration > 0 && (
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

              {hasBacking && (
                <div className="space-y-1.5">
                  <span className="text-[11px] text-zinc-400">Modo con Lead + Coros</span>
                  <div className="grid grid-cols-3 gap-1">
                    {(
                      [
                        { id: 'smart', label: 'Inteligente' },
                        { id: 'lead_clean', label: 'Restar coros' },
                        { id: 'sum', label: 'Sumar ambos' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setDualMode(opt.id)}
                        className={`px-2 py-1.5 rounded-lg text-[10px] border transition cursor-pointer ${
                          dualMode === opt.id
                            ? 'bg-fuchsia-500/20 border-fuchsia-400/45 text-white'
                            : 'bg-black/35 border-white/[0.08] text-zinc-400 hover:text-white'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  <p className="text-[10px] text-zinc-500 leading-snug">
                    {dualMode === 'smart'
                      ? 'Analiza Lead, Coros y Suma; rescata riffs de coros y une los que se partieron entre ambos.'
                      : dualMode === 'lead_clean'
                        ? 'Solo usa Lead y salta los tramos donde los coros suenan casi igual o más fuerte.'
                        : 'Combina las dos pistas en una sola antes de detectar los runs.'}
                  </p>
                </div>
              )}

              <div className="space-y-1.5">
                <span className="text-[11px] text-zinc-400">Filtro estéreo</span>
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
                    <span className="font-mono text-white">
                      Side máx. {Math.round(sideThreshold * 100)}%
                    </span>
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
                disabled={analyzing || decodingLead || decodingBacking}
                className="w-full py-2.5 px-4 rounded-xl bg-violet-600 hover:bg-violet-500 disabled:opacity-50 text-white text-xs font-medium flex items-center justify-center gap-2 glow-violet transition cursor-pointer"
              >
                {analyzing ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>
                      {progressLabel || 'Analizando...'} {progressPct}%
                    </span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>
                      Detectar melismas ({formatTimeMMSS(endSec - startSec)})
                    </span>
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
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                Guardados ({customRiffs.length})
              </h3>
              <button
                type="button"
                onClick={() => onGoToCustomRiffs()}
                className="text-[11px] text-violet-300 hover:text-violet-200 flex items-center gap-1 cursor-pointer"
              >
                <span>Practicar</span>
                <ArrowRight className="w-3 h-3" />
              </button>
            </div>
            <div className="space-y-3 max-h-72 overflow-y-auto pr-1">
              {groupedSavedRiffs.map(([folder, riffs]) => (
                <div key={folder} className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2 px-1">
                    <button
                      type="button"
                      onClick={() => onGoToCustomRiffs(folder)}
                      className="min-w-0 flex items-center gap-1.5 text-[11px] font-medium text-emerald-200 hover:text-emerald-100 cursor-pointer"
                    >
                      <Folder className="w-3.5 h-3.5 shrink-0 text-emerald-300" />
                      <span className="truncate">{folder}</span>
                      <span className="text-[10px] font-mono text-zinc-400 shrink-0">
                        ({riffs.length})
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const nextName = window.prompt('Nuevo nombre para esta carpeta:', folder)
                        if (nextName && nextName.trim()) {
                          onRenameFolder(folder, nextName.trim())
                        }
                      }}
                      title="Renombrar carpeta"
                      className="p-1 text-zinc-500 hover:text-white rounded-md hover:bg-white/[0.06] cursor-pointer shrink-0"
                    >
                      <Pencil className="w-3 h-3" />
                    </button>
                  </div>
                  <div className="space-y-1 pl-2 border-l border-white/[0.08]">
                    {riffs.map((riff) => (
                      <div
                        key={riff.id}
                        className="rounded-lg bg-black/35 border border-white/[0.07] px-2.5 py-2 flex items-center justify-between gap-2"
                      >
                        <button
                          type="button"
                          onClick={() => onUseRiff(riff, true)}
                          className="min-w-0 text-left flex-1 cursor-pointer"
                        >
                          <div className="text-xs font-medium text-white truncate">{riff.name}</div>
                          <div className="text-[10px] font-mono text-violet-300 truncate">
                            {riff.degrees}
                          </div>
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
              ))}
            </div>
          </div>
        )}
      </aside>

      <div className="xl:col-span-8 glass-panel rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-white">Melismas detectados</h2>
            <p className="text-xs text-zinc-400">
              {hasScanned
                ? `${melismas.length} ${melismas.length === 1 ? 'candidato' : 'candidatos'}${
                    usedDualResult ? ' (Lead + Coros)' : ''
                  }${
                    isStereo && wideFramesPct !== null
                      ? ` · ${wideFramesPct}% energía estéreo`
                      : ''
                  }`
                : 'Carga voz principal (y coros si quieres), elige el tramo y marca todos los que quieras guardar.'}
            </p>
          </div>

          {melismas.length > 0 && (
            <div className="flex items-center gap-1 p-1 rounded-xl bg-black/40 border border-white/[0.08]">
              <button
                type="button"
                onClick={() => setSortBy('time')}
                className={`px-2.5 py-1 rounded-lg text-[11px] cursor-pointer transition ${
                  sortBy === 'time'
                    ? 'bg-violet-500/25 text-white'
                    : 'text-zinc-400 hover:text-white'
                }`}
              >
                Cronológico
              </button>
              <button
                type="button"
                onClick={() => setSortBy('quality')}
                className={`px-2.5 py-1 rounded-lg text-[11px] cursor-pointer transition ${
                  sortBy === 'quality'
                    ? 'bg-violet-500/25 text-white'
                    : 'text-zinc-400 hover:text-white'
                }`}
              >
                Más limpios
              </button>
            </div>
          )}
        </div>

        {melismas.length > 0 && (
          <div className="rounded-xl bg-black/40 border border-white/[0.08] p-3 space-y-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <label className="text-[11px] text-zinc-300 flex items-center gap-1.5 shrink-0">
                <Folder className="w-3.5 h-3.5 text-emerald-300" />
                <span>Carpeta / Canción:</span>
              </label>
              <input
                type="text"
                maxLength={60}
                placeholder="Ej: Beyoncé - Plastic Off The Sofa"
                value={songFolderTitle}
                onChange={(e) => setSongFolderTitle(e.target.value)}
                className="flex-1 min-w-[200px] rounded-lg bg-zinc-950/90 border border-white/[0.12] px-2.5 py-1.5 text-xs text-white placeholder:text-zinc-500 outline-none focus:border-emerald-400"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/[0.06]">
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="text-zinc-400 pr-1">Seleccionar:</span>
                <button
                  type="button"
                  onClick={selectAllVisible}
                  className="px-2 py-1 rounded-md bg-white/[0.06] hover:bg-white/[0.12] text-zinc-200 cursor-pointer"
                >
                  Todos ({displayedMelismas.length})
                </button>
                <button
                  type="button"
                  onClick={selectCleanOnly}
                  className="px-2 py-1 rounded-md bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-200 cursor-pointer"
                >
                  Solo limpios
                </button>
                {selectedIds.size > 0 && (
                  <button
                    type="button"
                    onClick={clearSelection}
                    className="px-2 py-1 rounded-md text-zinc-400 hover:text-white cursor-pointer"
                  >
                    Ninguno
                  </button>
                )}
              </div>

              <button
                type="button"
                disabled={selectedIds.size === 0}
                onClick={handleSaveSelected}
                className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-medium flex items-center gap-1.5 transition cursor-pointer"
              >
                <BookmarkPlus className="w-3.5 h-3.5" />
                <span>Guardar seleccionados ({selectedIds.size})</span>
              </button>
            </div>
          </div>
        )}

        {saveBanner && (
          <div className="rounded-xl bg-emerald-500/12 border border-emerald-400/35 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-emerald-200">
            <span className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{saveBanner}</span>
            </span>
            <button
              type="button"
              onClick={() => onGoToCustomRiffs(lastSavedFolder || undefined)}
              className="px-2.5 py-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-100 font-medium flex items-center gap-1 cursor-pointer"
            >
              <span>Ver carpeta</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {hasScanned && melismas.length === 0 ? (
          <div className="rounded-xl bg-black/35 border border-white/[0.07] p-8 text-center space-y-2">
            <Music className="w-6 h-6 text-zinc-500 mx-auto" />
            <p className="text-xs text-zinc-300">No aparecieron runs con estos filtros.</p>
            <p className="text-[11px] text-zinc-500">
              Prueba bajar <span className="text-zinc-300">Claridad mín.</span>, cambiar a{' '}
              <span className="text-zinc-300">Suma L+R</span> o sumar la pista de{' '}
              <span className="text-zinc-300">Coros</span> en modo <span className="text-zinc-300">Inteligente</span>.
            </p>
          </div>
        ) : (
          <div className="space-y-3 max-h-[640px] overflow-y-auto pr-1">
            {displayedMelismas.map((mel) => {
              const origTag = `orig:${mel.id}`
              const mixTag = `mix:${mel.id}`
              const pianoTag = `piano:${mel.id}`
              const isChecked = selectedIds.has(mel.id)
              const alreadySaved = isMelismaSaved(mel)
              const badge =
                mel.backingRisk === 'low'
                  ? {
                      label: 'Limpio',
                      cls: 'bg-emerald-500/15 border-emerald-400/35 text-emerald-300',
                    }
                  : mel.backingRisk === 'medium'
                    ? {
                        label: 'Parcial',
                        cls: 'bg-amber-500/15 border-amber-400/35 text-amber-200',
                      }
                    : {
                        label: 'Posibles coros',
                        cls: 'bg-rose-500/15 border-rose-400/35 text-rose-200',
                      }

              const activeIdx = selectedChip?.melismaId === mel.id ? selectedChip.noteIdx : null

              return (
                <div
                  key={mel.id}
                  className={`glass-card rounded-xl p-4 space-y-3 border transition ${
                    isChecked ? 'border-emerald-400/55 bg-emerald-500/[0.06]' : 'border-white/[0.08]'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => toggleSelectId(mel.id)}
                        title={isChecked ? 'Quitar selección' : 'Seleccionar para guardar'}
                        className={`w-5 h-5 rounded-md border flex items-center justify-center transition cursor-pointer shrink-0 ${
                          isChecked
                            ? 'bg-emerald-500 border-emerald-300 text-zinc-950'
                            : 'bg-black/45 border-white/25 hover:border-emerald-300/70'
                        }`}
                      >
                        {isChecked && <Check className="w-3.5 h-3.5 stroke-[3]" />}
                      </button>

                      <span className="px-2 py-0.5 rounded-md bg-black/50 border border-white/[0.08] font-mono text-white">
                        {formatTimeMMSS(mel.startSec)} – {formatTimeMMSS(mel.endSec)}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-medium border ${sourceBadgeClass(
                          mel.source
                        )}`}
                      >
                        {getSourceLabel(mel.source)}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-medium border flex items-center gap-1 ${badge.cls}`}
                      >
                        {mel.backingRisk === 'low' ? (
                          <CheckCircle2 className="w-3 h-3" />
                        ) : (
                          <AlertCircle className="w-3 h-3" />
                        )}
                        {badge.label} · {Math.round(mel.avgClarity * 100)}%
                      </span>
                      {alreadySaved && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-500/15 border border-emerald-400/35 text-emerald-200 flex items-center gap-1">
                          <Check className="w-3 h-3" /> Guardado
                        </span>
                      )}
                      <span className="text-[11px] font-mono text-zinc-400">
                        ~{mel.estimatedBpm} BPM · {mel.notes.length} notas
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => playBuffersClip(mel, false)}
                        className="px-2.5 py-1 rounded-lg bg-black/45 hover:bg-white/[0.08] border border-white/[0.1] text-[11px] text-zinc-200 flex items-center gap-1 cursor-pointer"
                      >
                        {playingId === origTag ? (
                          <Square className="w-3 h-3 text-rose-300" />
                        ) : (
                          <Play className="w-3 h-3 text-emerald-300" />
                        )}
                        <span>Original</span>
                      </button>
                      {hasBacking && mel.source !== 'both' && (
                        <button
                          type="button"
                          onClick={() => playBuffersClip(mel, true)}
                          title="Escuchar voz principal y coros juntos"
                          className="px-2.5 py-1 rounded-lg bg-black/45 hover:bg-white/[0.08] border border-white/[0.1] text-[11px] text-zinc-200 flex items-center gap-1 cursor-pointer"
                        >
                          {playingId === mixTag ? (
                            <Square className="w-3 h-3 text-rose-300" />
                          ) : (
                            <Play className="w-3 h-3 text-sky-300" />
                          )}
                          <span>Mezcla</span>
                        </button>
                      )}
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
                      placeholder={`${activeFolder} · ${formatTimeMMSS(mel.startSec)} (${getSourceLabel(
                        mel.source
                      )})`}
                      value={nameDrafts[mel.id] ?? ''}
                      onChange={(e) =>
                        setNameDrafts((prev) => ({ ...prev, [mel.id]: e.target.value }))
                      }
                      className="flex-1 min-w-[160px] rounded-lg bg-zinc-950/90 border border-white/[0.1] px-2.5 py-1.5 text-[11px] text-white placeholder:text-zinc-500 outline-none focus:border-violet-400"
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
