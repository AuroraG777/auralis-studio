import JSZip from 'jszip'
import { fetchWithStemCache } from './stemCache'
import { buildStemBlob, triggerDownload } from './audioExport'

const DRUMSEP_KEYS = ['kick', 'snare', 'toms', 'hihat', 'ride', 'crash', 'cymbals'] as const
const MONO_SUB_TARGETS = new Set(['bass', 'master', 'no_vocals', 'instrumental', 'other'])
const MONO_SUB_HZ = 120
const NORM_PEAK = 0.966 // ~ -0.3 dBFS

interface DrumPieceConfig {
  minGapMs: number
  preRollMs: number
  maxLenMs: number
  tailRatio: number
  minPeakRatio: number
  thresholdDelta: number
  maxHits: number
  fadeOutMs: number
  midiNote: number
  label: string
}

const PIECE_CONFIGS: Record<string, DrumPieceConfig> = {
  kick: {
    minGapMs: 180,
    preRollMs: 4,
    maxLenMs: 550,
    tailRatio: 0.02,
    minPeakRatio: 0.28,
    thresholdDelta: 0.08,
    maxHits: 10,
    fadeOutMs: 16,
    midiNote: 36, // C1
    label: 'Kick',
  },
  snare: {
    minGapMs: 180,
    preRollMs: 4,
    maxLenMs: 650,
    tailRatio: 0.018,
    minPeakRatio: 0.25,
    thresholdDelta: 0.08,
    maxHits: 10,
    fadeOutMs: 18,
    midiNote: 38, // D1
    label: 'Snare',
  },
  toms: {
    minGapMs: 220,
    preRollMs: 5,
    maxLenMs: 900,
    tailRatio: 0.018,
    minPeakRatio: 0.25,
    thresholdDelta: 0.08,
    maxHits: 8,
    fadeOutMs: 24,
    midiNote: 43, // G1
    label: 'Toms',
  },
  hihat: {
    minGapMs: 120,
    preRollMs: 3,
    maxLenMs: 450,
    tailRatio: 0.02,
    minPeakRatio: 0.22,
    thresholdDelta: 0.06,
    maxHits: 12,
    fadeOutMs: 14,
    midiNote: 42, // F#1
    label: 'Hi-Hat',
  },
  ride: {
    minGapMs: 250,
    preRollMs: 4,
    maxLenMs: 1400,
    tailRatio: 0.02,
    minPeakRatio: 0.25,
    thresholdDelta: 0.07,
    maxHits: 6,
    fadeOutMs: 40,
    midiNote: 51, // D#2
    label: 'Ride',
  },
  crash: {
    minGapMs: 600,
    preRollMs: 5,
    maxLenMs: 2800,
    tailRatio: 0.012,
    minPeakRatio: 0.3,
    thresholdDelta: 0.1,
    maxHits: 5,
    fadeOutMs: 55,
    midiNote: 49, // C#2
    label: 'Crash',
  },
  cymbals: {
    minGapMs: 400,
    preRollMs: 5,
    maxLenMs: 2000,
    tailRatio: 0.015,
    minPeakRatio: 0.25,
    thresholdDelta: 0.08,
    maxHits: 6,
    fadeOutMs: 45,
    midiNote: 57, // A2
    label: 'Cymbals',
  },
  drums: {
    minGapMs: 160,
    preRollMs: 4,
    maxLenMs: 600,
    tailRatio: 0.025,
    minPeakRatio: 0.28,
    thresholdDelta: 0.1,
    maxHits: 16,
    fadeOutMs: 16,
    midiNote: 36,
    label: 'Drums Mix',
  },
}

interface ExtractedHit {
  piece: string
  filename: string
  zipPath: string
  durationMs: number
  score: number
  wavBlob: Blob
}

function getAudioContextConstructor(): typeof AudioContext {
  return (
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
  )
}

