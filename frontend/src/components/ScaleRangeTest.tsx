import { useCallback, useEffect, useRef, useState } from 'react'
import { Play, Square, Mic, RotateCcw, CheckCircle2, Sparkles } from 'lucide-react'
import { midiToFreq, midiToNote, scheduleWarmNote } from '../utils/vocalGymPatterns'
import { startMicPitchMonitor } from '../utils/pitchDetector'

interface ScaleRangeTestProps {
  onApplyRange: (low: number, high: number) => void
}

type TestPhase = 'idle' | 'listen' | 'sing' | 'paused' | 'done'
type Quality = 'comodo' | 'esfuerzo' | 'fuera'

interface SweepStep {
  direction: 'down' | 'up'
  rootMidi: number
  lowNote: number
  highNote: number
  percent: number
  avgClarity: number
  quality: Quality
}

const SCALE_OFFSETS = [0, 2, 4, 5, 4, 2, 0] // 5 notas corta, más ágil para barrer todo el registro
const START_NOTES = [55, 57, 59, 60, 62, 64] // G3, A3, B3, C4, D4, E4
const TUNE_CENTS = 60
const NOTE_HOLD_MS = 240 // cuánto tiempo estable debe escuchar cada nota para darla por cantada
const NOTE_TIMEOUT_MS = 2400 // si no la canta en ~2.4s pasa a la siguiente

function classifyStep(percent: number, avgClarity: number): Quality {
  if (percent >= 70 && avgClarity >= 0.72) return 'comodo'
  if (percent >= 45 && avgClarity >= 0.58) return 'esfuerzo'
  return 'fuera'
}

