import { midiToNote } from './vocalGymPatterns'

export type BreathSound = 'sss' | 'zzz'
export type BreathContext = 'frio' | 'calentada' | 'cansada'
export type ComfortZone = 'auto' | 'low' | 'mid' | 'high'

export interface BreathRecord {
  id: string
  seconds: number
  date: string
  sound?: BreathSound
  context?: BreathContext
  stabilityPct?: number
  stabilityLabel?: 'Muy pareja' | 'Aceptable' | 'Irregular'
  dropouts?: number
  curve?: number[]
}

export interface RangeHistoryEntry {
  id: string
  low: number
  high: number
  spanSemitones: number
  date: string
}

export interface RangePreferences {
  comfortZone: ComfortZone
  mixBridgeMidi: number | null
}

export type BreathLevelColor = 'amber' | 'sky' | 'emerald' | 'violet'

export interface BreathInterpretation {
  level: string
  color: BreathLevelColor
  description: string
  tip: string
}

export interface BreathStats {
  count: number
  best: number
  avg: number
  latest: number
  deltaFromAvg: number | null
  consistencyLabel: string | null
}

export interface SZRatioInfo {
  sSeconds: number
  zSeconds: number
  ratio: number
  label: string
  color: BreathLevelColor
  note: string
}

export interface BreathStabilityResult {
  stabilityPct: number
  stabilityLabel: 'Muy pareja' | 'Aceptable' | 'Irregular'
  dropouts: number
  sampleCount: number
  curve: number[]
}

export interface VoiceTypeRef {
  id: string
  label: string
  low: number
  high: number
  lowerBridge: [number, number]
  upperBridge: [number, number]
}

export interface VocalRangeInterpretation {
  lowMidi: number
  highMidi: number
  spanSemitones: number
  spanLabel: string
  comfortLow: number
  comfortHigh: number
  comfortSpanLabel: string
  closestTypes: { ref: VoiceTypeRef; score: number }[]
  lowerBridge: [number, number]
  upperBridge: [number, number]
  lowerBridgeLabel: string
  upperBridgeLabel: string
  usedManualComfort: boolean
}

export const RANGE_HISTORY_KEY = 'auralis_vocal_gym_range_history_v1'
export const RANGE_PREFS_KEY = 'auralis_vocal_gym_range_prefs_v1'

export const BREATH_CONTEXT_LABELS: Record<BreathContext, string> = {
  frio: 'En frío',
  calentada: 'Post-calentamiento',
  cansada: 'Cansada',
}

export const VOICE_TYPE_REFS: VoiceTypeRef[] = [
  {
    id: 'bajo',
    label: 'Bajo',
    low: 40,
    high: 64,
    lowerBridge: [52, 56],
    upperBridge: [57, 60],
  },
  {
    id: 'baritono',
    label: 'Barítono',
    low: 45,
    high: 69,
    lowerBridge: [54, 58],
    upperBridge: [59, 63],
  },
  {
    id: 'tenor',
    label: 'Tenor',
    low: 48,
    high: 72,
    lowerBridge: [57, 61],
    upperBridge: [62, 66],
  },
  {
    id: 'contralto',
    label: 'Contralto',
    low: 53,
    high: 77,
    lowerBridge: [55, 60],
    upperBridge: [72, 76],
  },
  {
    id: 'mezzo',
    label: 'Mezzo-soprano',
    low: 57,
    high: 81,
    lowerBridge: [57, 61],
    upperBridge: [73, 77],
  },
  {
    id: 'soprano',
    label: 'Soprano',
    low: 60,
    high: 84,
    lowerBridge: [60, 64],
    upperBridge: [75, 79],
  },
]

export function interpretBreath(seconds: number): BreathInterpretation {
  if (seconds < 15) {
    return {
      level: 'Base en desarrollo',
      color: 'amber',
      description: 'Etapa inicial de dosificación. Suele ocurrir cuando el aire sale muy rápido al comienzo.',
      tip: 'Inhala suave expandiendo costillas (sin subir hombros) y arranca liviana y pareja.',
    }
  }
  if (seconds < 25) {
    return {
      level: 'Control intermedio',
      color: 'sky',
      description: 'Margen generalmente funcional para frases pop estándar y estrofas de duración media.',
      tip: 'Enfócate en mantener la misma intensidad desde el segundo 1 hasta el final sin empujar el último tramo.',
    }
  }
  if (seconds < 35) {
    return {
      level: 'Buen manejo del apoyo',
      color: 'emerald',
      description: 'Suele dar buena holgura para dosificar dinámicas y sostener frases largas con calma.',
      tip: 'Alterna un intento suave y otro medio intentando que ambos mantengan un flujo parejo.',
    }
  }
  return {
    level: 'Control muy sólido',
    color: 'violet',
    description: 'Margen amplio de control aéreo. El foco pasa a preservar relajación y soltura.',
    tip: 'Evita exprimir el último residuo de aire si notas tensión en garganta, mandíbula o mareo.',
  }
}

