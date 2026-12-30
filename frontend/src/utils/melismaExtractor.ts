import { detectPitchFromBuffer } from './pitchDetector'

export type StereoMode = 'mid_strict' | 'mix'
export type BackingRisk = 'low' | 'medium' | 'high'
export type MelismaSource = 'lead' | 'backing' | 'both'
export type DualStemMode = 'smart' | 'lead_clean' | 'sum'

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
  source: MelismaSource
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
  songTitle?: string
  origin?: MelismaSource
  startSec?: number
  endSec?: number
  createdAt: string
}

export interface DualExtractOptions {
  startSec?: number
  endSec?: number
  stereoMode?: StereoMode
  dualMode?: DualStemMode
  sideThreshold?: number
  minClarity?: number
  minNoteMs?: number
  minNotes?: number
  maxGapMs?: number
  onProgress?: (pct: number, label?: string) => void
}

export interface ExtractResult {
  melismas: ExtractedMelisma[]
  isStereo: boolean
  scannedSec: number
  wideFramesPct: number
  usedDualStem: boolean
}

interface RawFrame {
  timeSec: number
  midi: number | null
  clarity: number
  sideRatio: number
  flaggedWide: boolean
  otherLoud: boolean
}

interface NoteCluster {
  startSec: number
  endSec: number
  durationMs: number
  midi: number
  avgClarity: number
  avgSideRatio: number
  otherLoudRatio: number
}

interface TrackSignals {
  mid: Float32Array
  side: Float32Array | null
  isStereo: boolean
}

const DEGREE_LABELS = ['1', '♭2', '2', '♭3', '3', '4', '♭5', '5', '♭6', '6', '♭7', '7'] as const
const MAX_CANDIDATES = 40

export function cleanSourceName(rawName: string): string {
  return rawName.replace(/\.[^/.]+$/, '').trim().slice(0, 28) || 'stem'
}