function encodeWav16(channels: Float32Array[], sampleRate: number): Blob {
  const numChannels = Math.min(2, Math.max(1, channels.length))
  const length = channels[0].length
  const bytesPerSample = 2
  const blockAlign = numChannels * bytesPerSample
  const dataSize = length * blockAlign
  const arrayBuffer = new ArrayBuffer(44 + dataSize)
  const view = new DataView(arrayBuffer)

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i))
  }

  writeString(0, 'RIFF')
  view.setUint32(4, 36 + dataSize, true)
  writeString(8, 'WAVE')
  writeString(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, numChannels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * blockAlign, true)
  view.setUint16(32, blockAlign, true)
  view.setUint16(34, 16, true)
  writeString(36, 'data')
  view.setUint32(40, dataSize, true)

  let offset = 44
  for (let i = 0; i < length; i++) {
    for (let c = 0; c < numChannels; c++) {
      const sample = Math.max(-1, Math.min(1, channels[c][i]))
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true)
      offset += 2
    }
  }

  return new Blob([arrayBuffer], { type: 'audio/wav' })
}

function applyMonoSideLowCut(buffer: AudioBuffer, cutoffHz = MONO_SUB_HZ): Float32Array[] {
  const sr = buffer.sampleRate
  const len = buffer.length
  const ch0 = buffer.getChannelData(0)
  if (buffer.numberOfChannels < 2) {
    return [new Float32Array(ch0)]
  }
  const ch1 = buffer.getChannelData(1)

  // Filtro paso alto Butterworth 2do orden aplicado solo al canal Side (M/S)
  // Equivalente a llevar a mono todo lo que está por debajo de cutoffHz sin alterar Mid.
  const w0 = (2 * Math.PI * cutoffHz) / sr
  const cosW0 = Math.cos(w0)
  const sinW0 = Math.sin(w0)
  const alpha = sinW0 / Math.SQRT2
  const a0 = 1 + alpha
  const b0 = (1 + cosW0) / 2 / a0
  const b1 = -(1 + cosW0) / a0
  const b2 = (1 + cosW0) / 2 / a0
  const a1 = (-2 * cosW0) / a0
  const a2 = (1 - alpha) / a0

  let x1 = 0
  let x2 = 0
  let y1 = 0
  let y2 = 0

  const outL = new Float32Array(len)
  const outR = new Float32Array(len)
  let peak = 0

  for (let i = 0; i < len; i++) {
    const mid = 0.5 * (ch0[i] + ch1[i])
    const side = 0.5 * (ch0[i] - ch1[i])

    const sideHp = b0 * side + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
    x2 = x1
    x1 = side
    y2 = y1
    y1 = sideHp

    const l = mid + sideHp
    const r = mid - sideHp
    outL[i] = l
    outR[i] = r

    const al = Math.abs(l)
    const ar = Math.abs(r)
    if (al > peak) peak = al
    if (ar > peak) peak = ar
  }

  if (peak > 0.99) {
    const scale = 0.99 / peak
    for (let i = 0; i < len; i++) {
      outL[i] *= scale
      outR[i] *= scale
    }
  }

  return [outL, outR]
}

export function getDrumSourceEntries(stems: [string, string][]): {
  entries: [string, string][]
  isDrumSep: boolean
} {
  const sep = stems.filter(([name]) =>
    (DRUMSEP_KEYS as readonly string[]).includes(name.toLowerCase())
  )
  if (sep.length > 0) {
    return { entries: sep, isDrumSep: true }
  }
  const fallback = stems.filter(([name]) => name.toLowerCase() === 'drums')
  return { entries: fallback, isDrumSep: false }
}

