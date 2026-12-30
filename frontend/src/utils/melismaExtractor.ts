import { detectPitchFromBuffer } from './pitchDetector'
import { midiToNote } from './vocalGymPatterns'

export type StereoMode = 'mid_strict' | 'mix'
export type BackingRisk = 'low' | 'medium' | 'high'

export interface ExtractedMelisma {
  id: string
  startSec: number
  endSec: number
  notes: number[]
  rootMidi: number
  offsets: number[]
  degrees: string
  avgClarity: number
  sideRatioAvg: number
  backingRisk: BackingRisk
  estimatedBpm: number
}

export interface SavedCustomRiff {
  id: string
  name: string
  rootMidi: number
  notes: number[]
  offsets: number[]
  degrees: string
  clarityPct: number
  estimatedBpm: number
  sourceName?: string
  createdAt: string
}

export interface ExtractOptions {
  startSec?: number
  endSec?: number
  stereoMode?: StereoMode
  sideThreshold?: number
  minClarity?: number
  minNoteMs?: number
  minNotes?: number
  maxGapMs?: number
  onProgress?: (pct: number) => void
}

export interface ExtractResult {
  melismas: ExtractedMelisma[]
  isStereo: boolean
  scannedSec: number
  wideFramesPct: number
}

interface RawFrame {
  timeSec: number
  midi: number | null
  clarity: number
  sideRatio: number
  flaggedWide: boolean
}

interface NoteCluster {
  startSec: number
  endSec: number
  durationMs: number
  midi: number
  avgClarity: number
  avgSideRatio: number
}

const DEGREE_LABELS = ['1', '♭2', '2', '♭3', '3', '4', '♭5', '5', '♭6', '6', '♭7', '7'] as const

export function formatDegrees(offsets: number[]): string {
  return offsets
    .map((off) => {
      if (off === 0) return '1'
      if (off === 12) return '8'
      if (off === -12) return '8↓'
      const norm = ((off % 12) + 12) % 12
      const arrow = off > 12 ? '↑' : off < 0 ? '↓' : ''
      return `${DEGREE_LABELS[norm]}${arrow}`
    })
    .join(' · ')
}

export function formatTimeMMSS(sec: number): string {
  const s = Math.max(0, sec)
  const mm = Math.floor(s / 60)
  const rem = s - mm * 60
  return `${mm}:${rem.toFixed(1).padStart(4, '0')}`
}

function median(values: number[]): number {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
}

function applyVocalBandFilter(samples: Float32Array, sampleRate: number): Float32Array {
  const out = new Float32Array(samples.length)
  const dt = 1 / sampleRate
  const hpRc = 1 / (2 * Math.PI * 70)
  const hpAlpha = hpRc / (hpRc + dt)
  const lpRc = 1 / (2 * Math.PI * 1500)
  const lpAlpha = dt / (lpRc + dt)

  let prevIn = 0
  let prevHp = 0
  let prevLp = 0
  for (let i = 0; i < samples.length; i++) {
    const x = samples[i]
    const hp = hpAlpha * (prevHp + x - prevIn)
    prevIn = x
    prevHp = hp
    prevLp = prevLp + lpAlpha * (hp - prevLp)
    out[i] = prevLp
  }
  return out
}

function computeRms(data: Float32Array, start: number, len: number): number {
  let sum = 0
  const end = Math.min(data.length, start + len)
  const count = Math.max(1, end - start)
  for (let i = start; i < end; i++) {
    const v = data[i]
    sum += v * v
  }
  return Math.sqrt(sum / count)
}