export function suggestSongTitle(rawName: string): string {
  const base = rawName
    .replace(/\.[^/.]+$/, '')
    .replace(/[_-]+(lead|backing|vocals?|coros?|stems?|auralis[_-]?mix|final|master)\b.*$/i, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return base.slice(0, 60) || 'Mi canción'
}

export function getRiffFolder(riff: SavedCustomRiff): string {
  return (riff.songTitle || riff.sourceName || 'Sin carpeta').trim()
}

export function getRiffSignature(input: {
  notes: number[]
  sourceName?: string
  songTitle?: string
  startSec?: number
}): string {
  const src = (input.songTitle || input.sourceName || '').trim().toLowerCase()
  const start = typeof input.startSec === 'number' ? input.startSec.toFixed(1) : ''
  return `${src}|${start}|${input.notes.join(',')}`
}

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

export function getSourceLabel(source: MelismaSource): string {
  if (source === 'backing') return 'Coros'
  if (source === 'both') return 'Lead + Coros'
  return 'Lead'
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

function computePeak(data: Float32Array): number {
  let peak = 0
  for (let i = 0; i < data.length; i++) {
    const a = Math.abs(data[i])
    if (a > peak) peak = a
  }
  return peak
}

function extractAlignedMidSide(
  buffer: AudioBuffer,
  startSec: number,
  outLen: number,
  analysisSr: number
): TrackSignals {
  const sr = buffer.sampleRate
  const isStereo = buffer.numberOfChannels >= 2
  const chL = buffer.getChannelData(0)
  const chR = isStereo ? buffer.getChannelData(1) : null
  const mid = new Float32Array(outLen)
  const side = isStereo ? new Float32Array(outLen) : null
  const srcStep = sr / analysisSr
  const boxLen = Math.max(1, Math.round(srcStep))

  for (let i = 0; i < outLen; i++) {
    const t = startSec + i / analysisSr
    const base = Math.floor(t * sr)
    if (base < 0 || base >= buffer.length) continue
    const end = Math.min(buffer.length, base + boxLen)
    const count = Math.max(1, end - base)
    let sumM = 0
    let sumS = 0
    for (let s = base; s < end; s++) {
      const l = chL[s]
      if (chR) {
        const r = chR[s]
        sumM += 0.5 * (l + r)
        sumS += 0.5 * (l - r)
      } else {
        sumM += l
      }
    }
    mid[i] = sumM / count
    if (side) side[i] = sumS / count
  }

  return { mid, side, isStereo }
}

function finalizeCandidate(
  clusters: NoteCluster[],
  index: number,
  isStereo: boolean,
  source: MelismaSource
): ExtractedMelisma | null {
  if (clusters.length < 3) return null
  const notes = clusters.map((c) => c.midi)
  const uniqueCount = new Set(notes).size
  const span = Math.max(...notes) - Math.min(...notes)
  if (uniqueCount < 3 || span < 2) return null

  const rootMidi = notes[0]
  const offsets = notes.map((n) => n - rootMidi)
  const totalWeight = clusters.reduce((acc, c) => acc + Math.max(1, c.durationMs), 0)
  const avgClarity =
    clusters.reduce((acc, c) => acc + c.avgClarity * Math.max(1, c.durationMs), 0) / totalWeight
  const sideRatioAvg =
    clusters.reduce((acc, c) => acc + c.avgSideRatio * Math.max(1, c.durationMs), 0) / totalWeight
  const otherLoudAvg =
    clusters.reduce((acc, c) => acc + c.otherLoudRatio * Math.max(1, c.durationMs), 0) / totalWeight

  let backingRisk: BackingRisk = 'high'
  if (avgClarity >= 0.78 && (!isStereo || sideRatioAvg <= 0.42) && otherLoudAvg <= 0.3) {
    backingRisk = 'low'
  } else if (avgClarity >= 0.65 && (!isStereo || sideRatioAvg <= 0.68) && otherLoudAvg <= 0.55) {
    backingRisk = 'medium'
  }

  const durationsSec = clusters.map((c) => Math.max(0.06, c.durationMs / 1000))
  const medNoteSec = median(durationsSec)
  const rawBpm = 30 / Math.max(0.14, Math.min(0.65, medNoteSec))
  const estimatedBpm = Math.max(50, Math.min(180, Math.round(rawBpm / 2) * 2))

  return {
    id: `mel_${source}_${index}_${Math.round(clusters[0].startSec * 100)}`,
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
    source,
  }
}

async function scanFilteredSignals(params: {
  midFiltered: Float32Array
  sideFiltered: Float32Array | null
  otherFiltered: Float32Array | null
  maskByOther: boolean
  isStereo: boolean
  source: MelismaSource
  startSec: number
  analysisSr: number
  stereoMode: StereoMode
  sideThreshold: number
  minClarity: number
  minNoteMs: number
  minNotes: number
  maxGapMs: number
  onSubProgress?: (frac: number) => void
}): Promise<{ candidates: ExtractedMelisma[]; activeFrames: number; wideFrames: number }> {
  const {
    midFiltered,
    sideFiltered,
    otherFiltered,
    maskByOther,
    isStereo,
    source,
    startSec,
    analysisSr,
    stereoMode,
    sideThreshold,
    minClarity,
    minNoteMs,
    minNotes,
    maxGapMs,
    onSubProgress,
  } = params

  const frameLen = analysisSr > 24000 ? 2048 : 1024
  const hopSamples = Math.max(1, Math.round(analysisSr * 0.02))
  const totalFrames = Math.max(0, Math.floor((midFiltered.length - frameLen) / hopSamples))
  if (totalFrames < 10) {
    return { candidates: [], activeFrames: 0, wideFrames: 0 }
  }

  // Normalizar manteniendo la proporción real respecto de Side y de la pista secundaria
  const peakMid = computePeak(midFiltered)
  if (peakMid < 0.008) {
    return { candidates: [], activeFrames: 0, wideFrames: 0 }
  }
  const normScale = 0.85 / peakMid

  const midNorm = new Float32Array(midFiltered.length)
  for (let i = 0; i < midFiltered.length; i++) midNorm[i] = midFiltered[i] * normScale

  let sideNorm: Float32Array | null = null
  if (sideFiltered) {
    sideNorm = new Float32Array(sideFiltered.length)
    for (let i = 0; i < sideFiltered.length; i++) sideNorm[i] = sideFiltered[i] * normScale
  }

  let otherNorm: Float32Array | null = null
  if (otherFiltered) {
    otherNorm = new Float32Array(otherFiltered.length)
    for (let i = 0; i < otherFiltered.length; i++) otherNorm[i] = otherFiltered[i] * normScale
  }

  const rmsSamples: number[] = []
  const sampleStep = Math.max(1, Math.floor(totalFrames / 250))
  for (let f = 0; f < totalFrames; f += sampleStep) {
    rmsSamples.push(computeRms(midNorm, f * hopSamples, frameLen))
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
    const midRms = computeRms(midNorm, offset, frameLen)

    if (midRms < noiseGate) {
      frames.push({
        timeSec,
        midi: null,
        clarity: 0,
        sideRatio: 0,
        flaggedWide: false,
        otherLoud: false,
      })
    } else {
      activeFrames += 1
      const sideRms = sideNorm ? computeRms(sideNorm, offset, frameLen) : 0
      const sideRatio = sideRms / Math.max(midRms, 1e-5)
      const isWide = isStereo && sideRatio > sideThreshold
      if (isWide) wideFrames += 1

      const otherRms = otherNorm ? computeRms(otherNorm, offset, frameLen) : 0
      const otherLoud = otherNorm !== null && otherRms > midRms * 0.72 && otherRms > noiseGate * 1.1

      if ((stereoMode === 'mid_strict' && isWide) || (maskByOther && otherLoud)) {
        frames.push({
          timeSec,
          midi: null,
          clarity: 0,
          sideRatio,
          flaggedWide: isWide,
          otherLoud,
        })
      } else {
        const reading = detectPitchFromBuffer(
          midNorm.subarray(offset, offset + frameLen),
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
            otherLoud,
          })
        } else {
          frames.push({
            timeSec,
            midi: null,
            clarity: reading?.clarity ?? 0,
            sideRatio,
            flaggedWide: isWide,
            otherLoud,
          })
        }
      }
    }

    if (f % 250 === 0) {
      onSubProgress?.(f / totalFrames)
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
  }

  const smoothedMidi: (number | null)[] = frames.map((fr, idx) => {
    if (fr.midi === null) return null
    const win: number[] = [fr.midi]
    const prev = frames[idx - 1]
    const next = frames[idx + 1]
    if (prev && prev.midi !== null) win.push(prev.midi)
    if (next && next.midi !== null) win.push(next.midi)
    return median(win)
  })

  const rawClusters: NoteCluster[] = []
  let cur: {
    startSec: number
    endSec: number
    midis: number[]
    clarities: number[]
    sideRatios: number[]
    otherLoudCount: number
    center: number
  } | null = null

  const flushCluster = () => {
    if (!cur) return
    const durMs = (cur.endSec - cur.startSec) * 1000
    if (durMs >= minNoteMs) {
      const len = cur.clarities.length
      rawClusters.push({
        startSec: cur.startSec,
        endSec: cur.endSec,
        durationMs: durMs,
        midi: Math.round(median(cur.midis)),
        avgClarity: cur.clarities.reduce((a, b) => a + b, 0) / len,
        avgSideRatio: cur.sideRatios.reduce((a, b) => a + b, 0) / len,
        otherLoudRatio: cur.otherLoudCount / len,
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
        otherLoudCount: fr.otherLoud ? 1 : 0,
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
      cur.otherLoudCount += fr.otherLoud ? 1 : 0
      cur.center = median(cur.midis)
    } else {
      flushCluster()
      cur = {
        startSec: fr.timeSec,
        endSec: fr.timeSec + hopSec,
        midis: [m],
        clarities: [fr.clarity],
        sideRatios: [fr.sideRatio],
        otherLoudCount: fr.otherLoud ? 1 : 0,
        center: m,
      }
    }
  }
  flushCluster()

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
      prev.otherLoudRatio =
        (prev.otherLoudRatio * wPrev + cl.otherLoudRatio * wCur) / (wPrev + wCur)
    } else {
      mergedClusters.push({ ...cl })
    }
  }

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
    const cand = finalizeCandidate(phrase, idx + 1, isStereo, source)
    if (cand) candidates.push(cand)
  })

  onSubProgress?.(1)
  return { candidates, activeFrames, wideFrames }
}