function detectDrumHits(buffer: AudioBuffer, pieceKey: string): ExtractedHit[] {
  const cfg = PIECE_CONFIGS[pieceKey] || PIECE_CONFIGS.drums
  const sampleRate = buffer.sampleRate
  const totalSamples = buffer.length
  const hop = Math.max(1, Math.floor(sampleRate * 0.005)) // 5 ms
  const numFrames = Math.floor(totalSamples / hop)
  if (numFrames < 10) return []

  const numCh = Math.min(2, buffer.numberOfChannels)
  const ch0 = buffer.getChannelData(0)
  const ch1 = numCh > 1 ? buffer.getChannelData(1) : ch0

  const env = new Float32Array(numFrames)
  let maxEnv = 0

  for (let f = 0; f < numFrames; f++) {
    const start = f * hop
    const end = Math.min(totalSamples, start + hop)
    let sum = 0
    for (let s = start; s < end; s++) {
      const v = numCh > 1 ? 0.5 * (ch0[s] + ch1[s]) : ch0[s]
      sum += v * v
    }
    const rms = Math.sqrt(sum / Math.max(1, end - start))
    env[f] = rms
    if (rms > maxEnv) maxEnv = rms
  }

  if (maxEnv < 0.02) return []

  const minGapFrames = Math.max(2, Math.round((cfg.minGapMs / 1000) * (sampleRate / hop)))
  const minPeakAbs = maxEnv * cfg.minPeakRatio

  const rawOnsets: { frame: number; peak: number }[] = []

  for (let i = 1; i < numFrames - 2; i++) {
    if (env[i] < minPeakAbs) continue
    if (env[i] < env[i - 1] || env[i] < env[i + 1]) continue

    let prevMin = i < 3 ? 0 : env[i - 1]
    for (let j = Math.max(0, i - 4); j < i; j++) {
      if (env[j] < prevMin) prevMin = env[j]
    }
    const jump = env[i] - prevMin
    if (jump < maxEnv * cfg.thresholdDelta && prevMin > env[i] * 0.45) continue

    const last = rawOnsets[rawOnsets.length - 1]
    if (last && i - last.frame < minGapFrames) {
      if (env[i] > last.peak) {
        rawOnsets[rawOnsets.length - 1] = { frame: i, peak: env[i] }
      }
      continue
    }

    rawOnsets.push({ frame: i, peak: env[i] })
  }

  if (!rawOnsets.length) return []

  const scored: {
    startSample: number
    endSample: number
    score: number
    durationMs: number
  }[] = []

  const preRollSamples = Math.floor((cfg.preRollMs / 1000) * sampleRate)
  const maxSamples = Math.floor((cfg.maxLenMs / 1000) * sampleRate)
  const minSliceSamples = Math.floor(sampleRate * 0.06)

  for (let idx = 0; idx < rawOnsets.length; idx++) {
    const onset = rawOnsets[idx]
    const nextOnset = rawOnsets[idx + 1]
    const onsetSample = onset.frame * hop
    const startSample = Math.max(0, onsetSample - preRollSamples)
    const hardLimit = nextOnset
      ? Math.max(startSample + minSliceSamples, nextOnset.frame * hop - Math.floor(sampleRate * 0.006))
      : totalSamples
    const maxFrame = Math.min(numFrames - 1, Math.floor(Math.min(totalSamples, startSample + maxSamples, hardLimit) / hop))

    let peak = onset.peak
    let peakFrame = onset.frame
    for (let f = onset.frame; f <= Math.min(maxFrame, onset.frame + 6); f++) {
      if (env[f] > peak) {
        peak = env[f]
        peakFrame = f
      }
    }

    const decayFloor = peak * cfg.tailRatio
    let quietRun = 0
    let tailFrame = maxFrame
    for (let f = peakFrame + 2; f <= maxFrame; f++) {
      if (env[f] <= decayFloor) {
        quietRun++
        if (quietRun >= 4) {
          tailFrame = f
          break
        }
      } else {
        quietRun = 0
      }
    }

    const endSample = Math.min(totalSamples, hardLimit, Math.max(startSample + minSliceSamples, tailFrame * hop))
    const sliceLen = endSample - startSample
    if (sliceLen < minSliceSamples) continue

    const tailEnergy = env[Math.min(numFrames - 1, tailFrame)]
    const decayRatio = 1 - Math.min(1, tailEnergy / Math.max(1e-6, peak))
    const prevEnergy = onset.frame >= 2 ? env[onset.frame - 2] : 0
    const sharpness = 1 - Math.min(1, prevEnergy / Math.max(1e-6, peak))
    const score = (peak / maxEnv) * 0.5 + decayRatio * 0.25 + sharpness * 0.25

    scored.push({
      startSample,
      endSample,
      score,
      durationMs: Math.round((sliceLen / sampleRate) * 1000),
    })
  }

  scored.sort((a, b) => b.score - a.score)
  const picked = scored.slice(0, cfg.maxHits)

  const hits: ExtractedHit[] = []
  picked.forEach((slice, idx) => {
    const outLen = slice.endSample - slice.startSample
    const outChannels: Float32Array[] = []
    let hitPeak = 0

    for (let c = 0; c < numCh; c++) {
      const src = buffer.getChannelData(c)
      const dst = new Float32Array(outLen)
      for (let i = 0; i < outLen; i++) {
        const s = src[slice.startSample + i]
        dst[i] = s
        const a = Math.abs(s)
        if (a > hitPeak) hitPeak = a
      }
      outChannels.push(dst)
    }

    if (hitPeak < 0.005) return

    const gain = NORM_PEAK / hitPeak
    const fadeIn = Math.min(Math.floor(sampleRate * 0.0015), Math.floor(outLen * 0.1))
    const fadeOut = Math.min(Math.floor((cfg.fadeOutMs / 1000) * sampleRate), Math.floor(outLen * 0.35))

    for (let c = 0; c < numCh; c++) {
      const ch = outChannels[c]
      for (let i = 0; i < outLen; i++) {
        let envFade = 1
        if (fadeIn > 0 && i < fadeIn) {
          envFade = i / fadeIn
        } else if (fadeOut > 0 && i >= outLen - fadeOut) {
          envFade = (outLen - 1 - i) / fadeOut
        }
        ch[i] *= gain * Math.max(0, envFade)
      }
    }

    const numStr = String(idx + 1).padStart(2, '0')
    const filename = `${pieceKey}_${numStr}.wav`
    hits.push({
      piece: pieceKey,
      filename,
      zipPath: `samples/${pieceKey}/${filename}`,
      durationMs: slice.durationMs,
      score: slice.score,
      wavBlob: encodeWav16(outChannels, sampleRate),
    })
  })

  return hits
}