export function computeBreathStats(records: BreathRecord[]): BreathStats {
  if (!records.length) {
    return {
      count: 0,
      best: 0,
      avg: 0,
      latest: 0,
      deltaFromAvg: null,
      consistencyLabel: null,
    }
  }
  const values = records.map((r) => r.seconds)
  const best = Math.max(...values)
  const avg = values.reduce((acc, v) => acc + v, 0) / values.length
  const latest = values[0]
  const deltaFromAvg = records.length >= 2 ? latest - avg : null

  let consistencyLabel: string | null = null
  if (records.length >= 3) {
    const variance = values.reduce((acc, v) => acc + Math.pow(v - avg, 2), 0) / values.length
    const std = Math.sqrt(variance)
    const cv = std / Math.max(avg, 0.1)
    if (cv <= 0.12) consistencyLabel = 'Muy consistente'
    else if (cv <= 0.24) consistencyLabel = 'Variación moderada'
    else consistencyLabel = 'Irregular'
  }

  return {
    count: records.length,
    best,
    avg,
    latest,
    deltaFromAvg,
    consistencyLabel,
  }
}

export function computeSZRatio(records: BreathRecord[]): SZRatioInfo | null {
  const latestS = records.find((r) => (r.sound || 'sss') === 'sss')
  const latestZ = records.find((r) => r.sound === 'zzz')
  if (!latestS || !latestZ || latestZ.seconds <= 0) return null

  const ratio = latestS.seconds / latestZ.seconds
  if (ratio >= 0.8 && ratio <= 1.25) {
    return {
      sSeconds: latestS.seconds,
      zSeconds: latestZ.seconds,
      ratio,
      label: 'Equilibrado',
      color: 'emerald',
      note: 'Buen balance orientativo entre flujo de aire ("sss") y cierre vocal ("zzz").',
    }
  }
  if (ratio > 1.25 && ratio <= 1.45) {
    return {
      sSeconds: latestS.seconds,
      zSeconds: latestZ.seconds,
      ratio,
      label: 'Levemente airoso',
      color: 'amber',
      note: 'Tu "zzz" duró un poco menos que tu "sss". Prueba hacerla más suave, sin apretar.',
    }
  }
  if (ratio > 1.45) {
    return {
      sSeconds: latestS.seconds,
      zSeconds: latestZ.seconds,
      ratio,
      label: 'Posible escape / fatiga',
      color: 'amber',
      note: 'Relación alta: suele aparecer con aire sobrante o cansancio vocal ese día (solo orientativo, no diagnóstico).',
    }
  }
  return {
    sSeconds: latestS.seconds,
    zSeconds: latestZ.seconds,
    ratio,
    label: 'Cierre firme',
    color: 'sky',
    note: 'Tu "zzz" superó bastante a tu "sss". Vigila que no estés comprimiendo la garganta.',
  }
}

function median(values: number[]): number {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
}

function downsampleCurve(values: number[], targetPoints = 28): number[] {
  if (!values.length) return []
  let max = 0
  for (let i = 0; i < values.length; i++) if (values[i] > max) max = values[i]
  if (max <= 1e-6) return []

  const points: number[] = []
  const bucket = values.length / targetPoints
  for (let p = 0; p < targetPoints; p++) {
    const start = Math.floor(p * bucket)
    const end = Math.max(start + 1, Math.min(values.length, Math.floor((p + 1) * bucket)))
    let sum = 0
    for (let i = start; i < end; i++) sum += values[i]
    const norm = Math.round(((sum / (end - start)) / max) * 100)
    points.push(Math.max(0, Math.min(100, norm)))
  }
  return points
}

