import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Play,
  Pause,
  Square,
  Download,
  Link2,
  Check,
  Music,
  Wind,
  Flame,
  RotateCcw,
  SkipForward,
  Loader2,
  Trash2,
  Trophy,
  Mic,
  MicOff,
  Volume2,
  VolumeX,
  SlidersHorizontal,
  Scissors,
  Folder,
  Pencil,
} from 'lucide-react'
import {
  VOCAL_PATTERNS,
  RANGE_PRESETS,
  WARMUP_STEPS,
  buildExerciseSequence,
  buildShareUrl,
  exportExerciseMp3,
  midiToFreq,
  midiToNote,
  parseGymParams,
  scheduleClickTick,
  scheduleWarmNote,
  type ExercisePhrase,
  type PatternCategory,
  type PlayDirection,
  type PlayMode,
  type Subdivision,
  type VocalPattern,
} from '../utils/vocalGymPatterns'
import { startMicPitchMonitor, type PitchReading } from '../utils/pitchDetector'
import { BreathInsightsCard } from './BreathInsightsCard'
import { RangeInsightsCard } from './RangeInsightsCard'
import { ScaleRangeTest } from './ScaleRangeTest'
import {
  RANGE_HISTORY_KEY,
  RANGE_PREFS_KEY,
  appendRangeHistory,
  calibrateAmbientNoise,
  evaluateBreathStability,
  loadRangeHistory,
  loadRangePreferences,
  startBreathRmsMonitor,
  type BreathContext,
  type BreathRecord,
  type BreathSound,
  type RangeHistoryEntry,
  type RangePreferences,
} from '../utils/vocalInsights'
import { MelismaExtractorPanel } from './MelismaExtractorPanel'
import { getRiffFolder, getRiffSignature, getSourceLabel, type SavedCustomRiff } from '../utils/melismaExtractor'

interface SavedRange {
  low: number
  high: number
}

interface RoundResult {
  roundNumber: number
  rootName: string
  notes: number[]
  outcomes: ('ok' | 'bad' | 'miss')[]
  correct: number
  wrong: number
  total: number
  percent: number
}

interface NoteBucket {
  hits: number
  total: number
}

const RANGE_STORAGE_KEY = 'auralis_vocal_gym_range_v1'
const BREATH_STORAGE_KEY = 'auralis_vocal_gym_breath_v1'
const CUSTOM_RIFFS_STORAGE_KEY = 'auralis_vocal_gym_custom_riffs_v1'
const HOLD_TO_LOCK_MS = 750
const TUNE_TOLERANCE_CENTS = 45
const LISTEN_NOTE_GAIN = 0.24

const CATEGORY_TABS: { id: PatternCategory; label: string }[] = [
  { id: 'all', label: 'Todos' },
  { id: 'custom', label: 'Mis riffs' },
  { id: 'rnb', label: 'R&B & Soul' },
  { id: 'pop_gospel', label: 'Pop & Gospel' },
  { id: 'tecnica', label: 'Técnica' },
]

const NOTE_OPTIONS = Array.from({ length: 49 }, (_, i) => 36 + i)
const WHITE_SEMITONES = new Set([0, 2, 4, 5, 7, 9, 11])