function buildSfzContent(hits: ExtractedHit[], isDrumSep: boolean, kitTitle: string): string {
  const lines: string[] = [
    `// Auralis Studio - Drum Kit SFZ (${kitTitle})`,
    '// Compatible con Sforzando, DecentSampler y samplers SFZ.',
    '<control>',
    'default_path=',
    '<global>',
    'loop_mode=one_shot',
    'ampeg_attack=0.001',
    'ampeg_release=0.05',
    '',
  ]

  if (!isDrumSep) {
    hits.forEach((hit, idx) => {
      const key = Math.min(84, 36 + idx)
      lines.push(`<group> key=${key}`)
      lines.push(`<region> sample=${hit.zipPath}`)
    })
    return lines.join('\n')
  }

  const byPiece = new Map<string, ExtractedHit[]>()
  for (const hit of hits) {
    const arr = byPiece.get(hit.piece) || []
    arr.push(hit)
    byPiece.set(hit.piece, arr)
  }

  byPiece.forEach((pieceHits, piece) => {
    const cfg = PIECE_CONFIGS[piece] || PIECE_CONFIGS.drums
    const key = cfg.midiNote
    lines.push(`// ${cfg.label} (MIDI ${key})`)
    if (pieceHits.length === 1) {
      lines.push(`<group> key=${key}`)
      lines.push(`<region> sample=${pieceHits[0].zipPath}`)
    } else {
      pieceHits.forEach((hit, i) => {
        lines.push(`<group> key=${key} seq_length=${pieceHits.length} seq_position=${i + 1}`)
        lines.push(`<region> sample=${hit.zipPath}`)
      })
    }
    lines.push('')
  })

  return lines.join('\n')
}