export function evaluateBreathStability(
  samples: number[],
  noiseFloor = 0
): BreathStabilityResult | null {
  if (samples.length < 12) return null
  const adjusted = samples.map((v) => Math.max(0, v - noiseFloor * 0.9))
  const trimmed = adjusted.length >= 20 ? adjusted.slice(5, adjusted.length - 4) : adjusted
  let peak = 0
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] > peak) peak = trimmed[i]
  }
  if (peak < 0.005) return null

  const activeFloor = Math.max(0.0025, peak * 0.22)
  const activeVals = trimmed.filter((v) => v >= activeFloor)
  if (activeVals.length < 6) return null

  const activeMed = median(activeVals)
  const dropFloor = Math.max(0.002, activeMed * 0.28)
  let dropouts = 0
  let lowRun = 0
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] < dropFloor) {
      lowRun += 1
      if (lowRun === 2) dropouts += 1
    } else {
      lowRun = 0
    }
  }

  const mean = trimmed.reduce((acc, v) => acc + v, 0) / trimmed.length
  const variance = trimmed.reduce((acc, v) => acc + Math.pow(v - mean, 2), 0) / trimmed.length
  const std = Math.sqrt(variance)
  const cv = std / Math.max(mean, 1e-6)

  const rawPct = 100 - cv * 140 - dropouts * 10
  const stabilityPct = Math.round(Math.max(10, Math.min(100, rawPct)))
  const stabilityLabel: BreathStabilityResult['stabilityLabel'] =
    stabilityPct >= 75 ? 'Muy pareja' : stabilityPct >= 50 ? 'Aceptable' : 'Irregular'

  return {
    stabilityPct,
    stabilityLabel,
    dropouts,
    sampleCount: trimmed.length,
    curve: downsampleCurve(trimmed, 28),
  }
}

export function formatSpanLabel(spanSemitones: number): string {
  const safe = Math.max(0, Math.round(spanSemitones))
  const octaves = Math.floor(safe / 12)
  const rem = safe % 12
  const parts: string[] = []
  if (octaves > 0) parts.push(`${octaves} ${octaves === 1 ? 'octava' : 'octavas'}`)
  if (rem > 0) parts.push(`${rem} ${rem === 1 ? 'semitono' : 'semitonos'}`)
  if (!parts.length) return '0 semitonos'
  return `${parts.join(' y ')} (${safe} st)`
}

export function interpretVocalRange(
  lowMidi: number,
  highMidi: number,
  prefs?: Partial<RangePreferences>
): VocalRangeInterpretation {
  const safeLow = Math.max(36, Math.min(83, Math.round(lowMidi)))
  const safeHigh = Math.max(safeLow + 1, Math.min(84, Math.round(highMidi)))
  const spanSemitones = safeHigh - safeLow
  const comfortZone: ComfortZone = prefs?.comfortZone ?? 'auto'
  const mixBridgeMidi = typeof prefs?.mixBridgeMidi === 'number' ? prefs.mixBridgeMidi : null

  let trimLow = 0
  let trimHigh = 0
  if (spanSemitones >= 18) {
    trimLow = 2
    trimHigh = 2
  } else if (spanSemitones >= 12) {
    trimLow = 1
    trimHigh = 2
  } else if (spanSemitones >= 8) {
    trimLow = 1
    trimHigh = 1
  }
  const comfortLow = safeLow + trimLow
  const comfortHigh = Math.max(comfortLow + 1, safeHigh - trimHigh)

  // Ajustar el centro de tesitura según dónde el usuario se siente más cómodo cantando
  let centerBias = 0
  if (comfortZone === 'low') centerBias = -2.2
  else if (comfortZone === 'mid') centerBias = 1.6
  else if (comfortZone === 'high') centerBias = 4.0

  const userMid = (safeLow + safeHigh) / 2 + centerBias
  const scored = VOICE_TYPE_REFS.map((ref) => {
    const overlap = Math.max(0, Math.min(safeHigh, ref.high) - Math.max(safeLow, ref.low))
    const covUser = overlap / Math.max(1, spanSemitones)
    const covRef = overlap / Math.max(1, ref.high - ref.low)
    const refMid = (ref.low + ref.high) / 2
    let score = covUser * 0.45 + covRef * 0.55 - Math.abs(userMid - refMid) * 0.045

    if (mixBridgeMidi !== null) {
      const bridgeCenter = (ref.lowerBridge[0] + ref.lowerBridge[1]) / 2
      score -= Math.abs(mixBridgeMidi - bridgeCenter) * 0.035
    }
    return { ref, score }
  }).sort((a, b) => b.score - a.score)

  const closestTypes =
    scored.length > 1 && scored[1].score >= scored[0].score - 0.18
      ? [scored[0], scored[1]]
      : [scored[0]]

  const primary = closestTypes[0].ref
  const lowerBridge: [number, number] =
    mixBridgeMidi !== null ? [mixBridgeMidi - 1, mixBridgeMidi + 1] : primary.lowerBridge
  const upperBridge = primary.upperBridge

  return {
    lowMidi: safeLow,
    highMidi: safeHigh,
    spanSemitones,
    spanLabel: formatSpanLabel(spanSemitones),
    comfortLow,
    comfortHigh,
    comfortSpanLabel: formatSpanLabel(comfortHigh - comfortLow),
    closestTypes,
    lowerBridge,
    upperBridge,
    lowerBridgeLabel: `${midiToNote(lowerBridge[0])}–${midiToNote(lowerBridge[1])}`,
    upperBridgeLabel: `${midiToNote(upperBridge[0])}–${midiToNote(upperBridge[1])}`,
    usedManualComfort: comfortZone !== 'auto' || mixBridgeMidi !== null,
  }
}