function overlapFraction(a: ExtractedMelisma, b: ExtractedMelisma): number {
  const inter = Math.max(0, Math.min(a.endSec, b.endSec) - Math.max(a.startSec, b.startSec))
  if (inter <= 0) return 0
  const minDur = Math.max(0.05, Math.min(a.endSec - a.startSec, b.endSec - b.startSec))
  return inter / minDur
}

function mergeDualCandidates(
  leadCands: ExtractedMelisma[],
  backingCands: ExtractedMelisma[],
  sumCands: ExtractedMelisma[]
): ExtractedMelisma[] {
  const chosen: ExtractedMelisma[] = [...leadCands]

  // Si la suma captura un melisma dividido entre ambos stems (+2 notas), reemplaza al parcial
  for (const s of sumCands) {
    let bestIdx = -1
    let bestOv = 0
    for (let i = 0; i < chosen.length; i++) {
      const ov = overlapFraction(chosen[i], s)
      if (ov > bestOv) {
        bestOv = ov
        bestIdx = i
      }
    }
    if (bestIdx === -1 || bestOv < 0.4) {
      chosen.push(s)
    } else {
      const existing = chosen[bestIdx]
      if (s.notes.length >= existing.notes.length + 2 && s.avgClarity >= 0.56) {
        chosen[bestIdx] = s
      }
    }
  }

  // Si en Coros aparece un melisma que no estaba en Lead (o está más limpio), incluirlo
  for (const b of backingCands) {
    let bestIdx = -1
    let bestOv = 0
    for (let i = 0; i < chosen.length; i++) {
      const ov = overlapFraction(chosen[i], b)
      if (ov > bestOv) {
        bestOv = ov
        bestIdx = i
      }
    }
    if (bestIdx === -1 || bestOv < 0.4) {
      chosen.push(b)
    } else {
      const existing = chosen[bestIdx]
      if (
        existing.source === 'lead' &&
        b.avgClarity >= existing.avgClarity + 0.12 &&
        b.notes.length >= existing.notes.length
      ) {
        chosen[bestIdx] = b
      }
    }
  }

  return chosen
}