export async function exportDrumKitZip(options: {
  stems: [string, string][]
  prefix: string
  bpm?: number | null
  musicalKey?: string | null
  onProgress?: (label: string) => void
}): Promise<{ totalHits: number; pieces: string[] }> {
  const { entries, isDrumSep } = getDrumSourceEntries(options.stems)
  if (!entries.length) {
    throw new Error('Este proyecto no tiene pista de batería ni piezas DrumSep.')
  }

  const AudioCtx = getAudioContextConstructor()
  const decodeCtx = new AudioCtx()
  const allHits: ExtractedHit[] = []
  const usedPieces: string[] = []

  try {
    for (const [rawName, url] of entries) {
      const pieceKey = rawName.toLowerCase()
      options.onProgress?.(`Analizando ${pieceKey}...`)
      const res = await fetchWithStemCache(url)
      if (!res.ok) continue
      const arr = await res.arrayBuffer()
      const decoded = await decodeCtx.decodeAudioData(arr)
      const hits = detectDrumHits(decoded, pieceKey)
      if (hits.length > 0) {
        allHits.push(...hits)
        usedPieces.push(pieceKey)
      }
    }
  } finally {
    await decodeCtx.close()
  }

  if (!allHits.length) {
    throw new Error('No se detectaron golpes suficientemente limpios para armar el kit.')
  }

  options.onProgress?.('Empaquetando Drum Kit...')
  const zip = new JSZip()
  for (const hit of allHits) {
    zip.file(hit.zipPath, hit.wavBlob)
  }

  const sfz = buildSfzContent(allHits, isDrumSep, options.prefix)
  zip.file(`${options.prefix}_DrumKit.sfz`, sfz)

  const readmeLines = [
    `Auralis Studio — Drum Kit / One-Shots`,
    `Proyecto: ${options.prefix}`,
    `Fuente: ${isDrumSep ? 'Piezas separadas DrumSep' : 'Pista completa drums'}`,
    options.bpm ? `BPM de referencia: ${Math.round(options.bpm)}` : null,
    options.musicalKey ? `Tonalidad de referencia: ${options.musicalKey}` : null,
    `Normalización: -0.3 dBFS · WAV 16-bit PCM`,
    `Total de one-shots: ${allHits.length}`,
    '',
    'Mapeo GM MIDI en el archivo .sfz:',
    ...(isDrumSep
      ? usedPieces.map((p) => {
          const cfg = PIECE_CONFIGS[p] || PIECE_CONFIGS.drums
          const count = allHits.filter((h) => h.piece === p).length
          return `- ${cfg.label}: MIDI ${cfg.midiNote} (${count} ${count === 1 ? 'variante' : 'variantes round-robin'})`
        })
      : [`- Golpes mapeados cromáticamente desde MIDI 36 (C1)`]),
    '',
    'Uso en DAW:',
    '- Ableton Live: arrastra los WAV desde samples/ directo a un Drum Rack.',
    '- FL Studio: arrastra los WAV al Channel Rack o FPC.',
    '- Samplers SFZ (Sforzando / DecentSampler): abre el archivo .sfz.',
  ].filter((l): l is string => l !== null)

  zip.file('README_DRUMKIT.txt', readmeLines.join('\n'))

  const blob = await zip.generateAsync({ type: 'blob' })
  triggerDownload(blob, `${options.prefix}_DrumKit_OneShots.zip`)

  return { totalHits: allHits.length, pieces: usedPieces }
}