export function ScaleRangeTest({ onApplyRange }: ScaleRangeTestProps) {
  const [startRoot, setStartRoot] = useState<number>(60) // C4 en el medio
  const [running, setRunning] = useState(false)
  const [phase, setPhase] = useState<TestPhase>('idle')
  const [direction, setDirection] = useState<'down' | 'up'>('down')
  const [currentRoot, setCurrentRoot] = useState<number>(60)
  const [currentNoteIdx, setCurrentNoteIdx] = useState<number>(0)
  const [activeMidi, setActiveMidi] = useState<number | null>(null)
  const [statusMsg, setStatusMsg] = useState<string>('Pulsa "Iniciar test guiado": bajará desde el medio y luego subirá solo.')
  const [micError, setMicError] = useState<string | null>(null)
  const [heardNote, setHeardNote] = useState<string | null>(null)

  const [steps, setSteps] = useState<SweepStep[]>([])
  const [summary, setSummary] = useState<{
    totalLow: number
    totalHigh: number
    comfortLow: number
    comfortHigh: number
  } | null>(null)

  const audioCtxRef = useRef<AudioContext | null>(null)
  const micCleanupRef = useRef<(() => void) | null>(null)
  const timersRef = useRef<number[]>([])
  const runIdRef = useRef(0)
  const failStreakRef = useRef(0)
  const phaseRef = useRef<TestPhase>('idle')
  const stepsRef = useRef<SweepStep[]>([])

  // Estado de escucha activa de la nota actual
  const waitStateRef = useRef<{
    targetMidi: number
    holdMs: number
    lastTickMs: number
    hit: boolean
    clarities: number[]
    resolved: boolean
    onDone: (hit: boolean, clarity: number) => void
  } | null>(null)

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
    waitStateRef.current = null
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
    setHeardNote(null)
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

  const finishTest = useCallback(
    (collected: SweepStep[]) => {
      stopAll()
      setTrackedPhase('done')

      const reached = collected.filter((s) => s.quality !== 'fuera')
      const comfortable = collected.filter((s) => s.quality === 'comodo')

      if (!reached.length) {
        setStatusMsg('No se alcanzó a detectar un rango claro. Prueba en un lugar más silencioso o más cerca del mic.')
        return
      }

      const totalLow = Math.min(...reached.map((s) => s.lowNote))
      const totalHigh = Math.max(...reached.map((s) => s.highNote))
      const comfortLow = comfortable.length ? Math.min(...comfortable.map((s) => s.lowNote)) : totalLow
      const comfortHigh = comfortable.length ? Math.max(...comfortable.map((s) => s.highNote)) : totalHigh

      setSummary({ totalLow, totalHigh, comfortLow, comfortHigh })
      setStatusMsg(
        `Listo: rango total ${midiToNote(totalLow)}–${midiToNote(totalHigh)} · zona cómoda ${midiToNote(comfortLow)}–${midiToNote(comfortHigh)}. Guardado en tu perfil.`
      )
      onApplyRange(totalLow, totalHigh)
    },
    [stopAll, onApplyRange]
  )

  const runPhrase = useCallback(
    (root: number, dir: 'down' | 'up', myRunId: number) => {
      if (runIdRef.current !== myRunId) return
      const ctx = ensureCtx()
      const notes = SCALE_OFFSETS.map((o) => root + o)
      const lowNote = Math.min(...notes)
      const highNote = Math.max(...notes)

      setDirection(dir)
      setCurrentRoot(root)
      setCurrentNoteIdx(0)
      setTrackedPhase('listen')
      setStatusMsg(
        dir === 'down'
          ? `Bajando · Escucha la frase en ${midiToNote(root)}...`
          : `Subiendo · Escucha la frase en ${midiToNote(root)}...`
      )

      // 1) Tocar la frase guía completa primero
      const stepSec = 0.27
      let offset = 0.08
      const baseTime = ctx.currentTime
      notes.forEach((midi, idx) => {
        const isLast = idx === notes.length - 1
        const dur = isLast ? stepSec * 1.5 : stepSec * 0.85
        scheduleWarmNote(ctx, ctx.destination, midiToFreq(midi), baseTime + offset, dur, 0.22)
        timersRef.current.push(
          window.setTimeout(() => {
            if (runIdRef.current !== myRunId) return
            setActiveMidi(midi)
          }, Math.round(offset * 1000))
        )
        offset += isLast ? stepSec * 1.65 : stepSec
      })

      timersRef.current.push(
        window.setTimeout(() => {
          if (runIdRef.current !== myRunId) return
          setActiveMidi(null)
          setTrackedPhase('sing')
          setStatusMsg(
            dir === 'down'
              ? `¡Canta en ${midiToNote(root)}! El programa avanza apenas escucha cada nota.`
              : `¡Canta en ${midiToNote(root)}! El programa avanza apenas escucha cada nota.`
          )

          // 2) Escuchar nota por nota esperando la voz
          let hits = 0
          const noteClarities: number[] = []

          const listenNext = (idx: number) => {
            if (runIdRef.current !== myRunId) return
            if (idx >= notes.length) {
              waitStateRef.current = null
              const percent = Math.round((hits / notes.length) * 100)
              const avgClarity = noteClarities.length
                ? noteClarities.reduce((a, b) => a + b, 0) / noteClarities.length
                : 0
              const quality = classifyStep(percent, avgClarity)

              const step: SweepStep = {
                direction: dir,
                rootMidi: root,
                lowNote,
                highNote,
                percent,
                avgClarity,
                quality,
              }
              stepsRef.current = [...stepsRef.current, step]
              setSteps(stepsRef.current)

              if (quality === 'fuera') {
                failStreakRef.current += 1
              } else {
                failStreakRef.current = 0
              }

              const nextRoot = dir === 'down' ? root - 1 : root + 1
              const hitLimit = dir === 'down' ? nextRoot < 36 : nextRoot + 5 > 84
              const shouldStopDir = failStreakRef.current >= 2 || hitLimit

              if (shouldStopDir && dir === 'down') {
                failStreakRef.current = 0
                setStatusMsg('Límite grave detectado. Volviendo al medio para subir...')
                timersRef.current.push(
                  window.setTimeout(() => {
                    runPhrase(startRoot + 1, 'up', myRunId)
                  }, 1100)
                )
                return
              }

              if (shouldStopDir && dir === 'up') {
                finishTest(stepsRef.current)
                return
              }

              timersRef.current.push(
                window.setTimeout(() => {
                  runPhrase(nextRoot, dir, myRunId)
                }, 550)
              )
              return
            }

            const targetMidi = notes[idx]
            setCurrentNoteIdx(idx)
            setActiveMidi(targetMidi)
            // Pequeña referencia suave para no perder la nota
            scheduleWarmNote(ctx, ctx.destination, midiToFreq(targetMidi), ctx.currentTime + 0.02, 0.28, 0.06)

            let resolved = false
            const resolveNote = (wasHit: boolean, clarity: number) => {
              if (resolved || runIdRef.current !== myRunId) return
              resolved = true
              waitStateRef.current = null
              if (wasHit) hits += 1
              if (clarity > 0) noteClarities.push(clarity)
              timersRef.current.push(window.setTimeout(() => listenNext(idx + 1), 90))
            }

            waitStateRef.current = {
              targetMidi,
              holdMs: 0,
              lastTickMs: performance.now(),
              hit: false,
              clarities: [],
              resolved: false,
              onDone: resolveNote,
            }

            timersRef.current.push(
              window.setTimeout(() => {
                if (!resolved) {
                  const st = waitStateRef.current
                  const avgC = st && st.clarities.length
                    ? st.clarities.reduce((a, b) => a + b, 0) / st.clarities.length
                    : 0
                  resolveNote(false, avgC)
                }
              }, NOTE_TIMEOUT_MS)
            )
          }

          listenNext(0)
        }, Math.round((offset + 0.2) * 1000))
      )
    },
    [startRoot, finishTest]
  )

  const startTest = async () => {
    stopAll()
    setMicError(null)
    setSteps([])
    setSummary(null)
    stepsRef.current = []
    failStreakRef.current = 0

    const myRunId = runIdRef.current
    const cleanup = await startMicPitchMonitor({
      echoCancellation: true,
      onError: (msg) => {
        setMicError(msg)
        stopAll()
      },
      onPitch: (reading) => {
        if (reading && reading.clarity >= 0.6) {
          setHeardNote(reading.noteName)
        }
        const st = waitStateRef.current
        if (!st || st.resolved || phaseRef.current !== 'sing') return

        const now = performance.now()
        const dt = Math.min(180, Math.max(0, now - st.lastTickMs))
        st.lastTickMs = now

        if (!reading || reading.clarity < 0.6) return
        const diffCents = Math.abs((reading.midi - st.targetMidi) * 100)
        if (diffCents <= TUNE_CENTS) {
          st.clarities.push(reading.clarity)
          st.holdMs += dt
          if (st.holdMs >= NOTE_HOLD_MS) {
            const avgC = st.clarities.reduce((a, b) => a + b, 0) / st.clarities.length
            st.resolved = true
            st.onDone(true, avgC)
          }
        } else {
          st.holdMs = Math.max(0, st.holdMs - dt * 0.4)
        }
      },
    })

    if (runIdRef.current !== myRunId) {
      cleanup()
      return
    }
    micCleanupRef.current = cleanup
    setRunning(true)
    runPhrase(startRoot, 'down', myRunId)
  }

  return (
    <div className="glass-card rounded-xl p-4 space-y-3 border border-violet-400/25">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-xs font-semibold text-white flex items-center gap-1.5">
            <Sparkles className="w-3.5 h-3.5 text-violet-300" />
            Test guiado de rango real (automático)
          </h3>
          <p className="text-[11px] text-zinc-400 mt-0.5">
            Parte en el medio, baja hasta tu grave y luego sube hasta tu agudo. Avanza cuando te escucha cantar cada nota.
          </p>
        </div>

        <div className="flex items-center gap-1.5 text-[11px]">
          <span className="text-zinc-400">Medio:</span>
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
          <button
            type="button"
            onClick={() => void startTest()}
            className="px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-medium flex items-center gap-1.5 glow-violet transition cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" />
            <span>{steps.length > 0 ? 'Repetir test guiado' : 'Iniciar test guiado'}</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => finishTest(stepsRef.current)}
            className="px-3.5 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium flex items-center gap-1.5 cursor-pointer"
          >
            <Square className="w-3 h-3" />
            <span>Terminar y calcular</span>
          </button>
        )}

        {!running && steps.length > 0 && (
          <button
            type="button"
            onClick={() => {
              setSteps([])
              setSummary(null)
              setStatusMsg('Pulsa "Iniciar test guiado": bajará desde el medio y luego subirá solo.')
            }}
            className="px-2.5 py-2 rounded-lg bg-black/40 hover:bg-white/[0.06] border border-white/[0.1] text-[11px] text-zinc-400 hover:text-white flex items-center gap-1 cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" /> Limpiar
          </button>
        )}
      </div>

      <div className="rounded-lg bg-black/45 border border-white/[0.08] px-3 py-2.5 space-y-1.5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-zinc-200">
            <Mic className={`w-3.5 h-3.5 ${phase === 'sing' ? 'text-emerald-300 animate-pulse' : 'text-zinc-500'}`} />
            <span>{statusMsg}</span>
          </div>
          {running && activeMidi !== null && (
            <span className="px-2 py-0.5 rounded bg-violet-500/20 text-violet-200 font-mono text-[11px]">
              {direction === 'down' ? '↓' : '↑'} {midiToNote(activeMidi)}
            </span>
          )}
        </div>
        {running && phase === 'sing' && (
          <div className="flex items-center justify-between text-[11px] text-zinc-400 font-mono">
            <span>
              Nota {currentNoteIdx + 1} de {SCALE_OFFSETS.length} en {midiToNote(currentRoot)}
            </span>
            <span>{heardNote ? `Escuchando: ${heardNote}` : 'Escuchando tu voz...'}</span>
          </div>
        )}
      </div>

      {steps.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-[10px] uppercase tracking-wider text-zinc-400">Mapa detectado</div>
          <div className="flex flex-wrap gap-1.5">
            {steps.map((s, idx) => {
              const cls =
                s.quality === 'comodo'
                  ? 'bg-emerald-500/15 border-emerald-400/40 text-emerald-200'
                  : s.quality === 'esfuerzo'
                    ? 'bg-amber-500/15 border-amber-400/40 text-amber-200'
                    : 'bg-rose-500/15 border-rose-400/35 text-rose-200'
              const label =
                s.quality === 'comodo' ? 'Cómodo' : s.quality === 'esfuerzo' ? 'Esfuerzo' : 'No'
              return (
                <span
                  key={`${s.direction}-${s.rootMidi}-${idx}`}
                  className={`px-2 py-0.5 rounded-md border font-mono text-[10px] ${cls}`}
                  title={`${s.direction === 'down' ? 'Bajando' : 'Subiendo'} · ${s.percent}%`}
                >
                  {s.direction === 'down' ? '↓' : '↑'} {midiToNote(s.rootMidi)} · {label}
                </span>
              )
            })}
          </div>
        </div>
      )}

      {summary && (
        <div className="rounded-lg bg-emerald-500/10 border border-emerald-400/35 p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 text-emerald-200">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>
              Total: <strong className="font-mono text-white">{midiToNote(summary.totalLow)}–{midiToNote(summary.totalHigh)}</strong>
              {' · '}
              Cómodo: <strong className="font-mono text-emerald-300">{midiToNote(summary.comfortLow)}–{midiToNote(summary.comfortHigh)}</strong>
            </span>
          </div>
          <span className="text-[10px] text-emerald-200/80">Guardado en tu rango</span>
        </div>
      )}
    </div>
  )
}