function finalizeCandidate(
  clusters: NoteCluster[],
  index: number,
  isStereo: boolean
): ExtractedMelisma | null {
  if (clusters.length < 3) return null
  const notes = clusters.map((c) => c.midi)
  const uniqueCount = new Set(notes).size
  const span = Math.max(...notes) - Math.min(...notes)
  if (uniqueCount < 3 || span < 2) return null

  const rootMidi = notes[0]
  const offsets = notes.map((n) => n - rootMidi)
  const totalFramesWeight = clusters.reduce((acc, c) => acc + Math.max(1, c.durationMs), 0)
  const avgClarity =
    clusters.reduce((acc, c) => acc + c.avgClarity * Math.max(1, c.durationMs), 0) /
    totalFramesWeight
  const sideRatioAvg =
    clusters.reduce((acc, c) => acc + c.avgSideRatio * Math.max(1, c.durationMs), 0) /
    totalFramesWeight

  let backingRisk: BackingRisk = 'high'
  if (avgClarity >= 0.78 && (!isStereo || sideRatioAvg <= 0.42)) {
    backingRisk = 'low'
  } else if (avgClarity >= 0.65 && (!isStereo || sideRatioAvg <= 0.68)) {
    backingRisk = 'medium'
  }

  const durationsSec = clusters.map((c) => Math.max(0.06, c.durationMs / 1000))
  const medNoteSec = median(durationsSec)
  // Asumimos corcheas como referencia práctica para practicar con el metrónomo de Vocal Gym
  const rawBpm = 30 / Math.max(0.14, Math.min(0.65, medNoteSec))
  const estimatedBpm = Math.max(50, Math.min(180, Math.round(rawBpm / 2) * 2))

  return {
    id: `mel_${index}_${Math.round(clusters[0].startSec * 100)}`,
    startSec: clusters[0].startSec,
    endSec: clusters[clusters.length - 1].endSec,
    notes,
    rootMidi,
    offsets,
    degrees: formatDegrees(offsets),
    avgClarity,
    sideRatioAvg,
    backingRisk,
    estimatedBpm,
  }
}

