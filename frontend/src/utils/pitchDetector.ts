import { midiToNote } from './vocalGymPatterns'

export interface PitchReading {
  freq: number
  midi: number
  roundedMidi: number
  noteName: string
  cents: number
  clarity: number
  rms: number
}

const MIN_VOCAL_HZ = 65
const MAX_VOCAL_HZ = 1200
const MIN_RMS = 0.015
const YIN_THRESHOLD = 0.15
const YIN_FALLBACK_THRESHOLD = 0.2

export function detectPitchFromBuffer(
  buffer: ArrayLike<number>,
  sampleRate: number
): PitchReading | null {
  const n = buffer.length
  if (n < 512) return null

  let mean = 0
  for (let i = 0; i < n; i++) mean += buffer[i]
  mean /= n

  const centered = new Float32Array(n)
  let sumSq = 0
  for (let i = 0; i < n; i++) {
    const v = buffer[i] - mean
    centered[i] = v
    sumSq += v * v
  }
  const rms = Math.sqrt(sumSq / n)
  if (rms < MIN_RMS) return null

  const minLag = Math.max(2, Math.floor(sampleRate / MAX_VOCAL_HZ))
  const maxLag = Math.min(Math.floor(n / 2) - 2, Math.ceil(sampleRate / MIN_VOCAL_HZ))
  const windowSize = Math.max(256, Math.min(Math.floor(sampleRate * 0.024), n - maxLag - 2))
  if (windowSize < 256 || maxLag <= minLag) return null

  const cmnd = new Float32Array(maxLag + 1)
  cmnd[0] = 1

  let runningSum = 0
  for (let lag = 1; lag <= maxLag; lag++) {
    let acc = 0
    for (let i = 0; i < windowSize; i++) {
      const d = centered[i] - centered[i + lag]
      acc += d * d
    }
    runningSum += acc
    cmnd[lag] = runningSum > 0 ? (acc * lag) / runningSum : 1
  }

  let bestLag = -1
  let bestVal = 1

  for (let lag = minLag; lag <= maxLag; lag++) {
    if (cmnd[lag] < YIN_THRESHOLD) {
      let localLag = lag
      while (localLag + 1 <= maxLag && cmnd[localLag + 1] < cmnd[localLag]) {
        localLag++
      }
      bestLag = localLag
      bestVal = cmnd[localLag]
      break
    }
  }

  if (bestLag === -1) {
    for (let lag = minLag; lag <= maxLag; lag++) {
      if (cmnd[lag] < bestVal) {
        bestVal = cmnd[lag]
        bestLag = lag
      }
    }
    if (bestVal > YIN_FALLBACK_THRESHOLD) return null
  }

  // Si YIN se enganchó en el 2do o 3er armónico (habitual en parlantes de laptop),
  // revisar 2*lag y 3*lag: si el error ahí es claramente mucho menor, usar la fundamental real.
  let candidateLag = bestLag
  for (const mult of [2, 3]) {
    const target = Math.round(bestLag * mult)
    if (target > maxLag) break
    const radius = Math.max(2, Math.round(target * 0.03))
    const lo = Math.max(bestLag + 1, target - radius)
    const hi = Math.min(maxLag, target + radius)
    let localBest = target
    let localMin = cmnd[target]
    for (let lag = lo; lag <= hi; lag++) {
      if (cmnd[lag] < localMin) {
        localMin = cmnd[lag]
        localBest = lag
      }
    }
    if (localMin < cmnd[candidateLag] * 0.55 && localMin < 0.12) {
      candidateLag = localBest
    }
  }
  bestLag = candidateLag
  bestVal = cmnd[bestLag]

  let refinedLag = bestLag
  if (bestLag > minLag && bestLag < maxLag) {
    const s0 = cmnd[bestLag - 1]
    const s1 = cmnd[bestLag]
    const s2 = cmnd[bestLag + 1]
    const denom = 2 * (s0 - 2 * s1 + s2)
    if (Math.abs(denom) > 1e-6) {
      const shift = Math.max(-0.5, Math.min(0.5, (s0 - s2) / denom))
      refinedLag = bestLag + shift
    }
  }

  const freq = sampleRate / refinedLag
  if (!Number.isFinite(freq) || freq < MIN_VOCAL_HZ || freq > MAX_VOCAL_HZ) {
    return null
  }

  const midi = 69 + 12 * Math.log2(freq / 440)
  const roundedMidi = Math.round(midi)
  const cents = Math.round((midi - roundedMidi) * 100)
  const clarity = Math.max(0, Math.min(1, 1 - bestVal))

  return {
    freq,
    midi,
    roundedMidi,
    noteName: midiToNote(roundedMidi),
    cents,
    clarity,
    rms,
  }
}

export async function startMicPitchMonitor(options: {
  onPitch: (reading: PitchReading | null) => void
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
      options.onError?.('Permiso de micrófono denegado. Habilítalo en el ícono de candado del navegador.')
    } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      options.onError?.('No se detectó ningún micrófono disponible.')
    } else {
      options.onError?.('No se pudo abrir el micrófono.')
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
  analyser.fftSize = ctx.sampleRate > 60000 ? 4096 : 2048
  analyser.smoothingTimeConstant = 0
  source.connect(analyser)

  const buffer = new Float32Array(new ArrayBuffer(analyser.fftSize * 4))
  let stopped = false
  let rafId = 0
  let lastEmit = 0

  const loop = (now: number) => {
    if (stopped) return
    if (now - lastEmit >= 45) {
      lastEmit = now
      analyser.getFloatTimeDomainData(buffer)
      const reading = detectPitchFromBuffer(buffer, ctx.sampleRate)
      options.onPitch(reading)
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