function loadSavedRange(): SavedRange | null {
  try {
    const raw = localStorage.getItem(RANGE_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<SavedRange>
    if (
      typeof parsed.low === 'number' &&
      typeof parsed.high === 'number' &&
      parsed.low >= 36 &&
      parsed.high <= 84 &&
      parsed.high > parsed.low
    ) {
      return { low: parsed.low, high: parsed.high }
    }
  } catch {
    return null
  }
  return null
}

function loadBreathRecords(): BreathRecord[] {
  try {
    const raw = localStorage.getItem(BREATH_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.slice(0, 10) : []
  } catch {
    return []
  }
}

function loadCustomRiffs(): SavedCustomRiff[] {
  try {
    const raw = localStorage.getItem(CUSTOM_RIFFS_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.slice(0, 100) : []
  } catch {
    return []
  }
}

function riffToVocalPattern(riff: SavedCustomRiff): VocalPattern {
  const originTag = riff.origin ? ` · ${getSourceLabel(riff.origin)}` : ''
  const folderName = getRiffFolder(riff)
  return {
    id: riff.id,
    name: riff.name,
    category: 'custom',
    difficulty: 'Intermedio',
    description: `${folderName}${originTag} (${riff.clarityPct}% claridad)`,
    degrees: riff.degrees,
    offsets: riff.offsets,
  }
}

function formatTimer(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  const mm = Math.floor(s / 60)
  const ss = s % 60
  return `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`
}

export function VocalGym() {
  const initialUrl = useMemo(() => parseGymParams(), [])
  const [savedRange, setSavedRange] = useState<SavedRange | null>(() => loadSavedRange())
  const [customRiffs, setCustomRiffs] = useState<SavedCustomRiff[]>(() => loadCustomRiffs())

  const [subTab, setSubTab] = useState<'runs' | 'extract' | 'warmup' | 'breath'>('runs')
  const [category, setCategory] = useState<PatternCategory>('all')
  const [selectedFolder, setSelectedFolder] = useState<string | null>(null)
  const [patternId, setPatternId] = useState<string>(initialUrl.patternId || 'pent_menor_rnb')
  const [lowMidi, setLowMidi] = useState<number>(initialUrl.lowMidi ?? savedRange?.low ?? 57)
  const [highMidi, setHighMidi] = useState<number>(initialUrl.highMidi ?? savedRange?.high ?? 76)
  const [bpm, setBpm] = useState<number>(initialUrl.bpm ?? 92)
  const [subdivision, setSubdivision] = useState<Subdivision>(initialUrl.subdivision || '8n')
  const [direction, setDirection] = useState<PlayDirection>(initialUrl.direction || 'up_down')
  const [mode, setMode] = useState<PlayMode>(initialUrl.mode || 'listen_repeat')
  const [guideDuringRepeat, setGuideDuringRepeat] = useState<boolean>(true)
  const [guideRepeatLevel, setGuideRepeatLevel] = useState<number>(0.25)

  const [isPlaying, setIsPlaying] = useState(false)
  const [activeMidi, setActiveMidi] = useState<number | null>(null)
  const [activePhraseIdx, setActivePhraseIdx] = useState<number>(0)
  const [phase, setPhase] = useState<'idle' | 'listen' | 'countin' | 'repeat'>('idle')
  const [countInBeat, setCountInBeat] = useState<number | null>(null)
  const [copiedLink, setCopiedLink] = useState(false)
  const [exportingMp3, setExportingMp3] = useState(false)
  const [roundResults, setRoundResults] = useState<RoundResult[]>([])

  const [warmupIdx, setWarmupIdx] = useState(0)
  const [warmupRunning, setWarmupRunning] = useState(false)
  const [warmupLeft, setWarmupLeft] = useState(WARMUP_STEPS[0].durationSec)

  const [breathRunning, setBreathRunning] = useState(false)
  const [breathElapsed, setBreathElapsed] = useState(0)
  const [breathRecords, setBreathRecords] = useState<BreathRecord[]>(() => loadBreathRecords())
  const [measureBreathMic, setMeasureBreathMic] = useState(false)
  const [breathLiveRms, setBreathLiveRms] = useState(0)
  const [breathMicError, setBreathMicError] = useState<string | null>(null)
  const [breathSound, setBreathSound] = useState<BreathSound>('sss')
  const [breathContext, setBreathContext] = useState<BreathContext>('frio')
  const [calibratingNoise, setCalibratingNoise] = useState(false)
  const [noiseFloor, setNoiseFloor] = useState(0)
  const [rangeHistory, setRangeHistory] = useState<RangeHistoryEntry[]>(() => loadRangeHistory())
  const [rangePrefs, setRangePrefs] = useState<RangePreferences>(() => loadRangePreferences())
  const [rangePickTarget, setRangePickTarget] = useState<'low' | 'high' | null>(null)

  // Detección de afinación y rango por micrófono
  const [micActive, setMicActive] = useState(false)
  const [echoCancel, setEchoCancel] = useState(false)
  const [micReading, setMicReading] = useState<PitchReading | null>(null)
  const [stableMic, setStableMic] = useState<PitchReading | null>(null)
  const [micError, setMicError] = useState<string | null>(null)
  const [rangeMicTarget, setRangeMicTarget] = useState<'low' | 'high' | null>(null)
  const [holdProgress, setHoldProgress] = useState(0)
  const [micSavedMsg, setMicSavedMsg] = useState<string | null>(null)

  const audioCtxRef = useRef<AudioContext | null>(null)
  const sessionGainRef = useRef<GainNode | null>(null)
  const listenGainRef = useRef<GainNode | null>(null)
  const repeatGuideGainRef = useRef<GainNode | null>(null)
  const activeSourcesRef = useRef<OscillatorNode[]>([])
  const runIdRef = useRef(0)
  const timersRef = useRef<number[]>([])
  const playingRef = useRef(false)
  const phaseRef = useRef<'idle' | 'listen' | 'countin' | 'repeat'>('idle')
  const breathStartRef = useRef(0)
  const breathRafRef = useRef<number | null>(null)
  const breathRunningRef = useRef(false)
  const breathMicCleanupRef = useRef<(() => void) | null>(null)
  const breathRmsSamplesRef = useRef<number[]>([])

  const micCleanupRef = useRef<(() => void) | null>(null)
  const micActiveRef = useRef(false)
  const echoCancelRef = useRef(false)
  const guideDuringRepeatRef = useRef(true)
  const guideRepeatLevelRef = useRef(0.25)
  const rangeMicTargetRef = useRef<'low' | 'high' | null>(null)
  const lowMidiRef = useRef(lowMidi)
  const highMidiRef = useRef(highMidi)
  const micHoldRef = useRef<{ midi: number | null; sinceMs: number; lastSeenMs: number }>({
    midi: null,
    sinceMs: 0,
    lastSeenMs: 0,
  })
  const smoothBufRef = useRef<{ midi: number; reading: PitchReading; atMs: number }[]>([])
  const activeNoteSlotRef = useRef<{
    phraseIdx: number
    noteIdx: number
    targetMidi: number
    prevMidi: number | null
    startMs: number
  } | null>(null)
  const roundBucketsRef = useRef<Record<number, NoteBucket[]>>({})
  const roundHadMicRef = useRef<Record<number, boolean>>({})

  useEffect(() => {
    rangeMicTargetRef.current = rangeMicTarget
  }, [rangeMicTarget])

  useEffect(() => {
    lowMidiRef.current = lowMidi
    highMidiRef.current = highMidi
  }, [lowMidi, highMidi])

  useEffect(() => {
    micActiveRef.current = micActive
  }, [micActive])

  useEffect(() => {
    echoCancelRef.current = echoCancel
  }, [echoCancel])

  useEffect(() => {
    guideDuringRepeatRef.current = guideDuringRepeat
    if (repeatGuideGainRef.current && audioCtxRef.current) {
      const target = guideDuringRepeat ? guideRepeatLevelRef.current : 0
      repeatGuideGainRef.current.gain.setTargetAtTime(target, audioCtxRef.current.currentTime, 0.02)
    }
  }, [guideDuringRepeat])

  useEffect(() => {
    guideRepeatLevelRef.current = guideRepeatLevel
    if (repeatGuideGainRef.current && audioCtxRef.current && guideDuringRepeatRef.current) {
      repeatGuideGainRef.current.gain.setTargetAtTime(
        guideRepeatLevel,
        audioCtxRef.current.currentTime,
        0.02
      )
    }
  }, [guideRepeatLevel])

  const setTrackedPhase = useCallback((next: 'idle' | 'listen' | 'countin' | 'repeat') => {
    phaseRef.current = next
    setPhase(next)
  }, [])

  const setTrackedActiveMidi = useCallback((next: number | null) => {
    setActiveMidi(next)
  }, [])

  const persistRange = useCallback((nextLow: number, nextHigh: number) => {
    const safeLow = Math.max(36, Math.min(83, nextLow))
    const safeHigh = Math.max(safeLow + 1, Math.min(84, nextHigh))
    setLowMidi(safeLow)
    setHighMidi(safeHigh)
    const next = { low: safeLow, high: safeHigh }
    setSavedRange(next)
    try {
      localStorage.setItem(RANGE_STORAGE_KEY, JSON.stringify(next))
    } catch {
      // ignore
    }
    setRangeHistory((prev) => {
      const updated = appendRangeHistory(prev, safeLow, safeHigh)
      try {
        localStorage.setItem(RANGE_HISTORY_KEY, JSON.stringify(updated))
      } catch {
        // ignore
      }
      return updated
    })
    return next
  }, [])

  const finalizeRound = useCallback((phraseIdx: number, phrase: ExercisePhrase) => {
    activeNoteSlotRef.current = null
    if (!roundHadMicRef.current[phraseIdx]) return

    const buckets = roundBucketsRef.current[phraseIdx] || []
    const outcomes: ('ok' | 'bad' | 'miss')[] = phrase.notes.map((_midi, nIdx) => {
      const b = buckets[nIdx]
      if (!b || b.total === 0) return 'miss'
      if (b.total <= 2) return b.hits >= 1 ? 'ok' : 'bad'
      return b.hits / b.total >= 0.45 ? 'ok' : 'bad'
    })

    const correct = outcomes.filter((o) => o === 'ok').length
    const total = phrase.notes.length
    const wrong = total - correct
    const percent = total > 0 ? Math.round((correct / total) * 100) : 0

    setRoundResults((prev) => {
      const next: RoundResult = {
        roundNumber: phraseIdx + 1,
        rootName: phrase.rootName,
        notes: phrase.notes,
        outcomes,
        correct,
        wrong,
        total,
        percent,
      }
      return [...prev, next]
    })
  }, [])

  const stopMic = useCallback(() => {
    if (micCleanupRef.current) {
      micCleanupRef.current()
      micCleanupRef.current = null
    }
    micActiveRef.current = false
    setMicActive(false)
    setMicReading(null)
    setStableMic(null)
    smoothBufRef.current = []
    setRangeMicTarget(null)
    rangeMicTargetRef.current = null
    micHoldRef.current = { midi: null, sinceMs: 0, lastSeenMs: 0 }
    setHoldProgress(0)
  }, [])

  const startMic = useCallback(
    async (overrideEcho?: boolean) => {
      if (micCleanupRef.current) return true
      setMicError(null)
      const useEcho = overrideEcho ?? echoCancelRef.current
      let failed = false
      const cleanup = await startMicPitchMonitor({
        echoCancellation: useEcho,
        onError: (msg) => {
          failed = true
          setMicError(msg)
          micActiveRef.current = false
          setMicActive(false)
          setRangeMicTarget(null)
          rangeMicTargetRef.current = null
        },
        onPitch: (reading) => {
          const now = performance.now()
          setMicReading(reading)

          const fresh = smoothBufRef.current.filter((item) => now - item.atMs <= 240)
          if (reading && reading.clarity >= 0.7 && reading.roundedMidi >= 36 && reading.roundedMidi <= 84) {
            fresh.push({ midi: reading.midi, reading, atMs: now })
            if (fresh.length > 5) fresh.splice(0, fresh.length - 5)
          }
          smoothBufRef.current = fresh
          if (fresh.length > 0) {
            const sorted = [...fresh].sort((a, b) => a.midi - b.midi)
            setStableMic(sorted[Math.floor(sorted.length / 2)].reading)
          } else {
            setStableMic(null)
          }

          // Registro de aciertos/errores por nota durante el turno de canto
          const slot = activeNoteSlotRef.current
          if (playingRef.current && phaseRef.current === 'repeat' && slot) {
            roundHadMicRef.current[slot.phraseIdx] = true
            if (reading && reading.clarity >= 0.68 && reading.roundedMidi >= 36 && reading.roundedMidi <= 84) {
              const withinLagGrace = now - slot.startMs < 75
              const matchesPrev =
                slot.prevMidi !== null &&
                slot.prevMidi !== slot.targetMidi &&
                Math.abs((reading.midi - slot.prevMidi) * 100) <= TUNE_TOLERANCE_CENTS + 5
              if (!(withinLagGrace && matchesPrev)) {
                const buckets = roundBucketsRef.current[slot.phraseIdx]
                if (buckets && buckets[slot.noteIdx]) {
                  buckets[slot.noteIdx].total += 1
                  const diffCents = Math.abs((reading.midi - slot.targetMidi) * 100)
                  if (diffCents <= TUNE_TOLERANCE_CENTS) {
                    buckets[slot.noteIdx].hits += 1
                  }
                }
              }
            }
          }

          const target = rangeMicTargetRef.current
          if (!target) return

          if (!reading || reading.clarity < 0.65 || reading.roundedMidi < 36 || reading.roundedMidi > 84) {
            if (micHoldRef.current.midi !== null && now - micHoldRef.current.lastSeenMs > 220) {
              micHoldRef.current = { midi: null, sinceMs: 0, lastSeenMs: 0 }
              setHoldProgress(0)
            }
            return
          }

          if (micHoldRef.current.midi !== reading.roundedMidi) {
            micHoldRef.current = { midi: reading.roundedMidi, sinceMs: now, lastSeenMs: now }
            setHoldProgress(0)
            return
          }

          micHoldRef.current.lastSeenMs = now
          const elapsed = now - micHoldRef.current.sinceMs
          const prog = Math.min(1, elapsed / HOLD_TO_LOCK_MS)
          setHoldProgress(prog)

          if (elapsed >= HOLD_TO_LOCK_MS) {
            const detected = reading.roundedMidi
            if (target === 'low') {
              const nextHigh = detected >= highMidiRef.current - 3 ? Math.min(84, detected + 7) : highMidiRef.current
              const saved = persistRange(detected, nextHigh)
              setMicSavedMsg(`Nota grave guardada: ${midiToNote(saved.low)}`)
            } else {
              const nextLow = detected <= lowMidiRef.current + 3 ? Math.max(36, detected - 7) : lowMidiRef.current
              const saved = persistRange(nextLow, detected)
              setMicSavedMsg(`Nota aguda guardada: ${midiToNote(saved.high)}`)
            }
            rangeMicTargetRef.current = null
            setRangeMicTarget(null)
            micHoldRef.current = { midi: null, sinceMs: 0, lastSeenMs: 0 }
            setHoldProgress(0)
            window.setTimeout(() => setMicSavedMsg(null), 3500)
          }
        },
      })

      if (failed) return false
      micCleanupRef.current = cleanup
      micActiveRef.current = true
      setMicActive(true)
      return true
    },
    [persistRange]
  )

  const toggleMic = useCallback(() => {
    if (micActive) {
      stopMic()
    } else {
      void startMic()
    }
  }, [micActive, stopMic, startMic])

  const toggleEchoCancel = useCallback(async () => {
    const next = !echoCancelRef.current
    echoCancelRef.current = next
    setEchoCancel(next)
    if (micActiveRef.current) {
      stopMic()
      await startMic(next)
    }
  }, [stopMic, startMic])

  const toggleRangeMicDetect = useCallback(
    async (target: 'low' | 'high') => {
      if (rangeMicTarget === target) {
        setRangeMicTarget(null)
        rangeMicTargetRef.current = null
        micHoldRef.current = { midi: null, sinceMs: 0, lastSeenMs: 0 }
        setHoldProgress(0)
        return
      }
      setRangePickTarget(null)
      setMicSavedMsg(null)
      const ok = await startMic()
      if (!ok) return
      micHoldRef.current = { midi: null, sinceMs: 0, lastSeenMs: 0 }
      setHoldProgress(0)
      rangeMicTargetRef.current = target
      setRangeMicTarget(target)
    },
    [rangeMicTarget, startMic]
  )

  const ensureAudioCtx = useCallback((): AudioContext => {
    if (!audioCtxRef.current) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
      audioCtxRef.current = new AudioCtx()
    }
    if (audioCtxRef.current.state === 'suspended') {
      void audioCtxRef.current.resume()
    }
    return audioCtxRef.current
  }, [])

  const clearScheduledTimers = useCallback(() => {
    timersRef.current.forEach((id) => window.clearTimeout(id))
    timersRef.current = []
  }, [])

  const killAudioSession = useCallback(() => {
    const ctx = audioCtxRef.current
    const gain = sessionGainRef.current
    if (gain) {
      try {
        if (ctx) {
          gain.gain.cancelScheduledValues(ctx.currentTime)
          gain.gain.setValueAtTime(0, ctx.currentTime)
        }
        gain.disconnect()
      } catch {
        // ignore
      }
      sessionGainRef.current = null
    }
    if (listenGainRef.current) {
      try {
        listenGainRef.current.disconnect()
      } catch {
        // ignore
      }
      listenGainRef.current = null
    }
    if (repeatGuideGainRef.current) {
      try {
        repeatGuideGainRef.current.disconnect()
      } catch {
        // ignore
      }
      repeatGuideGainRef.current = null
    }

    const sources = activeSourcesRef.current
    activeSourcesRef.current = []
    sources.forEach((osc) => {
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
  }, [])

  const stopSequence = useCallback(() => {
    runIdRef.current += 1
    playingRef.current = false
    clearScheduledTimers()
    killAudioSession()
    activeNoteSlotRef.current = null
    setIsPlaying(false)
    setActiveMidi(null)
    setTrackedPhase('idle')
    setCountInBeat(null)
  }, [clearScheduledTimers, killAudioSession, setTrackedPhase])

  useEffect(() => {
    return () => {
      runIdRef.current += 1
      playingRef.current = false
      clearScheduledTimers()
      killAudioSession()
      stopMic()
      if (breathRafRef.current !== null) cancelAnimationFrame(breathRafRef.current)
      if (breathMicCleanupRef.current) {
        breathMicCleanupRef.current()
        breathMicCleanupRef.current = null
      }
      if (audioCtxRef.current) {
        void audioCtxRef.current.close().catch(() => {})
        audioCtxRef.current = null
      }
    }
  }, [clearScheduledTimers, killAudioSession, stopMic])

  const switchSubTab = (next: 'runs' | 'extract' | 'warmup' | 'breath') => {
    if (next !== 'runs') stopSequence()
    if (next !== subTab && micActive) stopMic()
    if (next !== 'breath' && breathMicCleanupRef.current) {
      breathMicCleanupRef.current()
      breathMicCleanupRef.current = null
      setBreathLiveRms(0)
    }
    setSubTab(next)
  }

  const allPatterns = useMemo(
    () => [...customRiffs.map(riffToVocalPattern), ...VOCAL_PATTERNS],
    [customRiffs]
  )

  const customFolders = useMemo(() => {
    const map = new Map<string, number>()
    for (const r of customRiffs) {
      const name = getRiffFolder(r)
      map.set(name, (map.get(name) || 0) + 1)
    }
    return Array.from(map.entries()).map(([name, count]) => ({ name, count }))
  }, [customRiffs])

  const handleSaveExtractedRiffs = useCallback(
    (riffs: SavedCustomRiff[]): number => {
      const existingSigs = new Set(customRiffs.map((r) => getRiffSignature(r)))
      const uniqueNew: SavedCustomRiff[] = []
      for (const r of riffs) {
        const sig = getRiffSignature(r)
        if (!existingSigs.has(sig)) {
          existingSigs.add(sig)
          uniqueNew.push(r)
        }
      }
      if (!uniqueNew.length) return 0
      const next = [...uniqueNew, ...customRiffs].slice(0, 100)
      setCustomRiffs(next)
      try {
        localStorage.setItem(CUSTOM_RIFFS_STORAGE_KEY, JSON.stringify(next))
      } catch {
        // ignore
      }
      return uniqueNew.length
    },
    [customRiffs]
  )

  const handleRenameFolder = useCallback(
    (oldName: string, newName: string) => {
      const trimmed = newName.trim().slice(0, 60)
      if (!trimmed || trimmed === oldName) return
      const next = customRiffs.map((r) =>
        getRiffFolder(r) === oldName ? { ...r, songTitle: trimmed } : r
      )
      setCustomRiffs(next)
      try {
        localStorage.setItem(CUSTOM_RIFFS_STORAGE_KEY, JSON.stringify(next))
      } catch {
        // ignore
      }
      if (selectedFolder === oldName) setSelectedFolder(trimmed)
    },
    [customRiffs, selectedFolder]
  )

  const handleDeleteFolder = useCallback(
    (folderName: string) => {
      if (!window.confirm(`¿Eliminar la carpeta "${folderName}" y todos sus riffs guardados?`)) return
      const next = customRiffs.filter((r) => getRiffFolder(r) !== folderName)
      setCustomRiffs(next)
      try {
        localStorage.setItem(CUSTOM_RIFFS_STORAGE_KEY, JSON.stringify(next))
      } catch {
        // ignore
      }
      if (selectedFolder === folderName) setSelectedFolder(null)
      if (!next.some((r) => r.id === patternId) && !VOCAL_PATTERNS.some((p) => p.id === patternId)) {
        setPatternId('pent_menor_rnb')
      }
    },
    [customRiffs, selectedFolder, patternId]
  )

  const handleGoToCustomRiffs = useCallback(
    (folder?: string) => {
      setCategory('custom')
      if (folder) {
        setSelectedFolder(folder)
        const firstInFolder = customRiffs.find((r) => getRiffFolder(r) === folder)
        if (firstInFolder) setPatternId(firstInFolder.id)
      } else {
        setSelectedFolder(null)
        if (customRiffs.length > 0 && !customRiffs.some((r) => r.id === patternId)) {
          setPatternId(customRiffs[0].id)
        }
      }
      stopSequence()
      if (micActive) stopMic()
      setSubTab('runs')
    },
    [customRiffs, patternId, stopSequence, micActive, stopMic]
  )

  const handleUseExtractedRiff = useCallback(
    (riff: SavedCustomRiff, keepOriginalKey: boolean) => {
      const sig = getRiffSignature(riff)
      const existing = customRiffs.find((r) => r.id === riff.id || getRiffSignature(r) === sig)
      const targetId = existing ? existing.id : riff.id
      if (!existing) {
        const next = [riff, ...customRiffs].slice(0, 100)
        setCustomRiffs(next)
        try {
          localStorage.setItem(CUSTOM_RIFFS_STORAGE_KEY, JSON.stringify(next))
        } catch {
          // ignore
        }
      }
      setCategory('custom')
      setSelectedFolder(getRiffFolder(riff))
      setPatternId(targetId)
      setBpm(Math.max(50, Math.min(180, Math.round(riff.estimatedBpm / 2) * 2)))
      setSubdivision('8n')
      setMode('listen_repeat')
      if (keepOriginalKey) {
        const minN = Math.max(36, Math.min(...riff.notes))
        const maxN = Math.min(84, Math.max(...riff.notes))
        setLowMidi(minN)
        setHighMidi(Math.max(minN + 1, maxN))
        setDirection('up')
      } else if (savedRange) {
        setLowMidi(savedRange.low)
        setHighMidi(savedRange.high)
        setDirection('up_down')
      }
      stopSequence()
      if (micActive) stopMic()
      setSubTab('runs')
    },
    [customRiffs, savedRange, stopSequence, micActive, stopMic]
  )

  const handleDeleteCustomRiff = useCallback(
    (riffId: string) => {
      const next = customRiffs.filter((r) => r.id !== riffId)
      setCustomRiffs(next)
      try {
        localStorage.setItem(CUSTOM_RIFFS_STORAGE_KEY, JSON.stringify(next))
      } catch {
        // ignore
      }
      if (selectedFolder && !next.some((r) => getRiffFolder(r) === selectedFolder)) {
        setSelectedFolder(null)
      }
      setPatternId((curr) => (curr === riffId ? 'pent_menor_rnb' : curr))
    },
    [customRiffs, selectedFolder]
  )

  const filteredPatterns = useMemo(() => {
    if (category === 'all') return allPatterns
    if (category === 'custom' && selectedFolder) {
      const idsInFolder = new Set(
        customRiffs.filter((r) => getRiffFolder(r) === selectedFolder).map((r) => r.id)
      )
      return allPatterns.filter((p) => idsInFolder.has(p.id))
    }
    return allPatterns.filter((p) => p.category === category)
  }, [category, allPatterns, selectedFolder, customRiffs])

  const selectedPattern = useMemo(
    () => allPatterns.find((p) => p.id === patternId) || VOCAL_PATTERNS[0],
    [patternId, allPatterns]
  )

  const { phrases, warning: rangeWarning } = useMemo(
    () => buildExerciseSequence(selectedPattern, lowMidi, highMidi, direction),
    [selectedPattern, lowMidi, highMidi, direction]
  )

  const currentPhrase = phrases[Math.min(activePhraseIdx, Math.max(0, phrases.length - 1))] || phrases[0]

  const startSequence = useCallback(() => {
    if (!phrases.length) return
    stopSequence()

    const ctx = ensureAudioCtx()
    const sessionGain = ctx.createGain()
    sessionGain.gain.setValueAtTime(1, ctx.currentTime)
    sessionGain.connect(ctx.destination)
    sessionGainRef.current = sessionGain

    const listenGain = ctx.createGain()
    listenGain.gain.setValueAtTime(1, ctx.currentTime)
    listenGain.connect(sessionGain)
    listenGainRef.current = listenGain

    const repeatGuideGain = ctx.createGain()
    repeatGuideGain.gain.setValueAtTime(
      guideDuringRepeatRef.current ? guideRepeatLevelRef.current : 0,
      ctx.currentTime
    )
    repeatGuideGain.connect(sessionGain)
    repeatGuideGainRef.current = repeatGuideGain

    const runId = runIdRef.current
    const isCurrentRun = () => playingRef.current && runIdRef.current === runId

    const stepSec = (60 / bpm) * (subdivision === '16n' ? 0.25 : 0.5)
    const beatSec = 60 / bpm
    const gapBetweenPhrases = mode === 'listen_repeat' ? beatSec : Math.max(0.45, stepSec * 2)

    roundBucketsRef.current = {}
    roundHadMicRef.current = {}
    setRoundResults([])

    playingRef.current = true
    setIsPlaying(true)
    setActivePhraseIdx(0)
    setTrackedPhase(mode === 'continuous' ? 'repeat' : 'listen')
    setCountInBeat(null)

    let offsetSec = 0.08
    const baseCtxTime = ctx.currentTime

    phrases.forEach((phrase, pIdx) => {
      const phraseStartMs = Math.max(0, Math.round(offsetSec * 1000))
      timersRef.current.push(
        window.setTimeout(() => {
          if (!isCurrentRun()) return
          setActivePhraseIdx(pIdx)
          setTrackedPhase(mode === 'continuous' ? 'repeat' : 'listen')
          setCountInBeat(null)
          if (mode === 'continuous') {
            roundBucketsRef.current[pIdx] = phrase.notes.map(() => ({ hits: 0, total: 0 }))
            if (micActiveRef.current) roundHadMicRef.current[pIdx] = true
          }
        }, phraseStartMs)
      )

      let phraseDur = 0
      phrase.notes.forEach((midi, nIdx) => {
        const isLast = nIdx === phrase.notes.length - 1
        const noteDur = isLast ? stepSec * 1.85 : stepSec * 0.88
        const adv = isLast ? stepSec * 2 : stepSec
        const noteStartSec = offsetSec
        const prevMidi = nIdx > 0 ? phrase.notes[nIdx - 1] : null

        const noteNodes = scheduleWarmNote(
          ctx,
          listenGain,
          midiToFreq(midi),
          baseCtxTime + noteStartSec,
          noteDur,
          LISTEN_NOTE_GAIN
        )
        activeSourcesRef.current.push(...noteNodes)

        timersRef.current.push(
          window.setTimeout(() => {
            if (!isCurrentRun()) return
            setTrackedActiveMidi(midi)
            if (mode === 'continuous') {
              activeNoteSlotRef.current = {
                phraseIdx: pIdx,
                noteIdx: nIdx,
                targetMidi: midi,
                prevMidi,
                startMs: performance.now(),
              }
            }
          }, Math.max(0, Math.round(noteStartSec * 1000)))
        )

        offsetSec += adv
        phraseDur += adv
      })

      timersRef.current.push(
        window.setTimeout(() => {
          if (!isCurrentRun()) return
          setTrackedActiveMidi(null)
        }, Math.max(0, Math.round(offsetSec * 1000)))
      )

      if (mode === 'listen_repeat') {
        const snappedBeats = Math.max(1, Math.ceil(phraseDur / beatSec - 1e-4))
        const alignPad = Math.max(0, snappedBeats * beatSec - phraseDur)
        const countInStart = offsetSec + alignPad

        for (let beatNum = 1; beatNum <= 3; beatNum++) {
          const tickSec = countInStart + (beatNum - 1) * beatSec
          const tickNode = scheduleClickTick(ctx, sessionGain, baseCtxTime + tickSec, beatNum === 1, {
            freq: 880,
            gain: beatNum === 1 ? 0.17 : 0.14,
          })
          activeSourcesRef.current.push(tickNode)

          timersRef.current.push(
            window.setTimeout(() => {
              if (!isCurrentRun()) return
              activeNoteSlotRef.current = null
              setTrackedPhase('countin')
              setCountInBeat(beatNum)
            }, Math.max(0, Math.round(tickSec * 1000)))
          )
        }

        const repeatStartSec = countInStart + 3 * beatSec
        const downbeatNode = scheduleClickTick(ctx, sessionGain, baseCtxTime + repeatStartSec, true, {
          freq: 1180,
          gain: 0.2,
        })
        activeSourcesRef.current.push(downbeatNode)

        for (let b = 1; b < snappedBeats; b++) {
          const beatNode = scheduleClickTick(ctx, sessionGain, baseCtxTime + repeatStartSec + b * beatSec, false, {
            freq: 680,
            gain: 0.08,
          })
          activeSourcesRef.current.push(beatNode)
        }

        timersRef.current.push(
          window.setTimeout(() => {
            if (!isCurrentRun()) return
            roundBucketsRef.current[pIdx] = phrase.notes.map(() => ({ hits: 0, total: 0 }))
            if (micActiveRef.current) roundHadMicRef.current[pIdx] = true
            setTrackedPhase('repeat')
            setCountInBeat(null)
          }, Math.max(0, Math.round(repeatStartSec * 1000)))
        )

        let repCursor = repeatStartSec
        phrase.notes.forEach((midi, nIdx) => {
          const isLast = nIdx === phrase.notes.length - 1
          const noteDur = isLast ? stepSec * 1.85 : stepSec * 0.88
          const adv = isLast ? stepSec * 2 : stepSec
          const noteStartSec = repCursor
          const prevMidi = nIdx > 0 ? phrase.notes[nIdx - 1] : null

          // En el turno de canto las notas pasan por repeatGuideGain para bajar volumen en vivo
          const noteNodes = scheduleWarmNote(
            ctx,
            repeatGuideGain,
            midiToFreq(midi),
            baseCtxTime + noteStartSec,
            noteDur,
            LISTEN_NOTE_GAIN
          )
          activeSourcesRef.current.push(...noteNodes)

          timersRef.current.push(
            window.setTimeout(() => {
              if (!isCurrentRun()) return
              setTrackedActiveMidi(midi)
              activeNoteSlotRef.current = {
                phraseIdx: pIdx,
                noteIdx: nIdx,
                targetMidi: midi,
                prevMidi,
                startMs: performance.now(),
              }
            }, Math.max(0, Math.round(noteStartSec * 1000)))
          )

          repCursor += adv
        })

        timersRef.current.push(
          window.setTimeout(() => {
            if (!isCurrentRun()) return
            setTrackedActiveMidi(null)
          }, Math.max(0, Math.round(repCursor * 1000)))
        )

        timersRef.current.push(
          window.setTimeout(() => {
            if (!isCurrentRun()) return
            finalizeRound(pIdx, phrase)
          }, Math.max(0, Math.round((repCursor + 0.12) * 1000)))
        )

        offsetSec = repeatStartSec + snappedBeats * beatSec + gapBetweenPhrases
      } else {
        timersRef.current.push(
          window.setTimeout(() => {
            if (!isCurrentRun()) return
            finalizeRound(pIdx, phrase)
          }, Math.max(0, Math.round((offsetSec + 0.12) * 1000)))
        )
        offsetSec += gapBetweenPhrases
      }
    })

    timersRef.current.push(
      window.setTimeout(() => {
        if (!isCurrentRun()) return
        stopSequence()
      }, Math.max(0, Math.round((offsetSec + 0.2) * 1000)))
    )
  }, [phrases, bpm, subdivision, mode, ensureAudioCtx, stopSequence, setTrackedActiveMidi, setTrackedPhase, finalizeRound])

  useEffect(() => {
    if (isPlaying) {
      stopSequence()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [patternId, lowMidi, highMidi, bpm, subdivision, direction, mode])

  const auditionNote = useCallback(
    (midi: number) => {
      const ctx = ensureAudioCtx()
      scheduleWarmNote(ctx, ctx.destination, midiToFreq(midi), ctx.currentTime + 0.01, 0.55, LISTEN_NOTE_GAIN)
      setActiveMidi(midi)
      window.setTimeout(() => {
        setActiveMidi((curr) => (curr === midi && !playingRef.current ? null : curr))
      }, 360)

      if (rangePickTarget === 'low') {
        const nextHigh = midi >= highMidi - 3 ? Math.min(84, midi + 7) : highMidi
        persistRange(midi, nextHigh)
        setRangePickTarget(null)
      } else if (rangePickTarget === 'high') {
        const nextLow = midi <= lowMidi + 3 ? Math.max(36, midi - 7) : lowMidi
        persistRange(nextLow, midi)
        setRangePickTarget(null)
      }
    },
    [ensureAudioCtx, rangePickTarget, lowMidi, highMidi, persistRange]
  )

  const handleSaveCurrentRange = () => {
    if (highMidi <= lowMidi) return
    persistRange(lowMidi, highMidi)
  }

  const handleCopyLink = async () => {
    const shareUrl = buildShareUrl({
      patternId,
      lowMidi,
      highMidi,
      bpm,
      subdivision,
      direction,
      mode,
    })
    try {
      await navigator.clipboard.writeText(shareUrl)
    } catch {
      window.prompt('Copia este enlace del ejercicio:', shareUrl)
    }
    setCopiedLink(true)
    window.setTimeout(() => setCopiedLink(false), 2200)
  }

  const handleExportMp3 = async () => {
    setExportingMp3(true)
    try {
      await exportExerciseMp3({
        pattern: selectedPattern,
        phrases,
        bpm,
        subdivision,
        mode,
        guideDuringRepeat,
        guideRepeatScale: guideRepeatLevel,
      })
    } catch (err) {
      alert(err instanceof Error ? err.message : 'No se pudo exportar el ejercicio en MP3.')
    } finally {
      setExportingMp3(false)
    }
  }

  useEffect(() => {
    if (!warmupRunning) return
    const id = window.setInterval(() => {
      setWarmupLeft((prev) => {
        if (prev <= 1) {
          if (warmupIdx < WARMUP_STEPS.length - 1) {
            const nextIdx = warmupIdx + 1
            setWarmupIdx(nextIdx)
            return WARMUP_STEPS[nextIdx].durationSec
          }
          setWarmupRunning(false)
          return 0
        }
        return prev - 1
      })
    }, 1000)
    return () => window.clearInterval(id)
  }, [warmupRunning, warmupIdx])

  const skipWarmupStep = () => {
    const nextIdx = warmupIdx < WARMUP_STEPS.length - 1 ? warmupIdx + 1 : 0
    setWarmupIdx(nextIdx)
    setWarmupLeft(WARMUP_STEPS[nextIdx].durationSec)
  }

  const resetWarmup = () => {
    setWarmupRunning(false)
    setWarmupIdx(0)
    setWarmupLeft(WARMUP_STEPS[0].durationSec)
  }

  const stopBreathMic = useCallback(() => {
    if (breathMicCleanupRef.current) {
      breathMicCleanupRef.current()
      breathMicCleanupRef.current = null
    }
    setBreathLiveRms(0)
  }, [])

  const handleUpdateRangePrefs = (next: RangePreferences) => {
    setRangePrefs(next)
    try {
      localStorage.setItem(RANGE_PREFS_KEY, JSON.stringify(next))
    } catch {
      // ignore
    }
  }

  const handleCalibrateNoise = async () => {
    if (calibratingNoise || breathRunning) return
    setBreathMicError(null)
    setCalibratingNoise(true)
    try {
      const floor = await calibrateAmbientNoise(1500)
      setNoiseFloor(floor)
    } catch (err) {
      setBreathMicError(err instanceof Error ? err.message : 'No se pudo calibrar el ruido.')
    } finally {
      setCalibratingNoise(false)
    }
  }

  const clearRangeHistory = () => {
    setRangeHistory([])
    try {
      localStorage.removeItem(RANGE_HISTORY_KEY)
    } catch {
      // ignore
    }
  }

  const toggleBreath = () => {
    if (!breathRunning) {
      setBreathMicError(null)
      breathRmsSamplesRef.current = []
      breathStartRef.current = performance.now()
      breathRunningRef.current = true
      setBreathElapsed(0)
      setBreathRunning(true)

      if (measureBreathMic) {
        if (micActiveRef.current) stopMic()
        void startBreathRmsMonitor({
          onLevel: (rms) => {
            if (!breathRunningRef.current) return
            breathRmsSamplesRef.current.push(rms)
            setBreathLiveRms(rms)
          },
          onError: (msg) => {
            setBreathMicError(msg)
            setMeasureBreathMic(false)
          },
        }).then((cleanup) => {
          if (!breathRunningRef.current) {
            cleanup()
            return
          }
          breathMicCleanupRef.current = cleanup
        })
      }

      const tick = () => {
        setBreathElapsed((performance.now() - breathStartRef.current) / 1000)
        breathRafRef.current = requestAnimationFrame(tick)
      }
      breathRafRef.current = requestAnimationFrame(tick)
    } else {
      breathRunningRef.current = false
      if (breathRafRef.current !== null) {
        cancelAnimationFrame(breathRafRef.current)
        breathRafRef.current = null
      }
      const hadMic = measureBreathMic && breathRmsSamplesRef.current.length > 0
      const stability = hadMic ? evaluateBreathStability(breathRmsSamplesRef.current, noiseFloor) : null
      stopBreathMic()

      const finalSec = Number(((performance.now() - breathStartRef.current) / 1000).toFixed(2))
      setBreathElapsed(finalSec)
      setBreathRunning(false)
      if (finalSec >= 1) {
        const entry: BreathRecord = {
          id: `${Date.now()}`,
          seconds: finalSec,
          date: new Date().toLocaleDateString('es-CL', { day: '2-digit', month: 'short' }),
          sound: breathSound,
          context: breathContext,
          ...(stability
            ? {
                stabilityPct: stability.stabilityPct,
                stabilityLabel: stability.stabilityLabel,
                dropouts: stability.dropouts,
                curve: stability.curve,
              }
            : {}),
        }
        setBreathRecords((prev) => {
          const next = [entry, ...prev].slice(0, 10)
          try {
            localStorage.setItem(BREATH_STORAGE_KEY, JSON.stringify(next))
          } catch {
            // ignore
          }
          return next
        })
      }
    }
  }

  const clearBreathHistory = () => {
    setBreathRecords([])
    try {
      localStorage.removeItem(BREATH_STORAGE_KEY)
    } catch {
      // ignore
    }
  }

  const bestBreath = useMemo(
    () => (breathRecords.length ? Math.max(...breathRecords.map((r) => r.seconds)) : 0),
    [breathRecords]
  )

  const avgBreath = useMemo(() => {
    if (!breathRecords.length) return 0
    return breathRecords.reduce((acc, r) => acc + r.seconds, 0) / breathRecords.length
  }, [breathRecords])

  const pianoLayout = useMemo(() => {
    const startMidi = Math.max(36, Math.floor(Math.min(48, lowMidi) / 12) * 12)
    const endMidi = Math.min(84, Math.ceil(Math.max(72, highMidi) / 12) * 12)
    const WHITE_W = 30
    const WHITE_H = 112
    const BLACK_W = 19
    const BLACK_H = 68

    const whiteKeys: { midi: number; x: number }[] = []
    const blackKeys: { midi: number; x: number }[] = []
    let wCount = 0

    for (let m = startMidi; m <= endMidi; m++) {
      if (WHITE_SEMITONES.has(m % 12)) {
        whiteKeys.push({ midi: m, x: wCount * WHITE_W })
        wCount++
      } else {
        const prevWhiteX = Math.max(0, (wCount - 1) * WHITE_W)
        blackKeys.push({ midi: m, x: prevWhiteX + WHITE_W - BLACK_W / 2 })
      }
    }

    return {
      whiteKeys,
      blackKeys,
      totalWidth: wCount * WHITE_W,
      WHITE_W,
      WHITE_H,
      BLACK_W,
      BLACK_H,
    }
  }, [lowMidi, highMidi])

  const activeWarmup = WARMUP_STEPS[warmupIdx]
  const warmupProgress = activeWarmup
    ? ((activeWarmup.durationSec - warmupLeft) / activeWarmup.durationSec) * 100
    : 0

  const showSungDot = micActive && phase !== 'listen' && phase !== 'countin'
  const sungMidi = showSungDot && stableMic ? stableMic.roundedMidi : null
  const tunerOffsetPct = micReading ? Math.max(4, Math.min(96, 50 + (micReading.cents / 50) * 46)) : 50

  const latestRound = roundResults.length ? roundResults[roundResults.length - 1] : null
  const avgRoundPct = useMemo(() => {
    if (!roundResults.length) return 0
    return Math.round(roundResults.reduce((acc, r) => acc + r.percent, 0) / roundResults.length)
  }, [roundResults])

  return (
    <section className="space-y-5">
      <div className="glass-panel rounded-2xl p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <span className="px-2.5 py-0.5 rounded-full text-[10px] font-medium uppercase tracking-wider bg-violet-500/15 border border-violet-400/30 text-violet-300">
              100% navegador · 0 GPU
            </span>
            {savedRange && (
              <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono bg-emerald-500/10 border border-emerald-400/25 text-emerald-300">
                Tu rango: {midiToNote(savedRange.low)}–{midiToNote(savedRange.high)}
              </span>
            )}
          </div>
          <h1 className="text-xl font-semibold text-white">Gimnasio Vocal</h1>
          <p className="text-xs text-zinc-400">
            Entrena runs, melismas, afinación y control de aire sin gastar créditos ni subir archivos al servidor.
          </p>
        </div>

        <nav className="flex items-center gap-1 p-1 rounded-xl bg-black/45 border border-white/[0.07]">
          <button
            type="button"
            onClick={() => switchSubTab('runs')}
            className={`px-3.5 py-2 rounded-lg text-xs font-medium flex items-center gap-1.5 transition cursor-pointer ${
              subTab === 'runs'
                ? 'bg-violet-500/20 text-white border border-violet-400/45'
                : 'text-zinc-400 hover:text-white border border-transparent'
            }`}
          >
            <Music className="w-3.5 h-3.5" />
            <span>Melismas & Runs</span>
          </button>
          <button
            type="button"
            onClick={() => switchSubTab('extract')}
            className={`px-3.5 py-2 rounded-lg text-xs font-medium flex items-center gap-1.5 transition cursor-pointer ${
              subTab === 'extract'
                ? 'bg-violet-500/20 text-white border border-violet-400/45'
                : 'text-zinc-400 hover:text-white border border-transparent'
            }`}
          >
            <Scissors className="w-3.5 h-3.5" />
            <span>Extraer de Stem</span>
          </button>
          <button
            type="button"
            onClick={() => switchSubTab('warmup')}
            className={`px-3.5 py-2 rounded-lg text-xs font-medium flex items-center gap-1.5 transition cursor-pointer ${
              subTab === 'warmup'
                ? 'bg-violet-500/20 text-white border border-violet-400/45'
                : 'text-zinc-400 hover:text-white border border-transparent'
            }`}
          >
            <Flame className="w-3.5 h-3.5" />
            <span>Calentamiento</span>
          </button>
          <button
            type="button"
            onClick={() => switchSubTab('breath')}
            className={`px-3.5 py-2 rounded-lg text-xs font-medium flex items-center gap-1.5 transition cursor-pointer ${
              subTab === 'breath'
                ? 'bg-violet-500/20 text-white border border-violet-400/45'
                : 'text-zinc-400 hover:text-white border border-transparent'
            }`}
          >
            <Wind className="w-3.5 h-3.5" />
            <span>Respiración & Rango</span>
          </button>
        </nav>
      </div>

      {subTab === 'runs' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
          <aside className="xl:col-span-4 glass-panel rounded-2xl p-4 space-y-3">
            <div className="flex flex-wrap gap-1.5">
              {CATEGORY_TABS.map((cat) => {
                const isActive = category === cat.id && (cat.id !== 'custom' || !selectedFolder)
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => {
                      setCategory(cat.id)
                      setSelectedFolder(null)
                    }}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition cursor-pointer ${
                      isActive
                        ? 'bg-violet-500/25 text-white border border-violet-400/45'
                        : 'bg-black/35 text-zinc-400 hover:text-white border border-white/[0.06]'
                    }`}
                  >
                    {cat.id === 'custom' && customRiffs.length > 0
                      ? `${cat.label} (${customRiffs.length})`
                      : cat.label}
                  </button>
                )
              })}
            </div>

            {customFolders.length > 0 && (
              <div className="space-y-1.5 pt-1 border-t border-white/[0.06]">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] uppercase tracking-wider text-zinc-500 flex items-center gap-1">
                    <Folder className="w-3 h-3 text-violet-300" />
                    Carpetas de canciones
                  </span>
                  {selectedFolder && (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          const nextName = window.prompt(
                            'Nuevo título para esta carpeta:',
                            selectedFolder
                          )
                          if (nextName && nextName.trim()) {
                            handleRenameFolder(selectedFolder, nextName.trim())
                          }
                        }}
                        title="Renombrar carpeta"
                        className="p-1 rounded text-zinc-400 hover:text-white hover:bg-white/[0.07] cursor-pointer"
                      >
                        <Pencil className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteFolder(selectedFolder)}
                        title="Eliminar carpeta completa"
                        className="p-1 rounded text-zinc-400 hover:text-rose-300 hover:bg-white/[0.07] cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {customFolders.map((folder) => {
                    const active = category === 'custom' && selectedFolder === folder.name
                    return (
                      <button
                        key={folder.name}
                        type="button"
                        onClick={() => {
                          setCategory('custom')
                          setSelectedFolder(folder.name)
                          const first = customRiffs.find((r) => getRiffFolder(r) === folder.name)
                          if (first) setPatternId(first.id)
                        }}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-medium flex items-center gap-1.5 transition cursor-pointer max-w-full ${
                          active
                            ? 'bg-emerald-500/20 text-emerald-100 border border-emerald-400/45'
                            : 'bg-black/35 text-zinc-300 hover:text-white border border-white/[0.07]'
                        }`}
                      >
                        <Folder
                          className={`w-3 h-3 shrink-0 ${
                            active ? 'text-emerald-300' : 'text-violet-300'
                          }`}
                        />
                        <span className="truncate max-w-[160px]">{folder.name}</span>
                        <span className="text-[10px] font-mono text-zinc-400 shrink-0">
                          {folder.count}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </div>
            )}

            <div className="space-y-2 max-h-[540px] overflow-y-auto pr-1">
              {filteredPatterns.map((item) => {
                const active = item.id === selectedPattern.id
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setPatternId(item.id)}
                    className={`w-full text-left rounded-xl p-3 border transition cursor-pointer space-y-1 ${
                      active
                        ? 'bg-violet-500/15 glow-border-active'
                        : 'glass-card hover:border-white/[0.16]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-white">{item.name}</span>
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-white/[0.06] text-zinc-300">
                        {item.difficulty}
                      </span>
                    </div>
                    <p className="text-[11px] font-mono text-violet-300">{item.degrees}</p>
                    <p className="text-[11px] text-zinc-400 leading-snug">{item.description}</p>
                  </button>
                )
              })}
            </div>
          </aside>

          <div className="xl:col-span-8 space-y-5">
            <div className="glass-panel rounded-2xl p-5 space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <h2 className="text-base font-semibold text-white">{selectedPattern.name}</h2>
                  <p className="text-xs font-mono text-violet-300 mt-0.5">{selectedPattern.degrees}</p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleCopyLink}
                    className="px-3 py-1.5 rounded-lg bg-black/40 hover:bg-white/[0.06] border border-white/[0.1] text-xs text-zinc-200 flex items-center gap-1.5 transition cursor-pointer"
                  >
                    {copiedLink ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                        <span>Link copiado</span>
                      </>
                    ) : (
                      <>
                        <Link2 className="w-3.5 h-3.5" />
                        <span>Copiar link</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={handleExportMp3}
                    disabled={exportingMp3}
                    className="px-3 py-1.5 rounded-lg bg-black/40 hover:bg-white/[0.06] border border-white/[0.1] text-xs text-zinc-200 flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                  >
                    {exportingMp3 ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-violet-300" />
                    ) : (
                      <Download className="w-3.5 h-3.5 text-violet-300" />
                    )}
                    <span>{exportingMp3 ? 'Generando...' : 'Exportar MP3'}</span>
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {savedRange && (
                  <button
                    type="button"
                    onClick={() => {
                      setLowMidi(savedRange.low)
                      setHighMidi(savedRange.high)
                    }}
                    className="px-2.5 py-1 rounded-lg text-[11px] bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/35 text-emerald-200 transition cursor-pointer"
                  >
                    Mi rango ({midiToNote(savedRange.low)}–{midiToNote(savedRange.high)})
                  </button>
                )}
                {RANGE_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => {
                      setLowMidi(preset.low)
                      setHighMidi(preset.high)
                    }}
                    className="px-2.5 py-1 rounded-lg text-[11px] bg-black/35 hover:bg-white/[0.06] border border-white/[0.08] text-zinc-300 transition cursor-pointer"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
                <div className="md:col-span-2 space-y-1">
                  <label className="text-[11px] text-zinc-400">Desde</label>
                  <select
                    value={lowMidi}
                    onChange={(e) => {
                      const val = Number(e.target.value)
                      setLowMidi(val)
                      if (val >= highMidi) setHighMidi(Math.min(84, val + 7))
                    }}
                    className="w-full rounded-lg bg-zinc-950 border border-white/[0.1] px-2.5 py-2 text-xs text-white outline-none focus:border-violet-400"
                  >
                    {NOTE_OPTIONS.slice(0, -1).map((m) => (
                      <option key={m} value={m}>
                        {midiToNote(m)}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="md:col-span-2 space-y-1">
                  <label className="text-[11px] text-zinc-400">Hasta</label>
                  <select
                    value={highMidi}
                    onChange={(e) => {
                      const val = Number(e.target.value)
                      setHighMidi(val)
                      if (val <= lowMidi) setLowMidi(Math.max(36, val - 7))
                    }}
                    className="w-full rounded-lg bg-zinc-950 border border-white/[0.1] px-2.5 py-2 text-xs text-white outline-none focus:border-violet-400"
                  >
                    {NOTE_OPTIONS.slice(1).map((m) => (
                      <option key={m} value={m}>
                        {midiToNote(m)}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="md:col-span-4 space-y-1.5">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-zinc-400">Velocidad</span>
                    <span className="font-mono text-white">{bpm} BPM</span>
                  </div>
                  <input
                    type="range"
                    min={50}
                    max={180}
                    step={2}
                    value={bpm}
                    onChange={(e) => setBpm(Number(e.target.value))}
                    className="w-full auralis-slider"
                  />
                </div>

                <div className="md:col-span-2 space-y-1">
                  <label className="text-[11px] text-zinc-400">Figuras</label>
                  <select
                    value={subdivision}
                    onChange={(e) => setSubdivision(e.target.value as Subdivision)}
                    className="w-full rounded-lg bg-zinc-950 border border-white/[0.1] px-2.5 py-2 text-xs text-white outline-none focus:border-violet-400"
                  >
                    <option value="8n">Corcheas</option>
                    <option value="16n">Rápido (16n)</option>
                  </select>
                </div>

                <div className="md:col-span-2 space-y-1">
                  <label className="text-[11px] text-zinc-400">Recorrido</label>
                  <select
                    value={direction}
                    onChange={(e) => setDirection(e.target.value as PlayDirection)}
                    className="w-full rounded-lg bg-zinc-950 border border-white/[0.1] px-2.5 py-2 text-xs text-white outline-none focus:border-violet-400"
                  >
                    <option value="up_down">Sube y baja</option>
                    <option value="up">Solo sube</option>
                    <option value="down">Solo baja</option>
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center gap-1 p-1 rounded-xl bg-black/40 border border-white/[0.07]">
                    <button
                      type="button"
                      onClick={() => setMode('listen_repeat')}
                      className={`px-3 py-1.5 rounded-lg text-xs transition cursor-pointer ${
                        mode === 'listen_repeat'
                          ? 'bg-violet-500/25 text-white border border-violet-400/40'
                          : 'text-zinc-400 hover:text-white border border-transparent'
                      }`}
                    >
                      Escucha → 1,2,3 → Repite
                    </button>
                    <button
                      type="button"
                      onClick={() => setMode('continuous')}
                      className={`px-3 py-1.5 rounded-lg text-xs transition cursor-pointer ${
                        mode === 'continuous'
                          ? 'bg-violet-500/25 text-white border border-violet-400/40'
                          : 'text-zinc-400 hover:text-white border border-transparent'
                      }`}
                    >
                      Continuo
                    </button>
                  </div>

                  {mode === 'listen_repeat' && (
                    <div className="flex items-center gap-2 px-2.5 py-1 rounded-xl bg-black/40 border border-white/[0.08]">
                      <button
                        type="button"
                        onClick={() => setGuideDuringRepeat((v) => !v)}
                        title="Reproducir el piano guía más bajo mientras cantas"
                        className={`text-xs flex items-center gap-1.5 transition cursor-pointer ${
                          guideDuringRepeat ? 'text-emerald-200' : 'text-zinc-400 hover:text-white'
                        }`}
                      >
                        {guideDuringRepeat ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
                        <span>{guideDuringRepeat ? 'Guía suave' : 'Solo click'}</span>
                      </button>
                      {guideDuringRepeat && (
                        <div className="flex items-center gap-1.5 pl-1 border-l border-white/[0.08]">
                          <input
                            type="range"
                            min={0.05}
                            max={0.8}
                            step={0.05}
                            value={guideRepeatLevel}
                            onChange={(e) => setGuideRepeatLevel(Number(e.target.value))}
                            title="Volumen del piano guía cuando cantas (en vivo)"
                            className="w-16 auralis-slider"
                          />
                          <span className="text-[10px] font-mono text-zinc-300 w-7 text-right">
                            {Math.round(guideRepeatLevel * 100)}%
                          </span>
                        </div>
                      )}
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={toggleMic}
                    title="Usa audífonos para que el micrófono capte solo tu voz"
                    className={`px-3 py-1.5 rounded-xl text-xs border flex items-center gap-1.5 transition cursor-pointer ${
                      micActive
                        ? 'bg-sky-500/20 border-sky-400/50 text-sky-200'
                        : 'bg-black/40 border-white/[0.08] text-zinc-400 hover:text-white'
                    }`}
                  >
                    {micActive ? <Mic className="w-3.5 h-3.5" /> : <MicOff className="w-3.5 h-3.5" />}
                    <span>{micActive ? 'Mic activo' : 'Afinador mic'}</span>
                  </button>

                  {micActive && (
                    <button
                      type="button"
                      onClick={() => void toggleEchoCancel()}
                      title="Activa la cancelación de eco del navegador si cantas sin audífonos"
                      className={`px-2.5 py-1.5 rounded-xl text-[11px] border flex items-center gap-1.5 transition cursor-pointer ${
                        echoCancel
                          ? 'bg-violet-500/20 border-violet-400/45 text-violet-200'
                          : 'bg-black/40 border-white/[0.08] text-zinc-400 hover:text-white'
                      }`}
                    >
                      <SlidersHorizontal className="w-3 h-3" />
                      <span>{echoCancel ? 'Filtro eco ON' : 'Filtro eco'}</span>
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleSaveCurrentRange}
                    className="px-3 py-2 rounded-xl bg-black/40 hover:bg-white/[0.06] border border-white/[0.1] text-xs text-zinc-300 transition cursor-pointer"
                  >
                    Guardar como mi rango
                  </button>

                  <button
                    type="button"
                    onClick={isPlaying ? stopSequence : startSequence}
                    className="px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-xs font-medium flex items-center gap-2 glow-violet transition cursor-pointer"
                  >
                    {isPlaying ? <Square className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                    <span>{isPlaying ? 'Detener' : 'Practicar'}</span>
                  </button>
                </div>
              </div>

              {micError && (
                <div className="rounded-lg bg-rose-500/10 border border-rose-400/35 px-3 py-2 text-xs text-rose-200">
                  {micError}
                </div>
              )}

              {rangeWarning && (
                <div className="rounded-lg bg-amber-500/10 border border-amber-400/30 px-3 py-2 text-xs text-amber-200">
                  {rangeWarning}
                </div>
              )}

              <div className="glass-card rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="px-3 py-1.5 rounded-lg bg-black/50 border border-white/[0.08] font-mono text-sm text-white min-w-[48px] text-center">
                    {phase === 'countin' && countInBeat !== null
                      ? countInBeat
                      : currentPhrase
                        ? currentPhrase.rootName
                        : '—'}
                  </div>
                  <div className="text-xs">
                    <div className="text-zinc-200 font-medium">
                      {phase === 'listen'
                        ? 'Escucha la frase...'
                        : phase === 'countin' && countInBeat !== null
                          ? `Prepárate para entrar: ${countInBeat} de 3...`
                          : phase === 'repeat'
                            ? mode === 'continuous'
                              ? 'Cantando en continuo...'
                              : guideDuringRepeat
                                ? `¡Tu turno! Guía al ${Math.round(guideRepeatLevel * 100)}%`
                                : '¡Tu turno! Solo con el pulso'
                            : `${phrases.length} frases preparadas (${midiToNote(lowMidi)}–${midiToNote(highMidi)})`}
                    </div>
                    <div className="text-[11px] text-zinc-400 font-mono">
                      Vuelta {Math.min(activePhraseIdx + 1, phrases.length)} / {phrases.length}
                      {activeMidi !== null ? ` · Guía: ${midiToNote(activeMidi)}` : ''}
                      {phase === 'listen' && micActive ? ' · Mic en pausa' : ''}
                      {phase === 'repeat' && micActive && (
                        <span className=" text-sky-300"> · Escuchando...</span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {phase === 'countin' && (
                    <div className="flex items-center gap-1.5">
                      {[1, 2, 3].map((n) => (
                        <span
                          key={n}
                          className={`w-6 h-6 rounded-full text-[11px] font-mono font-semibold flex items-center justify-center border transition ${
                            countInBeat === n
                              ? 'bg-amber-400 border-amber-200 text-zinc-950 scale-110 shadow-[0_0_12px_rgba(251,191,36,0.75)]'
                              : countInBeat !== null && countInBeat > n
                                ? 'bg-amber-500/25 border-amber-400/50 text-amber-200'
                                : 'bg-black/40 border-white/[0.1] text-zinc-500'
                          }`}
                        >
                          {n}
                        </span>
                      ))}
                    </div>
                  )}

                  <div
                    className={`px-2.5 py-1 rounded-full text-[11px] font-medium border ${
                      phase === 'repeat'
                        ? 'bg-emerald-500/15 border-emerald-400/40 text-emerald-300'
                        : phase === 'countin'
                          ? 'bg-amber-500/20 border-amber-400/45 text-amber-200'
                          : phase === 'listen'
                            ? 'bg-violet-500/20 border-violet-400/45 text-violet-200'
                            : 'bg-white/[0.04] border-white/[0.08] text-zinc-400'
                    }`}
                  >
                    {phase === 'repeat'
                      ? '¡Canta!'
                      : phase === 'countin'
                        ? 'Cuenta 1-2-3'
                        : phase === 'listen'
                          ? 'Escucha'
                          : 'Listo'}
                  </div>
                </div>
              </div>

              {latestRound ? (
                <div className="glass-card rounded-xl p-3.5 space-y-2.5 border border-white/[0.08]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span
                        className={`px-2.5 py-0.5 rounded-full font-mono font-semibold border ${
                          latestRound.percent >= 75
                            ? 'bg-emerald-500/15 border-emerald-400/40 text-emerald-300'
                            : latestRound.percent >= 45
                              ? 'bg-amber-500/15 border-amber-400/40 text-amber-200'
                              : 'bg-rose-500/15 border-rose-400/40 text-rose-200'
                        }`}
                      >
                        {latestRound.percent}% logrado
                      </span>
                      <span className="font-medium text-white">
                        Vuelta {latestRound.roundNumber} ({latestRound.rootName})
                      </span>
                      <span className="text-zinc-400 font-mono text-[11px]">
                        {latestRound.correct} bien · {latestRound.wrong} mal
                      </span>
                    </div>
                    {roundResults.length > 1 && (
                      <span className="text-[11px] font-mono text-zinc-400">
                        Promedio: <span className="text-white">{avgRoundPct}%</span>
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {latestRound.notes.map((midi, idx) => {
                      const out = latestRound.outcomes[idx]
                      return (
                        <span
                          key={`${latestRound.roundNumber}-${idx}`}
                          title={out === 'ok' ? 'Afinado' : out === 'bad' ? 'No afinado' : 'Sin voz detectada'}
                          className={`px-2 py-0.5 rounded-md text-[10px] font-mono border ${
                            out === 'ok'
                              ? 'bg-emerald-500/15 border-emerald-400/35 text-emerald-200'
                              : out === 'bad'
                                ? 'bg-rose-500/15 border-rose-400/35 text-rose-200'
                                : 'bg-white/[0.04] border-white/[0.1] text-zinc-500'
                          }`}
                        >
                          {midiToNote(midi)}
                        </span>
                      )
                    })}
                  </div>

                  {roundResults.length > 1 && (
                    <div className="flex flex-wrap gap-1.5 pt-1 border-t border-white/[0.06]">
                      {roundResults.map((r) => (
                        <span
                          key={r.roundNumber}
                          className={`px-2 py-0.5 rounded-full text-[10px] font-mono border ${
                            r.percent >= 75
                              ? 'bg-emerald-500/10 border-emerald-400/25 text-emerald-300'
                              : r.percent >= 45
                                ? 'bg-amber-500/10 border-amber-400/25 text-amber-200'
                                : 'bg-rose-500/10 border-rose-400/25 text-rose-300'
                          }`}
                        >
                          V{r.roundNumber} {r.percent}%
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              ) : !micActive && isPlaying ? (
                <div className="rounded-lg bg-black/35 border border-white/[0.06] px-3 py-2 text-[11px] text-zinc-400">
                  Activa <span className="text-zinc-200">Afinador mic</span> para ver tu porcentaje logrado al final de cada vuelta.
                </div>
              ) : null}

              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400">
                  <span>Toca cualquier tecla para escuchar la referencia · con el mic activo usa audífonos o baja la guía</span>
                  <div className="flex items-center gap-3">
                    <span className="flex items-center gap-1">
                      <span className="w-2.5 h-2.5 rounded-sm bg-violet-500 inline-block" /> Escucha
                    </span>
                    <span className="flex items-center gap-1">
                      <span className="w-2.5 h-2.5 rounded-sm bg-emerald-400 inline-block" /> Canta / Tónica
                    </span>
                    <span className="flex items-center gap-1">
                      <span className="w-2.5 h-2.5 rounded-full bg-sky-400 inline-block" /> Tu voz (mic)
                    </span>
                  </div>
                </div>

                <div className="overflow-x-auto rounded-xl border border-white/[0.08] bg-black/50 p-2">
                  <svg
                    viewBox={`0 0 ${pianoLayout.totalWidth} ${pianoLayout.WHITE_H}`}
                    className="w-full min-w-[560px] h-auto select-none"
                  >
                    {pianoLayout.whiteKeys.map((k) => {
                      const isActive = activeMidi === k.midi
                      const isRoot = currentPhrase?.rootMidi === k.midi
                      const isSung = sungMidi === k.midi
                      const inRange = k.midi >= lowMidi && k.midi <= highMidi
                      const fill = isActive
                        ? phase === 'repeat'
                          ? '#10B981'
                          : '#8B5CF6'
                        : isRoot
                          ? '#A7F3D0'
                          : inRange
                            ? '#F4F4F5'
                            : '#B4B4BD'
                      return (
                        <g key={k.midi} onClick={() => auditionNote(k.midi)} className="cursor-pointer">
                          <rect
                            x={k.x + 1}
                            y={1}
                            width={pianoLayout.WHITE_W - 2}
                            height={pianoLayout.WHITE_H - 2}
                            rx={4}
                            fill={fill}
                            stroke="#18181B"
                            strokeWidth={1}
                          />
                          {isSung && (
                            <circle
                              cx={k.x + pianoLayout.WHITE_W / 2}
                              cy={pianoLayout.WHITE_H - 26}
                              r={6.5}
                              fill="#38BDF8"
                              stroke="#082F49"
                              strokeWidth={2}
                            />
                          )}
                          {(k.midi % 12 === 0 || isRoot || isActive || isSung) && (
                            <text
                              x={k.x + pianoLayout.WHITE_W / 2}
                              y={pianoLayout.WHITE_H - 8}
                              textAnchor="middle"
                              fontSize={8.5}
                              fontFamily="monospace"
                              fill={isActive ? '#FFFFFF' : '#18181B'}
                            >
                              {midiToNote(k.midi)}
                            </text>
                          )}
                        </g>
                      )
                    })}

                    {pianoLayout.blackKeys.map((k) => {
                      const isActive = activeMidi === k.midi
                      const isRoot = currentPhrase?.rootMidi === k.midi
                      const isSung = sungMidi === k.midi
                      const fill = isActive
                        ? phase === 'repeat'
                          ? '#34D399'
                          : '#A78BFA'
                        : isRoot
                          ? '#10B981'
                          : '#18181B'
                      return (
                        <g key={k.midi} onClick={() => auditionNote(k.midi)} className="cursor-pointer">
                          <rect
                            x={k.x}
                            y={1}
                            width={pianoLayout.BLACK_W}
                            height={pianoLayout.BLACK_H}
                            rx={3}
                            fill={fill}
                            stroke="#09090B"
                            strokeWidth={1}
                          />
                          {isSung && (
                            <circle
                              cx={k.x + pianoLayout.BLACK_W / 2}
                              cy={pianoLayout.BLACK_H - 14}
                              r={5}
                              fill="#38BDF8"
                              stroke="#082F49"
                              strokeWidth={1.5}
                            />
                          )}
                        </g>
                      )
                    })}
                  </svg>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {subTab === 'extract' && (
        <MelismaExtractorPanel
          customRiffs={customRiffs}
          onUseRiff={handleUseExtractedRiff}
          onSaveRiffs={handleSaveExtractedRiffs}
          onDeleteRiff={handleDeleteCustomRiff}
          onRenameFolder={handleRenameFolder}
          onGoToCustomRiffs={handleGoToCustomRiffs}
        />
      )}

      {subTab === 'warmup' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <div className="lg:col-span-7 glass-panel rounded-2xl p-6 space-y-5">
            <div className="flex items-center justify-between gap-3">
              <div>
                <span className="text-[11px] uppercase tracking-wider text-violet-300 font-medium">
                  Paso {warmupIdx + 1} de {WARMUP_STEPS.length}
                </span>
                <h2 className="text-lg font-semibold text-white mt-0.5">{activeWarmup.title}</h2>
              </div>
              <div className="px-3 py-1 rounded-full bg-violet-500/15 border border-violet-400/35 text-xs font-mono text-violet-200">
                {activeWarmup.vowelOrSound}
              </div>
            </div>

            <div className="flex flex-col items-center justify-center py-6 space-y-4">
              <div
                className={`w-36 h-36 rounded-full flex items-center justify-center border-2 transition ${
                  warmupRunning
                    ? 'border-violet-400 bg-violet-500/15 shadow-[0_0_40px_-8px_rgba(139,92,246,0.75)]'
                    : 'border-white/[0.12] bg-black/40'
                }`}
              >
                <span className="text-3xl font-mono font-semibold text-white">
                  {formatTimer(warmupLeft)}
                </span>
              </div>
              <div className="w-full max-w-md h-2 rounded-full bg-white/[0.08] overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-violet-500 to-fuchsia-400 transition-all duration-300"
                  style={{ width: `${Math.min(100, Math.max(0, warmupProgress))}%` }}
                />
              </div>
            </div>

            <div className="glass-card rounded-xl p-4 space-y-1.5 text-xs">
              <p className="text-zinc-100">{activeWarmup.cue}</p>
              <p className="text-zinc-400">Tip: {activeWarmup.tip}</p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setWarmupRunning((r) => !r)}
                className="px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-xs font-medium flex items-center gap-2 glow-violet cursor-pointer"
              >
                {warmupRunning ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                <span>{warmupRunning ? 'Pausar' : 'Iniciar paso'}</span>
              </button>
              <button
                type="button"
                onClick={skipWarmupStep}
                className="px-3.5 py-2 rounded-xl bg-black/40 hover:bg-white/[0.06] border border-white/[0.1] text-xs text-zinc-200 flex items-center gap-1.5 cursor-pointer"
              >
                <SkipForward className="w-3.5 h-3.5" />
                <span>Siguiente</span>
              </button>
              <button
                type="button"
                onClick={resetWarmup}
                className="px-3.5 py-2 rounded-xl bg-black/40 hover:bg-white/[0.06] border border-white/[0.1] text-xs text-zinc-400 hover:text-white flex items-center gap-1.5 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reiniciar rutina</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setPatternId('five_note_scale')
                  switchSubTab('runs')
                }}
                className="ml-auto px-3.5 py-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/35 text-xs text-emerald-200 cursor-pointer"
              >
                Ir a 5 notas en piano →
              </button>
            </div>
          </div>

          <div className="lg:col-span-5 glass-panel rounded-2xl p-5 space-y-2.5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400 mb-3">
              Secuencia (~7 min 30 s)
            </h3>
            {WARMUP_STEPS.map((step, idx) => {
              const active = idx === warmupIdx
              return (
                <button
                  key={step.id}
                  type="button"
                  onClick={() => {
                    setWarmupIdx(idx)
                    setWarmupLeft(step.durationSec)
                    setWarmupRunning(false)
                  }}
                  className={`w-full text-left rounded-xl p-3 border transition cursor-pointer flex items-center justify-between gap-3 ${
                    active
                      ? 'bg-violet-500/15 glow-border-active'
                      : 'glass-card hover:border-white/[0.16]'
                  }`}
                >
                  <div>
                    <div className="text-xs font-medium text-white">{step.title}</div>
                    <div className="text-[11px] text-zinc-400">{step.vowelOrSound}</div>
                  </div>
                  <span className="font-mono text-[11px] text-zinc-300">{formatTimer(step.durationSec)}</span>
                </button>
              )
            })}
          </div>
        </div>
      )}

      {subTab === 'breath' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <div className="lg:col-span-6 glass-panel rounded-2xl p-6 space-y-5">
            <div>
              <h2 className="text-base font-semibold text-white">Control de respiración (&quot;sss&quot;)</h2>
              <p className="text-xs text-zinc-400 mt-0.5">
                Inhala bajo en 4 s, presiona iniciar y mantén una &quot;sss&quot; constante y sin temblar hasta quedarte sin aire cómodo.
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="flex items-center gap-1 p-1 rounded-xl bg-black/40 border border-white/[0.08]">
                {(['sss', 'zzz'] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    disabled={breathRunning}
                    onClick={() => setBreathSound(s)}
                    className={`px-2.5 py-1 rounded-lg font-mono transition cursor-pointer disabled:opacity-50 ${
                      breathSound === s
                        ? 'bg-violet-500/25 text-white border border-violet-400/40'
                        : 'text-zinc-400 hover:text-white border border-transparent'
                    }`}
                  >
                    &quot;{s}&quot;
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-1">
                {(
                  [
                    { id: 'frio', label: 'En frío' },
                    { id: 'calentada', label: 'Post' },
                    { id: 'cansada', label: 'Cansada' },
                  ] as const
                ).map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    disabled={breathRunning}
                    onClick={() => setBreathContext(c.id)}
                    className={`px-2 py-1 rounded-lg border transition cursor-pointer disabled:opacity-50 ${
                      breathContext === c.id
                        ? 'bg-emerald-500/20 border-emerald-400/40 text-emerald-100'
                        : 'bg-black/35 border-white/[0.07] text-zinc-400 hover:text-white'
                    }`}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-col items-center py-4 space-y-4">
              <div className="text-5xl font-mono font-semibold text-white tabular-nums">
                {breathElapsed.toFixed(2)}<span className="text-xl text-zinc-400 ml-1">s</span>
              </div>

              <div className="flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={toggleBreath}
                  className={`px-6 py-2.5 rounded-xl text-xs font-medium flex items-center gap-2 transition cursor-pointer ${
                    breathRunning
                      ? 'bg-rose-600 hover:bg-rose-500 text-white'
                      : 'bg-violet-600 hover:bg-violet-500 text-white glow-violet'
                  }`}
                >
                  {breathRunning ? <Square className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                  <span>{breathRunning ? 'Detener y guardar' : `Iniciar "${breathSound}"`}</span>
                </button>
                <button
                  type="button"
                  disabled={breathRunning}
                  onClick={() => setMeasureBreathMic((v) => !v)}
                  title="Mide con el micrófono si tu soplo sale parejo o con cortes"
                  className={`px-3 py-2.5 rounded-xl text-[11px] border flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50 ${
                    measureBreathMic
                      ? 'bg-sky-500/20 border-sky-400/45 text-sky-200'
                      : 'bg-black/40 border-white/[0.1] text-zinc-400 hover:text-white'
                  }`}
                >
                  {measureBreathMic ? <Mic className="w-3.5 h-3.5" /> : <MicOff className="w-3.5 h-3.5" />}
                  <span>{measureBreathMic ? 'Estabilidad ON' : 'Medir estabilidad'}</span>
                </button>
                {measureBreathMic && (
                  <button
                    type="button"
                    disabled={breathRunning || calibratingNoise}
                    onClick={() => void handleCalibrateNoise()}
                    title="Guarda 1,5 s de silencio para descontar ruido ambiente (ventilador)"
                    className="px-2.5 py-2.5 rounded-xl text-[11px] bg-black/40 hover:bg-white/[0.07] border border-white/[0.1] text-zinc-300 transition cursor-pointer disabled:opacity-50"
                  >
                    {calibratingNoise
                      ? 'Midiendo silencio...'
                      : noiseFloor > 0
                        ? 'Ruido calibrado ✓'
                        : 'Calibrar ruido'}
                  </button>
                )}
              </div>

              {breathRunning && measureBreathMic && (
                <div className="w-full max-w-xs space-y-1">
                  <div className="h-2 rounded-full bg-black/50 border border-white/[0.08] overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-sky-400 to-emerald-400 transition-all duration-75"
                      style={{ width: `${Math.min(100, Math.round(breathLiveRms * 550))}%` }}
                    />
                  </div>
                  <div className="text-[10px] text-center text-zinc-400">
                    Mantén la barra lo más pareja posible
                  </div>
                </div>
              )}

              {breathMicError && (
                <div className="w-full rounded-lg bg-rose-500/10 border border-rose-400/35 px-3 py-2 text-[11px] text-rose-200">
                  {breathMicError}
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="glass-card rounded-xl p-3 flex items-center gap-3">
                <Trophy className="w-4 h-4 text-amber-400 shrink-0" />
                <div>
                  <div className="text-[11px] text-zinc-400">Récord personal</div>
                  <div className="text-sm font-mono font-semibold text-white">
                    {bestBreath > 0 ? `${bestBreath.toFixed(2)} s` : '—'}
                  </div>
                </div>
              </div>
              <div className="glass-card rounded-xl p-3">
                <div className="text-[11px] text-zinc-400">Promedio últimas {breathRecords.length || 0}</div>
                <div className="text-sm font-mono font-semibold text-white">
                  {avgBreath > 0 ? `${avgBreath.toFixed(2)} s` : '—'}
                </div>
              </div>
            </div>

            <BreathInsightsCard records={breathRecords} onClear={clearBreathHistory} />
          </div>

          <div className="lg:col-span-6 glass-panel rounded-2xl p-6 space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-white">Calcula tu registro vocal</h2>
                <p className="text-xs text-zinc-400 mt-0.5">
                  Usa tu micrófono (en el navegador, sin subir audio) o elige las notas directo en el teclado.
                </p>
              </div>
              <button
                type="button"
                onClick={toggleMic}
                className={`px-3 py-1.5 rounded-xl text-xs border flex items-center gap-1.5 transition cursor-pointer ${
                  micActive
                    ? 'bg-sky-500/20 border-sky-400/50 text-sky-200'
                    : 'bg-black/40 border-white/[0.1] text-zinc-300 hover:text-white'
                }`}
              >
                {micActive ? <Mic className="w-3.5 h-3.5" /> : <MicOff className="w-3.5 h-3.5" />}
                <span>{micActive ? 'Apagar mic' : 'Encender mic'}</span>
              </button>
            </div>

            {micError && (
              <div className="rounded-lg bg-rose-500/10 border border-rose-400/35 px-3 py-2 text-xs text-rose-200">
                {micError}
              </div>
            )}

            {micSavedMsg && (
              <div className="rounded-lg bg-emerald-500/15 border border-emerald-400/35 px-3 py-2 text-xs text-emerald-200 flex items-center gap-2">
                <Check className="w-3.5 h-3.5 shrink-0" />
                <span>{micSavedMsg}</span>
              </div>
            )}

            <div className="glass-card rounded-xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-baseline gap-2.5">
                  <span className="text-3xl font-mono font-semibold text-white">
                    {micActive && micReading ? micReading.noteName : '—'}
                  </span>
                  <span className="text-xs font-mono text-zinc-400">
                    {micActive && micReading
                      ? `${micReading.freq.toFixed(1)} Hz · ${micReading.cents > 0 ? `+${micReading.cents}` : micReading.cents}¢`
                      : micActive
                        ? 'Canta una nota sostenida...'
                        : 'Enciende el mic o pulsa detectar'}
                  </span>
                </div>
                {micActive && micReading && (
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-medium border ${
                      Math.abs(micReading.cents) <= 18
                        ? 'bg-emerald-500/15 border-emerald-400/40 text-emerald-300'
                        : 'bg-amber-500/15 border-amber-400/40 text-amber-200'
                    }`}
                  >
                    {Math.abs(micReading.cents) <= 18
                      ? 'Centrado'
                      : micReading.cents > 0
                        ? 'Alta'
                        : 'Baja'}
                  </span>
                )}
              </div>

              <div className="relative h-2.5 rounded-full bg-black/60 border border-white/[0.08]">
                <div className="absolute left-1/2 top-0 bottom-0 w-[2px] -translate-x-1/2 bg-emerald-400/70" />
                {micActive && micReading && (
                  <div
                    className={`absolute top-1/2 w-3.5 h-3.5 rounded-full -translate-y-1/2 -translate-x-1/2 transition-all duration-75 ${
                      Math.abs(micReading.cents) <= 18
                        ? 'bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.9)]'
                        : 'bg-sky-400 shadow-[0_0_10px_rgba(56,189,248,0.8)]'
                    }`}
                    style={{ left: `${tunerOffsetPct}%` }}
                  />
                )}
              </div>

              {rangeMicTarget && (
                <div className="space-y-1.5 pt-1">
                  <div className="flex justify-between text-[11px] text-sky-200">
                    <span>
                      Sostén tu nota {rangeMicTarget === 'low' ? 'más grave cómoda' : 'más aguda cómoda'}...
                    </span>
                    <span className="font-mono">{Math.round(holdProgress * 100)}%</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-white/[0.08] overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-sky-400 to-emerald-400 transition-all duration-75"
                      style={{ width: `${Math.round(holdProgress * 100)}%` }}
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div
                className={`rounded-xl p-4 border space-y-2.5 ${
                  rangeMicTarget === 'low' || rangePickTarget === 'low'
                    ? 'bg-violet-500/15 glow-border-active'
                    : 'glass-card'
                }`}
              >
                <div>
                  <div className="text-[11px] text-zinc-400">Nota más grave cómoda</div>
                  <div className="text-xl font-mono font-semibold text-white mt-0.5">{midiToNote(lowMidi)}</div>
                </div>
                <div className="flex flex-col gap-1.5">
                  <button
                    type="button"
                    onClick={() => void toggleRangeMicDetect('low')}
                    className={`w-full px-2.5 py-1.5 rounded-lg text-[11px] font-medium flex items-center justify-center gap-1.5 border transition cursor-pointer ${
                      rangeMicTarget === 'low'
                        ? 'bg-sky-500/25 border-sky-400/55 text-sky-100'
                        : 'bg-sky-500/10 hover:bg-sky-500/20 border-sky-400/35 text-sky-200'
                    }`}
                  >
                    <Mic className="w-3 h-3" />
                    <span>{rangeMicTarget === 'low' ? 'Cancelar' : 'Detectar grave'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setRangeMicTarget(null)
                      rangeMicTargetRef.current = null
                      setRangePickTarget(rangePickTarget === 'low' ? null : 'low')
                    }}
                    className="w-full px-2.5 py-1 rounded-lg text-[10px] text-zinc-400 hover:text-white bg-black/35 border border-white/[0.08] cursor-pointer"
                  >
                    {rangePickTarget === 'low' ? 'Toca una tecla abajo...' : 'Elegir en teclado'}
                  </button>
                </div>
              </div>

              <div
                className={`rounded-xl p-4 border space-y-2.5 ${
                  rangeMicTarget === 'high' || rangePickTarget === 'high'
                    ? 'bg-violet-500/15 glow-border-active'
                    : 'glass-card'
                }`}
              >
                <div>
                  <div className="text-[11px] text-zinc-400">Nota más aguda cómoda</div>
                  <div className="text-xl font-mono font-semibold text-white mt-0.5">{midiToNote(highMidi)}</div>
                </div>
                <div className="flex flex-col gap-1.5">
                  <button
                    type="button"
                    onClick={() => void toggleRangeMicDetect('high')}
                    className={`w-full px-2.5 py-1.5 rounded-lg text-[11px] font-medium flex items-center justify-center gap-1.5 border transition cursor-pointer ${
                      rangeMicTarget === 'high'
                        ? 'bg-sky-500/25 border-sky-400/55 text-sky-100'
                        : 'bg-sky-500/10 hover:bg-sky-500/20 border-sky-400/35 text-sky-200'
                    }`}
                  >
                    <Mic className="w-3 h-3" />
                    <span>{rangeMicTarget === 'high' ? 'Cancelar' : 'Detectar aguda'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setRangeMicTarget(null)
                      rangeMicTargetRef.current = null
                      setRangePickTarget(rangePickTarget === 'high' ? null : 'high')
                    }}
                    className="w-full px-2.5 py-1 rounded-lg text-[10px] text-zinc-400 hover:text-white bg-black/35 border border-white/[0.08] cursor-pointer"
                  >
                    {rangePickTarget === 'high' ? 'Toca una tecla abajo...' : 'Elegir en teclado'}
                  </button>
                </div>
              </div>
            </div>

            <div className="overflow-x-auto rounded-xl border border-white/[0.08] bg-black/50 p-2">
              <svg
                viewBox={`0 0 ${pianoLayout.totalWidth} ${pianoLayout.WHITE_H}`}
                className="w-full min-w-[520px] h-auto select-none"
              >
                {pianoLayout.whiteKeys.map((k) => {
                  const isEdge = k.midi === lowMidi || k.midi === highMidi
                  const isActive = activeMidi === k.midi
                  const isSung = micActive && stableMic?.roundedMidi === k.midi
                  const inRange = k.midi >= lowMidi && k.midi <= highMidi
                  const fill = isActive ? '#8B5CF6' : isEdge ? '#6EE7B7' : inRange ? '#F4F4F5' : '#9E9EA9'
                  return (
                    <g key={k.midi} onClick={() => auditionNote(k.midi)} className="cursor-pointer">
                      <rect
                        x={k.x + 1}
                        y={1}
                        width={pianoLayout.WHITE_W - 2}
                        height={pianoLayout.WHITE_H - 2}
                        rx={4}
                        fill={fill}
                        stroke="#18181B"
                        strokeWidth={1}
                      />
                      {isSung && (
                        <circle
                          cx={k.x + pianoLayout.WHITE_W / 2}
                          cy={pianoLayout.WHITE_H - 26}
                          r={6.5}
                          fill="#38BDF8"
                          stroke="#082F49"
                          strokeWidth={2}
                        />
                      )}
                      {(k.midi % 12 === 0 || isEdge || isSung) && (
                        <text
                          x={k.x + pianoLayout.WHITE_W / 2}
                          y={pianoLayout.WHITE_H - 8}
                          textAnchor="middle"
                          fontSize={8.5}
                          fontFamily="monospace"
                          fill="#18181B"
                        >
                          {midiToNote(k.midi)}
                        </text>
                      )}
                    </g>
                  )
                })}

                {pianoLayout.blackKeys.map((k) => {
                  const isEdge = k.midi === lowMidi || k.midi === highMidi
                  const isActive = activeMidi === k.midi
                  const isSung = micActive && stableMic?.roundedMidi === k.midi
                  const fill = isActive ? '#A78BFA' : isEdge ? '#10B981' : '#18181B'
                  return (
                    <g key={k.midi} onClick={() => auditionNote(k.midi)} className="cursor-pointer">
                      <rect
                        x={k.x}
                        y={1}
                        width={pianoLayout.BLACK_W}
                        height={pianoLayout.BLACK_H}
                        rx={3}
                        fill={fill}
                        stroke="#09090B"
                        strokeWidth={1}
                      />
                      {isSung && (
                        <circle
                          cx={k.x + pianoLayout.BLACK_W / 2}
                          cy={pianoLayout.BLACK_H - 14}
                          r={5}
                          fill="#38BDF8"
                          stroke="#082F49"
                          strokeWidth={1.5}
                        />
                      )}
                    </g>
                  )
                })}
              </svg>
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={handleSaveCurrentRange}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium transition cursor-pointer"
              >
                Guardar rango ({midiToNote(lowMidi)}–{midiToNote(highMidi)})
              </button>
            </div>

            <ScaleRangeTest
              onApplyRange={(low, high) => {
                persistRange(low, high)
                setMicSavedMsg(`Rango por escalas guardado: ${midiToNote(low)}–${midiToNote(high)}`)
                window.setTimeout(() => setMicSavedMsg(null), 4000)
              }}
            />

            <RangeInsightsCard
              lowMidi={lowMidi}
              highMidi={highMidi}
              history={rangeHistory}
              preferences={rangePrefs}
              onChangePreferences={handleUpdateRangePrefs}
              onClearHistory={clearRangeHistory}
            />
          </div>
        </div>
      )}
    </section>
  )
}
