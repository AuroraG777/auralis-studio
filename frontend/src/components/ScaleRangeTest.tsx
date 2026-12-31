import { useCallback, useEffect, useRef, useState } from 'react'
import { Play, Square, CheckCircle2, ArrowUp, ArrowDown, Mic, RotateCcw } from 'lucide-react'
import { midiToFreq, midiToNote, scheduleClickTick, scheduleWarmNote } from '../utils/vocalGymPatterns'
import { startMicPitchMonitor } from '../utils/pitchDetector'

interface ScaleRangeTestProps {
  onApplyRange: (low: number, high: number) => void
}

type TestDir = 'up' | 'down'
type TestPhase = 'idle' | 'listen' | 'countin' | 'repeat' | 'done'

interface StepResult {
  rootMidi: number
  lowNote: number
  highNote: number
  percent: number
  passed: boolean
}

const SCALE_OFFSETS = [0, 2, 4, 5, 7, 5, 4, 2, 0] // 5 notas sube y baja
const START_NOTES = [55, 57, 59, 60, 62, 64] // G3, A3, B3, C4, D4, E4
const TUNE_TOLERANCE_CENTS = 55
const PASS_THRESHOLD_PCT = 60

export function ScaleRangeTest({ onApplyRange }: ScaleRangeTestProps) {
  const [startRoot, setStartRoot] = useState<number>(57) // A3
  const [direction, setDirection] = useState<TestDir>('up')
  const [running, setRunning] = useState(false)
  const [phase, setPhase] = useState<TestPhase>('idle')
  const [currentRoot, setCurrentRoot] = useState<number | null>(null)
  const [activeMidi, setActiveMidi] = useState<number | null>(null)
  const [countInBeat, setCountInBeat] = useState<number | null>(null)
  const [micError, setMicError] = useState<string | null>(null)

  const [upResults, setUpResults] = useState<StepResult[]>([])
  const [downResults, setDownResults] = useState<StepResult[]>([])
  const [comfortHigh, setComfortHigh] = useState<number | null>(null)
  const [comfortLow, setComfortLow] = useState<number | null>(null)
  const [extremeHigh, setExtremeHigh] = useState<number | null>(null)
  const [extremeLow, setExtremeLow] = useState<number | null>(null)
  const [lastFeedback, setLastFeedback] = useState<string | null>(null)

  const audioCtxRef = useRef<AudioContext | null>(null)
  const micCleanupRef = useRef<(() => void) | null>(null)
  const timersRef = useRef<number[]>([])
  const runIdRef = useRef(0)
  const activeSlotRef = useRef<{ noteIdx: number; targetMidi: number } | null>(null)
  const bucketsRef = useRef<{ hits: number; total: number }[]>([])
  const phaseRef = useRef<TestPhase>('idle')
  const failStreakRef = useRef(0)

  const setTrackedPhase = (p: TestPhase) => {
    phaseRef.current = p
    setPhase(p)
  }

  const clearTimers = useCallback(() => {
    timersRef.current.forEach((id) => window.clearTimeout(id))
    timersRef.current = []
  }, [])

  const stopAll = useCallback(() => {
    runIdRef.current += 1
    clearTimers()
    activeSlotRef.current = null
    if (micCleanupRef.current) {
      micCleanupRef.current()
      micCleanupRef.current = null
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {})
      audioCtxRef.current = null
    }
    setRunning(false)
    setActiveMidi(null)
    setCountInBeat(null)
    setTrackedPhase('idle')
  }, [clearTimers])

  useEffect(() => {
    return () => stopAll()
  }, [stopAll])

  const ensureCtx = () => {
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
  }

  const runStep = useCallback(
    (root: number, dir: TestDir, myRunId: number) => {
      if (runIdRef.current !== myRunId) return
      const ctx = ensureCtx()
      const notes = SCALE_OFFSETS.map((o) => root + o)
      const stepSec = 0.28 // ~107 BPM corcheas
      const beatSec = 0.56
      const lowNote = Math.min(...notes)
      const highNote = Math.max(...notes)

      setCurrentRoot(root)
      setTrackedPhase('listen')
      setCountInBeat(null)
      bucketsRef.current = notes.map(() => ({ hits: 0, total: 0 }))

      let offset = 0.08
      const baseTime = ctx.currentTime

      notes.forEach((midi, idx) => {
        const isLast = idx === notes.length - 1
        const dur = isLast ? stepSec * 1.7 : stepSec * 0.85
        scheduleWarmNote(ctx, ctx.destination, midiToFreq(midi), baseTime + offset, dur, 0.22)
        timersRef.current.push(
          window.setTimeout(() => {
            if (runIdRef.current !== myRunId) return
            setActiveMidi(midi)
          }, Math.round(offset * 1000))
        )
        offset += isLast ? stepSec * 1.9 : stepSec
      })

      timersRef.current.push(
        window.setTimeout(() => {
          if (runIdRef.current !== myRunId) return
          setActiveMidi(null)
        }, Math.round(offset * 1000))
      )

      const countInStart = offset + 0.15
      for (let b = 1; b <= 3; b++) {
        const t = countInStart + (b - 1) * beatSec
        scheduleClickTick(ctx, ctx.destination, baseTime + t, b === 1, { freq: 880, gain: 0.15 })
        timersRef.current.push(
          window.setTimeout(() => {
            if (runIdRef.current !== myRunId) return
            setTrackedPhase('countin')
            setCountInBeat(b)
          }, Math.round(t * 1000))
        )
      }

      const repeatStart = countInStart + 3 * beatSec
      scheduleClickTick(ctx, ctx.destination, baseTime + repeatStart, true, { freq: 1180, gain: 0.18 })

      timersRef.current.push(
        window.setTimeout(() => {
          if (runIdRef.current !== myRunId) return
          setTrackedPhase('repeat')
          setCountInBeat(null)
        }, Math.round(repeatStart * 1000))
      )

      let repCursor = repeatStart
      notes.forEach((midi, idx) => {
        const isLast = idx === notes.length - 1
        const dur = isLast ? stepSec * 1.7 : stepSec * 0.85
        // Guía suave al 18% durante el turno de canto
        scheduleWarmNote(ctx, ctx.destination, midiToFreq(midi), baseTime + repCursor, dur, 0.04)
        timersRef.current.push(
          window.setTimeout(() => {
            if (runIdRef.current !== myRunId) return
            setActiveMidi(midi)
            activeSlotRef.current = { noteIdx: idx, targetMidi: midi }
          }, Math.round(repCursor * 1000))
        )
        repCursor += isLast ? stepSec * 1.9 : stepSec
      })

      timersRef.current.push(
        window.setTimeout(() => {
          if (runIdRef.current !== myRunId) return
          activeSlotRef.current = null
          setActiveMidi(null)

          const hitsCount = bucketsRef.current.filter((b) =>
            b.total <= 2 ? b.hits >= 1 : b.hits / b.total >= 0.45
          ).length
          const pct = Math.round((hitsCount / notes.length) * 100)
          const passed = pct >= PASS_THRESHOLD_PCT
          const result: StepResult = { rootMidi: root, lowNote, highNote, percent: pct, passed }

          if (dir === 'up') {
            setUpResults((prev) => [...prev, result])
            if (passed) {
              failStreakRef.current = 0
              setExtremeHigh((prev) => (prev === null || highNote > prev ? highNote : prev))
              setLastFeedback(`Escala en ${midiToNote(root)} lograda (${pct}%) — subiendo...`)
            } else {
              failStreakRef.current += 1
              setLastFeedback(`Escala en ${midiToNote(root)}: ${pct}% (no alcanzada)`)
            }
          } else {
            setDownResults((prev) => [...prev, result])
            if (passed) {
              failStreakRef.current = 0
              setExtremeLow((prev) => (prev === null || lowNote < prev ? lowNote : prev))
              setLastFeedback(`Escala en ${midiToNote(root)} lograda (${pct}%) — bajando...`)
            } else {
              failStreakRef.current += 1
              setLastFeedback(`Escala en ${midiToNote(root)}: ${pct}% (no alcanzada)`)
            }
          }

          const nextRoot = dir === 'up' ? root + 1 : root - 1
          const outOfBounds = dir === 'up' ? nextRoot + 7 > 84 : nextRoot < 36
          if (failStreakRef.current >= 2 || outOfBounds) {
            stopAll()
            setTrackedPhase('done')
            setLastFeedback(
              dir === 'up'
                ? 'Barrido agudo finalizado (2 intentos sin alcanzar o límite del teclado).'
                : 'Barrido grave finalizado (2 intentos sin alcanzar o límite del teclado).'
            )
            return
          }

          timersRef.current.push(
            window.setTimeout(() => {
              runStep(nextRoot, dir, myRunId)
            }, 650)
          )
        }, Math.round((repCursor + 0.15) * 1000))
      )
    },
    [stopAll]
  )

  const startSweep = async (dir: TestDir) => {
    stopAll()
    setMicError(null)
    setDirection(dir)
    failStreakRef.current = 0
    if (dir === 'up') {
      setUpResults([])
      setComfortHigh(null)
      setExtremeHigh(null)
    } else {
      setDownResults([])
      setComfortLow(null)
      setExtremeLow(null)
    }

    const myRunId = runIdRef.current
    const cleanup = await startMicPitchMonitor({
      echoCancellation: true,
      onError: (msg) => {
        setMicError(msg)
        stopAll()
      },
      onPitch: (reading) => {
        const slot = activeSlotRef.current
        if (phaseRef.current !== 'repeat' || !slot || !reading || reading.clarity < 0.65) return
        const bucket = bucketsRef.current[slot.noteIdx]
        if (!bucket) return
        bucket.total += 1
        if (Math.abs((reading.midi - slot.targetMidi) * 100) <= TUNE_TOLERANCE_CENTS) {
          bucket.hits += 1
        }
      },
    })

    if (runIdRef.current !== myRunId) {
      cleanup()
      return
    }
    micCleanupRef.current = cleanup
    setRunning(true)
    setLastFeedback(
      dir === 'up' ? 'Iniciando barrido hacia agudos...' : 'Iniciando barrido hacia graves...'
    )
    runStep(startRoot, dir, myRunId)
  }

  const markComfortableLimit = () => {
    if (currentRoot === null) return
    if (direction === 'up') {
      setComfortHigh(currentRoot + 7)
      setLastFeedback(`Límite cómodo agudo marcado en ${midiToNote(currentRoot + 7)}. Puedes seguir o detener.`)
    } else {
      setComfortLow(currentRoot)
      setLastFeedback(`Límite cómodo grave marcado en ${midiToNote(currentRoot)}. Puedes seguir o detener.`)
    }
  }

  const finalLow = extremeLow ?? comfortLow
  const finalHigh = extremeHigh ?? comfortHigh
  const canApply = finalLow !== null && finalHigh !== null && finalHigh > finalLow

  return (
    <div className="glass-card rounded-xl p-4 space-y-3 border border-violet-400/25">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-xs font-semibold text-white flex items-center gap-1.5">
            <Mic className="w-3.5 h-3.5 text-violet-300" />
            Test de rango por escalas (5 notas)
          </h3>
          <p className="text-[11px] text-zinc-400 mt-0.5">
            Canta la escala subiendo o bajando 1 semitono por vuelta para medir tu registro real con apoyo.
          </p>
        </div>

        <div className="flex items-center gap-1.5 text-[11px]">
          <span className="text-zinc-400">Partir en:</span>
          <select
            disabled={running}
            value={startRoot}
            onChange={(e) => setStartRoot(Number(e.target.value))}
            className="rounded-md bg-zinc-950 border border-white/[0.12] px-2 py-1 font-mono text-white outline-none focus:border-violet-400 disabled:opacity-50"
          >
            {START_NOTES.map((m) => (
              <option key={m} value={m}>
                {midiToNote(m)}
              </option>
            ))}
          </select>
        </div>
      </div>

      {micError && (
        <div className="rounded-lg bg-rose-500/10 border border-rose-400/35 px-3 py-2 text-[11px] text-rose-200">
          {micError}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {!running ? (
          <>
            <button
              type="button"
              onClick={() => void startSweep('up')}
              className="px-3.5 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-medium flex items-center gap-1.5 transition cursor-pointer"
            >
              <ArrowUp className="w-3.5 h-3.5" />
              <span>Barrido agudos</span>
            </button>
            <button
              type="button"
              onClick={() => void startSweep('down')}
              className="px-3.5 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium flex items-center gap-1.5 transition cursor-pointer"
            >
              <ArrowDown className="w-3.5 h-3.5" />
              <span>Barrido graves</span>
            </button>
            {(upResults.length > 0 || downResults.length > 0) && (
              <button
                type="button"
                onClick={() => {
                  setUpResults([])
                  setDownResults([])
                  setComfortHigh(null)
                  setComfortLow(null)
                  setExtremeHigh(null)
                  setExtremeLow(null)
                  setLastFeedback(null)
                }}
                className="px-2.5 py-2 rounded-lg bg-black/40 hover:bg-white/[0.06] border border-white/[0.1] text-[11px] text-zinc-400 hover:text-white flex items-center gap-1 cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" /> Reiniciar
              </button>
            )}
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={markComfortableLimit}
              className="px-3 py-2 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/45 text-amber-100 text-xs font-medium cursor-pointer"
            >
              Aquí ya me cuesta (cómodo)
            </button>
            <button
              type="button"
              onClick={stopAll}
              className="px-3 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium flex items-center gap-1.5 cursor-pointer"
            >
              <Square className="w-3 h-3" />
              <span>Detener</span>
            </button>
          </>
        )}
      </div>

      {running && (
        <div className="rounded-lg bg-black/45 border border-white/[0.08] px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2">
            <Play className="w-3.5 h-3.5 text-emerald-300" />
            <span className="font-mono text-white">
              {currentRoot !== null ? `${midiToNote(currentRoot)}–${midiToNote(currentRoot + 7)}` : '—'}
            </span>
            <span className="text-zinc-400">
              {phase === 'listen'
                ? 'Escucha la escala...'
                : phase === 'countin' && countInBeat !== null
                  ? `Cuenta: ${countInBeat} de 3...`
                  : phase === 'repeat'
                    ? '¡Canta! (Escuchando...)'
                    : ''}
            </span>
          </div>
          {activeMidi !== null && (
            <span className="px-2 py-0.5 rounded bg-violet-500/20 text-violet-200 font-mono text-[11px]">
              Guía: {midiToNote(activeMidi)}
            </span>
          )}
        </div>
      )}

      {lastFeedback && (
        <div className="text-[11px] text-zinc-300 font-mono">{lastFeedback}</div>
      )}

      {(extremeLow !== null || extremeHigh !== null || comfortLow !== null || comfortHigh !== null) && (
        <div className="grid grid-cols-2 gap-2 text-[11px]">
          <div className="rounded-lg bg-black/35 border border-white/[0.07] p-2.5">
            <div className="text-zinc-400">Grave logrado</div>
            <div className="font-mono text-white text-sm mt-0.5">
              {extremeLow !== null ? midiToNote(extremeLow) : '—'}
              {comfortLow !== null ? ` (cómodo ${midiToNote(comfortLow)})` : ''}
            </div>
          </div>
          <div className="rounded-lg bg-black/35 border border-white/[0.07] p-2.5">
            <div className="text-zinc-400">Agudo logrado</div>
            <div className="font-mono text-white text-sm mt-0.5">
              {extremeHigh !== null ? midiToNote(extremeHigh) : '—'}
              {comfortHigh !== null ? ` (cómodo ${midiToNote(comfortHigh)})` : ''}
            </div>
          </div>
        </div>
      )}

      {canApply && !running && (
        <button
          type="button"
          onClick={() => onApplyRange(finalLow, finalHigh)}
          className="w-full py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium flex items-center justify-center gap-1.5 transition cursor-pointer"
        >
          <CheckCircle2 className="w-3.5 h-3.5" />
          <span>
            Aplicar y guardar rango ({midiToNote(finalLow)}–{midiToNote(finalHigh)})
          </span>
        </button>
      )}
    </div>
  )
}