export function buildRiffFromMelisma(
  melisma: ExtractedMelisma,
  sourceName: string,
  customName?: string,
  songTitle?: string
): SavedCustomRiff {
  const safeNotes = melisma.notes.map((n) => Math.max(36, Math.min(84, Math.round(n))))
  const rootMidi = safeNotes[0]
  const offsets = safeNotes.map((n) => n - rootMidi)
  const cleanSrc = cleanSourceName(sourceName)
  const folder = (songTitle || '').trim() || cleanSrc
  const originLabel = getSourceLabel(melisma.source)
  return {
    id: `custom_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name:
      customName?.trim() ||
      `${folder} · ${formatTimeMMSS(melisma.startSec)} (${originLabel})`,
    rootMidi,
    notes: safeNotes,
    offsets,
    degrees: formatDegrees(offsets),
    clarityPct: Math.round(melisma.avgClarity * 100),
    estimatedBpm: melisma.estimatedBpm,
    sourceName: cleanSrc,
    songTitle: folder,
    origin: melisma.source,
    startSec: Number(melisma.startSec.toFixed(1)),
    endSec: Number(melisma.endSec.toFixed(1)),
    createdAt: new Date().toISOString(),
  }
}

export async function analyzeDualStems(
  leadBuffer: AudioBuffer,
  backingBuffer: AudioBuffer | null,
  options: DualExtractOptions = {}
): Promise<ExtractResult> {
  const sr = leadBuffer.sampleRate
  const maxDuration = backingBuffer
    ? Math.max(leadBuffer.duration, backingBuffer.duration)
    : leadBuffer.duration
  const startSec = Math.max(0, Math.min(maxDuration - 0.5, options.startSec ?? 0))
  const endSec = Math.max(startSec + 0.5, Math.min(maxDuration, options.endSec ?? maxDuration))
  const scannedSec = endSec - startSec

  const factor = Math.max(1, Math.min(Math.floor(sr / 12000), Math.round(sr / 16000)))
  const analysisSr = sr / factor
  const outLen = Math.floor(scannedSec * analysisSr)
  if (outLen < analysisSr * 0.4) {
    return {
      melismas: [],
      isStereo: leadBuffer.numberOfChannels >= 2,
      scannedSec,
      wideFramesPct: 0,
      usedDualStem: Boolean(backingBuffer),
    }
  }

  const minClarity = options.minClarity ?? 0.62
  const minNoteMs = options.minNoteMs ?? 55
  const minNotes = options.minNotes ?? 4
  const maxGapMs = options.maxGapMs ?? 260
  const sideThreshold = options.sideThreshold ?? 0.55
  const dualMode: DualStemMode = options.dualMode ?? 'smart'

  const leadSig = extractAlignedMidSide(leadBuffer, startSec, outLen, analysisSr)
  const leadMidF = applyVocalBandFilter(leadSig.mid, analysisSr)
  const leadSideF = leadSig.side ? applyVocalBandFilter(leadSig.side, analysisSr) : null
  const leadPeak = computePeak(leadMidF)

  const backSig = backingBuffer
    ? extractAlignedMidSide(backingBuffer, startSec, outLen, analysisSr)
    : null
  const backMidF = backSig ? applyVocalBandFilter(backSig.mid, analysisSr) : null
  const backSideF = backSig?.side ? applyVocalBandFilter(backSig.side, analysisSr) : null
  const backPeak = backMidF ? computePeak(backMidF) : 0

  const isStereo = leadSig.isStereo || Boolean(backSig?.isStereo)
  const stereoMode: StereoMode = options.stereoMode ?? (isStereo ? 'mid_strict' : 'mix')

  let allCandidates: ExtractedMelisma[] = []
  let activeFramesTotal = 0
  let wideFramesTotal = 0

  if (!backMidF || !backSig) {
    const res = await scanFilteredSignals({
      midFiltered: leadMidF,
      sideFiltered: leadSideF,
      otherFiltered: null,
      maskByOther: false,
      isStereo: leadSig.isStereo,
      source: 'lead',
      startSec,
      analysisSr,
      stereoMode,
      sideThreshold,
      minClarity,
      minNoteMs,
      minNotes,
      maxGapMs,
      onSubProgress: (frac) => options.onProgress?.(Math.round(frac * 95), 'Analizando voz...'),
    })
    allCandidates = res.candidates
    activeFramesTotal = res.activeFrames
    wideFramesTotal = res.wideFrames
  } else if (dualMode === 'lead_clean') {
    const res = await scanFilteredSignals({
      midFiltered: leadMidF,
      sideFiltered: leadSideF,
      otherFiltered: backMidF,
      maskByOther: true,
      isStereo: leadSig.isStereo,
      source: 'lead',
      startSec,
      analysisSr,
      stereoMode,
      sideThreshold,
      minClarity,
      minNoteMs,
      minNotes,
      maxGapMs,
      onSubProgress: (frac) =>
        options.onProgress?.(Math.round(frac * 95), 'Analizando Lead sin coros...'),
    })
    allCandidates = res.candidates
    activeFramesTotal = res.activeFrames
    wideFramesTotal = res.wideFrames
  } else if (dualMode === 'sum') {
    const sumMid = new Float32Array(outLen)
    for (let i = 0; i < outLen; i++) sumMid[i] = leadMidF[i] + backMidF[i]
    let sumSide: Float32Array | null = null
    if (leadSideF || backSideF) {
      sumSide = new Float32Array(outLen)
      for (let i = 0; i < outLen; i++) {
        sumSide[i] = (leadSideF ? leadSideF[i] : 0) + (backSideF ? backSideF[i] : 0)
      }
    }
    const res = await scanFilteredSignals({
      midFiltered: sumMid,
      sideFiltered: sumSide,
      otherFiltered: null,
      maskByOther: false,
      isStereo,
      source: 'both',
      startSec,
      analysisSr,
      stereoMode,
      sideThreshold,
      minClarity,
      minNoteMs,
      minNotes,
      maxGapMs,
      onSubProgress: (frac) =>
        options.onProgress?.(Math.round(frac * 95), 'Analizando Lead + Coros...'),
    })
    allCandidates = res.candidates
    activeFramesTotal = res.activeFrames
    wideFramesTotal = res.wideFrames
  } else {
    // Modo inteligente: escanea Lead, Coros y Suma, luego conserva la versión más completa y limpia
    const leadRes = await scanFilteredSignals({
      midFiltered: leadMidF,
      sideFiltered: leadSideF,
      otherFiltered: backMidF,
      maskByOther: false,
      isStereo: leadSig.isStereo,
      source: 'lead',
      startSec,
      analysisSr,
      stereoMode,
      sideThreshold,
      minClarity,
      minNoteMs,
      minNotes,
      maxGapMs,
      onSubProgress: (frac) => options.onProgress?.(Math.round(frac * 32), 'Analizando Lead...'),
    })
    activeFramesTotal += leadRes.activeFrames
    wideFramesTotal += leadRes.wideFrames

    let backCandidates: ExtractedMelisma[] = []
    let sumCandidates: ExtractedMelisma[] = []
    const backHasSignal = backPeak >= Math.max(0.008, leadPeak * 0.06)

    if (backHasSignal) {
      const backRes = await scanFilteredSignals({
        midFiltered: backMidF,
        sideFiltered: backSideF,
        otherFiltered: leadMidF,
        maskByOther: false,
        isStereo: backSig.isStereo,
        source: 'backing',
        startSec,
        analysisSr,
        stereoMode,
        sideThreshold,
        minClarity,
        minNoteMs,
        minNotes,
        maxGapMs,
        onSubProgress: (frac) =>
          options.onProgress?.(33 + Math.round(frac * 32), 'Analizando Coros...'),
      })
      backCandidates = backRes.candidates
      activeFramesTotal += backRes.activeFrames
      wideFramesTotal += backRes.wideFrames

      const sumMid = new Float32Array(outLen)
      for (let i = 0; i < outLen; i++) sumMid[i] = leadMidF[i] + backMidF[i]
      let sumSide: Float32Array | null = null
      if (leadSideF || backSideF) {
        sumSide = new Float32Array(outLen)
        for (let i = 0; i < outLen; i++) {
          sumSide[i] = (leadSideF ? leadSideF[i] : 0) + (backSideF ? backSideF[i] : 0)
        }
      }
      const sumRes = await scanFilteredSignals({
        midFiltered: sumMid,
        sideFiltered: sumSide,
        otherFiltered: null,
        maskByOther: false,
        isStereo,
        source: 'both',
        startSec,
        analysisSr,
        stereoMode,
        sideThreshold,
        minClarity,
        minNoteMs,
        minNotes,
        maxGapMs,
        onSubProgress: (frac) =>
          options.onProgress?.(66 + Math.round(frac * 30), 'Uniendo riffs divididos...'),
      })
      sumCandidates = sumRes.candidates
    }

    allCandidates = mergeDualCandidates(leadRes.candidates, backCandidates, sumCandidates)
  }

  // Conservar los 40 mejores y devolverlos ordenados cronológicamente
  const riskWeight: Record<BackingRisk, number> = { low: 2, medium: 1, high: 0 }
  allCandidates.sort((a, b) => {
    const scoreA =
      riskWeight[a.backingRisk] * 2 + a.avgClarity + Math.min(a.notes.length, 10) * 0.08
    const scoreB =
      riskWeight[b.backingRisk] * 2 + b.avgClarity + Math.min(b.notes.length, 10) * 0.08
    return scoreB - scoreA
  })
  const topCandidates = allCandidates.slice(0, MAX_CANDIDATES)
  topCandidates.sort((a, b) => a.startSec - b.startSec)

  options.onProgress?.(100, 'Listo')

  return {
    melismas: topCandidates,
    isStereo,
    scannedSec,
    wideFramesPct: activeFramesTotal > 0 ? Math.round((wideFramesTotal / activeFramesTotal) * 100) : 0,
    usedDualStem: Boolean(backingBuffer),
  }
}