export async function exportDawPackZip(options: {
  stems: [string, string][]
  prefix: string
  midiUrl?: string
  srtUrl?: string
  bpm?: number | null
  originalKey?: string | null
  transposedKey?: string | null
  liveSemitones: number
  liveTempo: number
  monoSubBass?: boolean
  onProgress?: (label: string) => void
}): Promise<void> {
  const {
    stems,
    prefix,
    midiUrl,
    srtUrl,
    bpm,
    originalKey,
    transposedKey,
    liveSemitones,
    liveTempo,
    monoSubBass = true,
    onProgress,
  } = options

  if (!stems.length) {
    throw new Error('No hay pistas disponibles para exportar.')
  }

  const zip = new JSZip()
  const keyTag = transposedKey ? `_${transposedKey.replace(/[^a-zA-Z0-9#]/g, '')}` : ''
  const bpmTag = bpm ? `_${Math.round(bpm * liveTempo)}BPM` : ''
  const cleanBase = prefix.replace(/_-?\d+BPM/g, '').replace(/_\+?-?\d+st/g, '')
  const packName = `${cleanBase}${bpmTag}${keyTag}`

  const AudioCtx = monoSubBass ? getAudioContextConstructor() : null
  const decodeCtx = AudioCtx ? new AudioCtx() : null
  const monoApplied: string[] = []

  try {
    for (const [name, url] of stems) {
      onProgress?.(`Renderizando ${name}...`)
      const { blob, ext } = await buildStemBlob(name, url, 'wav', liveSemitones, liveTempo)
      let finalBlob = blob
      const lowName = name.toLowerCase()

      if (
        monoSubBass &&
        decodeCtx &&
        MONO_SUB_TARGETS.has(lowName) &&
        !lowName.includes('click') &&
        !lowName.includes('lr')
      ) {
        const arr = await blob.arrayBuffer()
        const decoded = await decodeCtx.decodeAudioData(arr)
        const processed = applyMonoSideLowCut(decoded, MONO_SUB_HZ)
        finalBlob = encodeWav16(processed, decoded.sampleRate)
        monoApplied.push(name)
      }

      zip.file(`stems/${packName}_${name}.${ext}`, finalBlob)
    }
  } finally {
    if (decodeCtx) await decodeCtx.close()
  }

  if (midiUrl) {
    onProgress?.('Incluyendo MIDI...')
    try {
      const res = await fetchWithStemCache(midiUrl)
      if (res.ok) zip.file(`${packName}.mid`, await res.blob())
    } catch {
      // continuar si el MIDI no está disponible
    }
  }

  if (srtUrl) {
    onProgress?.('Incluyendo subtítulos...')
    try {
      const res = await fetchWithStemCache(srtUrl)
      if (res.ok) zip.file(`${packName}.srt`, await res.blob())
    } catch {
      // continuar si el SRT no está disponible
    }
  }

  const readme = [
    'Auralis Studio — Pack para DAW',
    `Proyecto: ${packName}`,
    bpm ? `Tempo exportado: ${Math.round(bpm * liveTempo)} BPM (factor ${liveTempo.toFixed(2)}x)` : null,
    originalKey ? `Tonalidad original: ${originalKey}` : null,
    transposedKey ? `Tonalidad exportada: ${transposedKey} (${liveSemitones > 0 ? `+${liveSemitones}` : liveSemitones} st)` : null,
    `Formato: WAV 16-bit PCM, todas las pistas alineadas desde 0:00`,
    monoApplied.length > 0
      ? `Bajo mono (<${MONO_SUB_HZ} Hz): aplicado en ${monoApplied.join(', ')}`
      : `Bajo mono (<${MONO_SUB_HZ} Hz): no aplicado`,
    '',
    'Sugerencia Ableton / FL Studio:',
    '- Ajusta el BPM del proyecto antes de arrastrar la carpeta stems/.',
    '- Selecciona todos los WAV e impórtalos juntos al segundo 0:00 para mantener sincronía exacta.',
    midiUrl ? '- También se incluyó el archivo .mid de la melodía.' : null,
  ].filter((l): l is string => l !== null)

  zip.file('README_DAW.txt', readme.join('\n'))

  onProgress?.('Generando ZIP...')
  const zipBlob = await zip.generateAsync({ type: 'blob' })
  triggerDownload(zipBlob, `${packName}_DAW_Pack.zip`)
}