export function loadRangeHistory(): RangeHistoryEntry[] {
  try {
    const raw = localStorage.getItem(RANGE_HISTORY_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter(
        (it): it is RangeHistoryEntry =>
          it &&
          typeof it.id === 'string' &&
          typeof it.low === 'number' &&
          typeof it.high === 'number' &&
          it.high > it.low
      )
      .slice(0, 12)
  } catch {
    return []
  }
}

export function loadRangePreferences(): RangePreferences {
  try {
    const raw = localStorage.getItem(RANGE_PREFS_KEY)
    if (!raw) return { comfortZone: 'auto', mixBridgeMidi: null }
    const parsed = JSON.parse(raw) as Partial<RangePreferences>
    const cz: ComfortZone =
      parsed.comfortZone === 'low' || parsed.comfortZone === 'mid' || parsed.comfortZone === 'high'
        ? parsed.comfortZone
        : 'auto'
    const mix =
      typeof parsed.mixBridgeMidi === 'number' && parsed.mixBridgeMidi >= 48 && parsed.mixBridgeMidi <= 76
        ? parsed.mixBridgeMidi
        : null
    return { comfortZone: cz, mixBridgeMidi: mix }
  } catch {
    return { comfortZone: 'auto', mixBridgeMidi: null }
  }
}

export function appendRangeHistory(
  prev: RangeHistoryEntry[],
  low: number,
  high: number
): RangeHistoryEntry[] {
  const today = new Date().toLocaleDateString('es-CL', { day: '2-digit', month: 'short' })
  if (prev.length > 0 && prev[0].low === low && prev[0].high === high && prev[0].date === today) {
    return prev
  }
  const entry: RangeHistoryEntry = {
    id: `${Date.now()}`,
    low,
    high,
    spanSemitones: high - low,
    date: today,
  }
  return [entry, ...prev].slice(0, 12)
}

export async function calibrateAmbientNoise(durationMs = 1500): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const samples: number[] = []
    let finished = false
    let cleanupFn: (() => void) | null = null

    const finish = () => {
      if (finished) return
      finished = true
      if (cleanupFn) cleanupFn()
      if (!samples.length) {
        resolve(0)
        return
      }
      resolve(median(samples))
    }

    void startBreathRmsMonitor({
      onLevel: (rms) => {
        if (!finished) samples.push(rms)
      },
      onError: (msg) => {
        if (!finished) {
          finished = true
          reject(new Error(msg))
        }
      },
    }).then((cleanup) => {
      if (finished) {
        cleanup()
        return
      }
      cleanupFn = cleanup
      window.setTimeout(finish, durationMs)
    })
  })
}

export async function startBreathRmsMonitor(options: {
  onLevel: (rms: number) => void
  onError?: (message: string) => void
}): Promise<() => void> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    options.onError?.('El micrófono requiere HTTPS o localhost en este navegador.')
    return () => {}
  }

  let stream: MediaStream
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    })
  } catch (err) {
    const name = err instanceof Error ? err.name : ''
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      options.onError?.('Permiso de micrófono denegado para medir estabilidad.')
    } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      options.onError?.('No se detectó ningún micrófono disponible.')
    } else {
      options.onError?.('No se pudo abrir el micrófono para medir la estabilidad.')
    }
    return () => {}
  }

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
  const ctx = new AudioCtx()
  if (ctx.state === 'suspended') {
    await ctx.resume().catch(() => {})
  }

  const source = ctx.createMediaStreamSource(stream)
  const analyser = ctx.createAnalyser()
  analyser.fftSize = 1024
  analyser.smoothingTimeConstant = 0.25
  source.connect(analyser)

  const buffer = new Float32Array(new ArrayBuffer(analyser.fftSize * 4))
  let stopped = false
  let rafId = 0
  let lastEmit = 0

  const loop = (now: number) => {
    if (stopped) return
    if (now - lastEmit >= 70) {
      lastEmit = now
      analyser.getFloatTimeDomainData(buffer)
      let sumSq = 0
      for (let i = 0; i < buffer.length; i++) {
        const v = buffer[i]
        sumSq += v * v
      }
      options.onLevel(Math.sqrt(sumSq / buffer.length))
    }
    rafId = requestAnimationFrame(loop)
  }

  rafId = requestAnimationFrame(loop)

  return () => {
    if (stopped) return
    stopped = true
    cancelAnimationFrame(rafId)
    try {
      source.disconnect()
    } catch {
      // ignore
    }
    stream.getTracks().forEach((t) => t.stop())
    void ctx.close().catch(() => {})
  }
}