export function buildRiffFromMelisma(
  melisma: ExtractedMelisma,
  sourceName: string,
  customName?: string
): SavedCustomRiff {
  const safeNotes = melisma.notes.map((n) => Math.max(36, Math.min(84, Math.round(n))))
  const rootMidi = safeNotes[0]
  const offsets = safeNotes.map((n) => n - rootMidi)
  const cleanSource = sourceName.replace(/\.[^/.]+$/, '').slice(0, 28)
  return {
    id: `custom_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name:
      customName?.trim() ||
      `Riff ${midiToNote(rootMidi)} (${formatTimeMMSS(melisma.startSec)})`,
    rootMidi,
    notes: safeNotes,
    offsets,
    degrees: formatDegrees(offsets),
    clarityPct: Math.round(melisma.avgClarity * 100),
    estimatedBpm: melisma.estimatedBpm,
    sourceName: cleanSource,
    createdAt: new Date().toISOString(),
  }
}

export async function analyzeMelismasFromBuffer(
  buffer: AudioBuffer,
  options: ExtractOptions = {}
): Promise<ExtractResult> {
  const sr = buffer.sampleRate
  const isStereo = buffer.numberOfChannels >= 2
  const startSec = Math.max(0, Math.min(buffer.duration - 0.5, options.startSec ?? 0))
  const endSec = Math.max(startSec + 0.5, Math.min(buffer.duration, options.endSec ?? buffer.duration))
  const stereoMode: StereoMode = options.stereoMode ?? (isStereo ? 'mid_strict' : 'mix')
  const sideThreshold = options.sideThreshold ?? 0.55
  const minClarity = options.minClarity ?? 0.62
  const minNoteMs = options.minNoteMs ?? 55
  const minNotes = options.minNotes ?? 4
  const maxGapMs = options.maxGapMs ?? 260

  const startSample = Math.floor(startSec * sr)
  const endSample = Math.min(buffer.length, Math.ceil(endSec * sr))
  const sliceLen = endSample - startSample
  if (sliceLen < sr * 0.4) {
    return { melismas: [], isStereo, scannedSec: sliceLen / sr, wideFramesPct: 0 }
  }

  // Downsample solo para análisis YIN (~16 kHz); la reproducción usa el AudioBuffer original
  const factor = Math.max(1, Math.min(Math.floor(sr / 12000), Math.round(sr / 16000)))
  const analysisSr = sr / factor
  const outLen = Math.floor(sliceLen / factor)

  const chL = buffer.getChannelData(0)
  const chR = isStereo ? buffer.getChannelData(1) : null

  const midRaw = new Float32Array(outLen)
  const sideRaw = chR ? new Float32Array(outLen) : null

  for (let i = 0; i < outLen; i++) {
    const base = startSample + i * factor
    let sumM = 0
    let sumS = 0
    for (let k = 0; k < factor; k++) {
      const l = chL[base + k]
      if (chR) {
        const r = chR[base + k]
        sumM += 0.5 * (l + r)
        sumS += 0.5 * (l - r)
      } else {
        sumM += l
      }
    }
    midRaw[i] = sumM / factor
    if (sideRaw) sideRaw[i] = sumS / factor
  }

  const midFiltered = applyVocalBandFilter(midRaw, analysisSr)
  const sideFiltered = sideRaw ? applyVocalBandFilter(sideRaw, analysisSr) : null

  let peakMid = 0
  for (let i = 0; i < midFiltered.length; i++) {
    const a = Math.abs(midFiltered[i])
    if (a > peakMid) peakMid = a
  }
  const normScale = peakMid > 1e-4 ? 0.85 / peakMid : 1
  for (let i = 0; i < midFiltered.length; i++) midFiltered[i] *= normScale
  if (sideFiltered) {
    for (let i = 0; i < sideFiltered.length; i++) sideFiltered[i] *= normScale
  }

  const frameLen = analysisSr > 24000 ? 2048 : 1024
  const hopSamples = Math.max(1, Math.round(analysisSr * 0.02))
  const totalFrames = Math.max(0, Math.floor((midFiltered.length - frameLen) / hopSamples))
  if (totalFrames < 10) {
    return { melismas: [], isStereo, scannedSec: sliceLen / sr, wideFramesPct: 0 }
  }

  // Umbral adaptativo de silencio para no perder runs suaves
  const rmsSamples: number[] = []
  const sampleStep = Math.max(1, Math.floor(totalFrames / 250))
  for (let f = 0; f < totalFrames; f += sampleStep) {
    rmsSamples.push(computeRms(midFiltered, f * hopSamples, frameLen))
  }
  rmsSamples.sort((a, b) => a - b)
  const p90 = rmsSamples[Math.floor(rmsSamples.length * 0.9)] ?? 0.1
  const noiseGate = Math.max(0.018, p90 * 0.14)

  const frames: RawFrame[] = []
  let activeFrames = 0
  let wideFrames = 0

  for (let f = 0; f < totalFrames; f++) {
    const offset = f * hopSamples
    const timeSec = startSec + offset / analysisSr
    const midRms = computeRms(midFiltered, offset, frameLen)

    if (midRms < noiseGate) {
      frames.push({ timeSec, midi: null, clarity: 0, sideRatio: 0, flaggedWide: false })
    } else {
      activeFrames += 1
      const sideRms = sideFiltered ? computeRms(sideFiltered, offset, frameLen) : 0
      const sideRatio = sideRms / Math.max(midRms, 1e-5)
      const isWide = isStereo && sideRatio > sideThreshold
      if (isWide) wideFrames += 1

      if (stereoMode === 'mid_strict' && isWide) {
        frames.push({ timeSec, midi: null, clarity: 0, sideRatio, flaggedWide: true })
      } else {
        const reading = detectPitchFromBuffer(
          midFiltered.subarray(offset, offset + frameLen),
          analysisSr
        )
        if (
          reading &&
          reading.clarity >= minClarity &&
          reading.roundedMidi >= 36 &&
          reading.roundedMidi <= 84
        ) {
          frames.push({
            timeSec,
            midi: reading.midi,
            clarity: reading.clarity,
            sideRatio,
            flaggedWide: isWide,
          })
        } else {
          frames.push({ timeSec, midi: null, clarity: reading?.clarity ?? 0, sideRatio, flaggedWide: isWide })
        }
      }
    }

    if (f % 300 === 0) {
      options.onProgress?.(Math.min(92, Math.round((f / totalFrames) * 90)))
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
  }

  // Suavizado mediana de 3 frames (~60 ms) para quitar picos aislados sin borrar runs rápidos
  const smoothedMidi: (number | null)[] = frames.map((fr, idx) => {
    if (fr.midi === null) return null
    const win: number[] = [fr.midi]
    const prev = frames[idx - 1]
    const next = frames[idx + 1]
    if (prev && prev.midi !== null) win.push(prev.midi)
    if (next && next.midi !== null) win.push(next.midi)
    return median(win)
  })

  // Agrupar frames consecutivos en notas (absorbiendo vibrato ±0.65 st)
  const rawClusters: NoteCluster[] = []
  let cur: {
    startSec: number
    endSec: number
    midis: number[]
    clarities: number[]
    sideRatios: number[]
    center: number
  } | null = null

  const flushCluster = () => {
    if (!cur) return
    const durMs = (cur.endSec - cur.startSec) * 1000
    if (durMs >= minNoteMs) {
      const avgClarity = cur.clarities.reduce((a, b) => a + b, 0) / cur.clarities.length
      const avgSideRatio = cur.sideRatios.reduce((a, b) => a + b, 0) / cur.sideRatios.length
      rawClusters.push({
        startSec: cur.startSec,
        endSec: cur.endSec,
        durationMs: durMs,
        midi: Math.round(median(cur.midis)),
        avgClarity,
        avgSideRatio,
      })
    }
    cur = null
  }

  const hopSec = hopSamples / analysisSr
  for (let i = 0; i < frames.length; i++) {
    const m = smoothedMidi[i]
    const fr = frames[i]
    if (m === null) {
      flushCluster()
      continue
    }
    if (!cur) {
      cur = {
        startSec: fr.timeSec,
        endSec: fr.timeSec + hopSec,
        midis: [m],
        clarities: [fr.clarity],
        sideRatios: [fr.sideRatio],
        center: m,
      }
      continue
    }
    const gapMs = (fr.timeSec - cur.endSec) * 1000
    if (gapMs <= 45 && Math.abs(m - cur.center) <= 0.65) {
      cur.endSec = fr.timeSec + hopSec
      cur.midis.push(m)
      cur.clarities.push(fr.clarity)
      cur.sideRatios.push(fr.sideRatio)
      cur.center = median(cur.midis)
    } else {
      flushCluster()
      cur = {
        startSec: fr.timeSec,
        endSec: fr.timeSec + hopSec,
        midis: [m],
        clarities: [fr.clarity],
        sideRatios: [fr.sideRatio],
        center: m,
      }
    }
  }
  flushCluster()

  // Unir notas contiguas iguales separadas por un vibrato o corte mínimo (<85 ms)
  const mergedClusters: NoteCluster[] = []
  for (const cl of rawClusters) {
    const prev = mergedClusters[mergedClusters.length - 1]
    if (prev && prev.midi === cl.midi && (cl.startSec - prev.endSec) * 1000 <= 85) {
      const wPrev = Math.max(1, prev.durationMs)
      const wCur = Math.max(1, cl.durationMs)
      prev.endSec = cl.endSec
      prev.durationMs = (prev.endSec - prev.startSec) * 1000
      prev.avgClarity = (prev.avgClarity * wPrev + cl.avgClarity * wCur) / (wPrev + wCur)
      prev.avgSideRatio = (prev.avgSideRatio * wPrev + cl.avgSideRatio * wCur) / (wPrev + wCur)
    } else {
      mergedClusters.push({ ...cl })
    }
  }

  // Agrupar notas en frases y separar alrededor de notas largas sostenidas (>=520 ms)
  const phrases: NoteCluster[][] = []
  let activePhrase: NoteCluster[] = []

  const pushPhrase = () => {
    if (activePhrase.length >= minNotes) phrases.push(activePhrase)
    activePhrase = []
  }

  for (const cl of mergedClusters) {
    const prev = activePhrase[activePhrase.length - 1]
    if (prev && (cl.startSec - prev.endSec) * 1000 > maxGapMs) {
      pushPhrase()
    }
    activePhrase.push(cl)
    if (activePhrase.length >= 16) {
      pushPhrase()
    } else if (cl.durationMs >= 520 && activePhrase.length >= minNotes) {
      pushPhrase()
    }
  }
  pushPhrase()

  const candidates: ExtractedMelisma[] = []
  phrases.forEach((phrase, idx) => {
    const cand = finalizeCandidate(phrase, idx + 1, isStereo)
    if (cand) candidates.push(cand)
  })

  // Priorizar los más limpios (bajo riesgo de coros) y luego más ricos en notas
  const riskWeight: Record<BackingRisk, number> = { low: 2, medium: 1, high: 0 }
  candidates.sort((a, b) => {
    const scoreA = riskWeight[a.backingRisk] * 2 + a.avgClarity + Math.min(a.notes.length, 10) * 0.08
    const scoreB = riskWeight[b.backingRisk] * 2 + b.avgClarity + Math.min(b.notes.length, 10) * 0.08
    return scoreB - scoreA
  })

  options.onProgress?.(100)

  return {
    melismas: candidates.slice(0, 16),
    isStereo,
    scannedSec: sliceLen / sr,
    wideFramesPct: activeFrames > 0 ? Math.round((wideFrames / activeFrames) * 100) : 0,
  }
}
