import { Mp3Encoder } from '@breezystack/lamejs'
import { triggerDownload } from './audioExport'

export type PatternCategory = 'all' | 'custom' | 'rnb' | 'pop_gospel' | 'tecnica'
export type Subdivision = '8n' | '16n'
export type PlayDirection = 'up_down' | 'up' | 'down'
export type PlayMode = 'continuous' | 'listen_repeat'

export interface VocalPattern {
  id: string
  name: string
  category: Exclude<PatternCategory, 'all'>
  difficulty: 'Básico' | 'Intermedio' | 'Avanzado'
  description: string
  degrees: string
  offsets: number[]
}

export interface ExercisePhrase {
  rootMidi: number
  rootName: string
  notes: number[]
}

export interface WarmupStep {
  id: string
  title: string
  durationSec: number
  cue: string
  tip: string
  vowelOrSound: string
}

export interface RangePreset {
  id: string
  label: string
  low: number
  high: number
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const

const FLAT_TO_SHARP: Record<string, string> = {
  DB: 'C#',
  EB: 'D#',
  GB: 'F#',
  AB: 'G#',
  BB: 'A#',
}

export function midiToNote(midi: number): string {
  const safe = Math.max(0, Math.min(127, Math.round(midi)))
  const octave = Math.floor(safe / 12) - 1
  return `${NOTE_NAMES[safe % 12]}${octave}`
}

export function noteToMidi(note: string): number | null {
  const match = note.trim().match(/^([A-Ga-g])(#|b)?(-?\d)$/)
  if (!match) return null
  const letter = match[1].toUpperCase()
  const accidental = match[2] || ''
  const octave = Number(match[3])
  const rawName = `${letter}${accidental.toUpperCase()}`
  const normalized = FLAT_TO_SHARP[rawName] || `${letter}${accidental}`
  const semitone = NOTE_NAMES.indexOf(normalized as (typeof NOTE_NAMES)[number])
  if (semitone < 0) return null
  const midi = (octave + 1) * 12 + semitone
  return midi >= 0 && midi <= 127 ? midi : null
}

export function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12)
}

export const RANGE_PRESETS: RangePreset[] = [
  { id: 'contralto', label: 'Grave / Contralto (F3–C5)', low: 53, high: 72 },
  { id: 'mezzo', label: 'Mezzo / Pop (A3–E5)', low: 57, high: 76 },
  { id: 'soprano', label: 'Agudo / Soprano (C4–G5)', low: 60, high: 79 },
  { id: 'tenor', label: 'Tenor / Barítono (C3–G4)', low: 48, high: 67 },
]

export const VOCAL_PATTERNS: VocalPattern[] = [
  {
    id: 'pent_mayor',
    name: 'Pentatónica Mayor',
    category: 'pop_gospel',
    difficulty: 'Básico',
    description: 'El giro clásico de pop y soul para soltar la garganta con afinación limpia.',
    degrees: '1 · 2 · 3 · 5 · 6 · 5 · 3 · 2 · 1',
    offsets: [0, 2, 4, 7, 9, 7, 4, 2, 0],
  },
  {
    id: 'pent_menor_rnb',
    name: 'Pentatónica Menor R&B',
    category: 'rnb',
    difficulty: 'Básico',
    description: 'Base fundamental de runs R&B modernos. Practica con sílaba "uh" o "nah".',
    degrees: '1 · ♭3 · 4 · 5 · ♭7 · 5 · 4 · ♭3 · 1',
    offsets: [0, 3, 5, 7, 10, 7, 5, 3, 0],
  },
  {
    id: 'blues_run',
    name: 'Run de Blues',
    category: 'rnb',
    difficulty: 'Intermedio',
    description: 'Incluye la nota blue (♭5). Mantén el ataque ligero para no empujar la laringe.',
    degrees: '1 · ♭3 · 4 · ♭5 · 5 · ♭7 · 5 · ♭5 · 4 · ♭3 · 1',
    offsets: [0, 3, 5, 6, 7, 10, 7, 6, 5, 3, 0],
  },
  {
    id: 'gospel_arch',
    name: 'Arco Gospel (Octava)',
    category: 'pop_gospel',
    difficulty: 'Avanzado',
    description: 'Recorrido amplio por encima de la octava. Ideal para trabajar el paso de registro.',
    degrees: '1 · 2 · 3 · 5 · 6 · 8 · 6 · 5 · 3 · 2 · 1',
    offsets: [0, 2, 4, 7, 9, 12, 9, 7, 4, 2, 0],
  },
  {
    id: 'pop_cascade',
    name: 'Cascada Pop / Riff',
    category: 'pop_gospel',
    difficulty: 'Intermedio',
    description: 'Descenso escalonado muy usado al cerrar estrofas o puentes.',
    degrees: '5 · 4 · 3 · 2 · 1 · 2 · 3 · 2 · 1',
    offsets: [7, 5, 4, 2, 0, 2, 4, 2, 0],
  },
  {
    id: 'neosoul_9th',
    name: 'Novena Fluida (Neo-Soul)',
    category: 'rnb',
    difficulty: 'Avanzado',
    description: 'Color Maj9 elegante y flotante. Funciona excelente en BPM lento con aire.',
    degrees: '1 · 3 · 5 · 7 · 9 · 7 · 5 · 3 · 1',
    offsets: [0, 4, 7, 11, 14, 11, 7, 4, 0],
  },
  {
    id: 'arp_mayor',
    name: 'Arpegio Mayor 1–3–5–8',
    category: 'tecnica',
    difficulty: 'Básico',
    description: 'Exactitud de intervalos y colocación estable en saltos amplios.',
    degrees: '1 · 3 · 5 · 8 · 5 · 3 · 1',
    offsets: [0, 4, 7, 12, 7, 4, 0],
  },
  {
    id: 'arp_menor',
    name: 'Arpegio Menor 1–♭3–5–8',
    category: 'tecnica',
    difficulty: 'Básico',
    description: 'Afinación precisa de la tercera menor y retorno sin caerse.',
    degrees: '1 · ♭3 · 5 · 8 · 5 · ♭3 · 1',
    offsets: [0, 3, 7, 12, 7, 3, 0],
  },
  {
    id: 'five_note_scale',
    name: '5 Notas (Calentamiento)',
    category: 'tecnica',
    difficulty: 'Básico',
    description: 'La escala más segura para despertar la voz con lip trill o "ma / me / mi".',
    degrees: '1 · 2 · 3 · 4 · 5 · 4 · 3 · 2 · 1',
    offsets: [0, 2, 4, 5, 7, 5, 4, 2, 0],
  },
  {
    id: 'agility_turn',
    name: 'Trino / Giro de Agilidad',
    category: 'tecnica',
    difficulty: 'Avanzado',
    description: 'Separación rápida de notas cercanas sin deslizar ni emborronar.',
    degrees: '1 · 2 · 1 · 2 · 3 · 2 · 1 · 7↓ · 1',
    offsets: [0, 2, 0, 2, 4, 2, 0, -1, 0],
  },
]

export const WARMUP_STEPS: WarmupStep[] = [
  {
    id: 'release',
    title: '1. Relajación y respiración baja',
    durationSec: 60,
    cue: 'Inhala 4 s por nariz expandiendo costillas y suelta suave en 6–8 s.',
    tip: 'Suelta hombros, mandíbula y cuello antes de emitir sonido.',
    vowelOrSound: 'F / S suave',
  },
  {
    id: 'lip_trill',
    title: '2. Lip Trill (burbujas de labios)',
    durationSec: 90,
    cue: 'Haz deslizar la voz de grave a medio y vuelve sin empujar el volumen.',
    tip: 'Si se cortan los labios, coloca un dedo en cada mejilla y mantén aire constante.',
    vowelOrSound: 'Brrr',
  },
  {
    id: 'hum',
    title: '3. Zumbido resonante en 5ta',
    durationSec: 90,
    cue: 'Sube y baja notas cómodas sintiendo vibración en labios y frente.',
    tip: 'No aprietes los dientes: deja espacio dentro de la boca como si bostezaras.',
    vowelOrSound: 'Mmm',
  },
  {
    id: 'sirens',
    title: '4. Sirenas continuas (registro mixto)',
    durationSec: 90,
    cue: 'Desliza desde tu zona cómoda grave hasta agudo liviano sin cortar el sonido.',
    tip: 'Piensa en volumen medio-suave; si se quiebra, reduce la intensidad.',
    vowelOrSound: 'Ng / Uh',
  },
  {
    id: 'vowels',
    title: '5. Vocalización abierta',
    durationSec: 120,
    cue: 'Canta la escala de 5 notas abriendo con suavidad y manteniendo afinación clara.',
    tip: 'Redondea la boca sin tensar la lengua hacia atrás.',
    vowelOrSound: 'Ma · Me · Mi · Mo · Mu',
  },
]

export function buildExerciseSequence(
  pattern: VocalPattern,
  lowMidi: number,
  highMidi: number,
  direction: PlayDirection
): { phrases: ExercisePhrase[]; warning: string | null } {
  const minOffset = Math.min(...pattern.offsets)
  const maxOffset = Math.max(...pattern.offsets)
  const minRoot = Math.max(36, lowMidi - minOffset)
  const maxRoot = Math.min(84, highMidi - maxOffset)

  if (maxRoot < minRoot) {
    const safeRoot = Math.max(36, Math.min(84, lowMidi))
    return {
      phrases: [
        {
          rootMidi: safeRoot,
          rootName: midiToNote(safeRoot),
          notes: pattern.offsets.map((o) => Math.max(36, Math.min(84, safeRoot + o))),
        },
      ],
      warning: 'El rango elegido es más corto que el salto del patrón; amplía la nota máxima o baja la mínima.',
    }
  }

  const roots: number[] = []
  if (direction === 'up') {
    for (let r = minRoot; r <= maxRoot; r++) roots.push(r)
  } else if (direction === 'down') {
    for (let r = maxRoot; r >= minRoot; r--) roots.push(r)
  } else {
    for (let r = minRoot; r <= maxRoot; r++) roots.push(r)
    for (let r = maxRoot - 1; r >= minRoot; r--) roots.push(r)
  }

  return {
    phrases: roots.map((rootMidi) => ({
      rootMidi,
      rootName: midiToNote(rootMidi),
      notes: pattern.offsets.map((o) => rootMidi + o),
    })),
    warning: null,
  }
}

export function buildShareUrl(params: {
  patternId: string
  lowMidi: number
  highMidi: number
  bpm: number
  subdivision: Subdivision
  direction: PlayDirection
  mode: PlayMode
}): string {
  const url = new URL(window.location.href)
  url.search = ''
  url.searchParams.set('gym', '1')
  url.searchParams.set('p', params.patternId)
  url.searchParams.set('from', midiToNote(params.lowMidi))
  url.searchParams.set('to', midiToNote(params.highMidi))
  url.searchParams.set('bpm', String(params.bpm))
  url.searchParams.set('sub', params.subdivision)
  url.searchParams.set('dir', params.direction)
  url.searchParams.set('mode', params.mode)
  return url.toString()
}

export function parseGymParams(): {
  patternId?: string
  lowMidi?: number
  highMidi?: number
  bpm?: number
  subdivision?: Subdivision
  direction?: PlayDirection
  mode?: PlayMode
} {
  if (typeof window === 'undefined') return {}
  const sp = new URLSearchParams(window.location.search)
  const p = sp.get('p')
  const from = sp.get('from')
  const to = sp.get('to')
  const bpm = Number(sp.get('bpm'))
  const sub = sp.get('sub')
  const dir = sp.get('dir')
  const mode = sp.get('mode')

  const lowMidi = from ? noteToMidi(from) : null
  const highMidi = to ? noteToMidi(to) : null

  return {
    patternId: p && VOCAL_PATTERNS.some((item) => item.id === p) ? p : undefined,
    lowMidi: lowMidi !== null ? Math.max(36, Math.min(83, lowMidi)) : undefined,
    highMidi: highMidi !== null ? Math.max(37, Math.min(84, highMidi)) : undefined,
    bpm: Number.isFinite(bpm) && bpm >= 50 && bpm <= 180 ? Math.round(bpm) : undefined,
    subdivision: sub === '8n' || sub === '16n' ? sub : undefined,
    direction: dir === 'up_down' || dir === 'up' || dir === 'down' ? dir : undefined,
    mode: mode === 'continuous' || mode === 'listen_repeat' ? mode : undefined,
  }
}

export function scheduleWarmNote(
  ctx: BaseAudioContext,
  dest: AudioNode,
  freq: number,
  startTime: number,
  durationSec: number,
  gainLevel = 0.24
): OscillatorNode[] {
  const dur = Math.max(0.08, durationSec)
  const oscMain = ctx.createOscillator()
  const oscHarm = ctx.createOscillator()
  const harmGain = ctx.createGain()
  const filter = ctx.createBiquadFilter()
  const env = ctx.createGain()

  oscMain.type = 'triangle'
  oscMain.frequency.setValueAtTime(freq, startTime)

  oscHarm.type = 'sine'
  oscHarm.frequency.setValueAtTime(freq * 2, startTime)
  harmGain.gain.setValueAtTime(0.06, startTime)

  filter.type = 'lowpass'
  filter.frequency.setValueAtTime(Math.min(4800, Math.max(950, freq * 5)), startTime)
  filter.Q.setValueAtTime(0.8, startTime)

  env.gain.setValueAtTime(0.0001, startTime)
  env.gain.linearRampToValueAtTime(gainLevel, startTime + 0.015)
  env.gain.exponentialRampToValueAtTime(gainLevel * 0.65, startTime + Math.min(dur * 0.55, 0.2))
  env.gain.exponentialRampToValueAtTime(0.0001, startTime + dur + 0.025)

  oscMain.connect(filter)
  oscHarm.connect(harmGain)
  harmGain.connect(filter)
  filter.connect(env)
  env.connect(dest)

  oscMain.start(startTime)
  oscHarm.start(startTime)
  oscMain.stop(startTime + dur + 0.035)
  oscHarm.stop(startTime + dur + 0.035)

  return [oscMain, oscHarm]
}

export function scheduleClickTick(
  ctx: BaseAudioContext,
  dest: AudioNode,
  startTime: number,
  accent = false,
  options?: { freq?: number; gain?: number }
): OscillatorNode {
  const osc = ctx.createOscillator()
  const env = ctx.createGain()
  const freq = options?.freq ?? (accent ? 1050 : 760)
  const peak = options?.gain ?? (accent ? 0.14 : 0.08)
  osc.type = 'sine'
  osc.frequency.setValueAtTime(freq, startTime)
  env.gain.setValueAtTime(0.0001, startTime)
  env.gain.linearRampToValueAtTime(peak, startTime + 0.004)
  env.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.045)
  osc.connect(env)
  env.connect(dest)
  osc.start(startTime)
  osc.stop(startTime + 0.05)
  return osc
}

function floatTo16BitPCM(input: Float32Array): Int16Array {
  const out = new Int16Array(input.length)
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i]))
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff
  }
  return out
}

function encodeStereoMp3(buffer: AudioBuffer, kbps = 128): Blob {
  const sampleRate = buffer.sampleRate
  const encoder = new Mp3Encoder(2, sampleRate, kbps)
  const left = floatTo16BitPCM(buffer.getChannelData(0))
  const right = buffer.numberOfChannels > 1 ? floatTo16BitPCM(buffer.getChannelData(1)) : left
  const mp3Data: BlobPart[] = []
  const blockSize = 1152

  for (let i = 0; i < left.length; i += blockSize) {
    const mp3buf = encoder.encodeBuffer(
      left.subarray(i, i + blockSize),
      right.subarray(i, i + blockSize)
    )
    if (mp3buf.length > 0) mp3Data.push(new Uint8Array(mp3buf))
  }

  const endBuf = encoder.flush()
  if (endBuf.length > 0) mp3Data.push(new Uint8Array(endBuf))
  return new Blob(mp3Data, { type: 'audio/mpeg' })
}

export async function exportExerciseMp3(params: {
  pattern: VocalPattern
  phrases: ExercisePhrase[]
  bpm: number
  subdivision: Subdivision
  mode: PlayMode
  guideDuringRepeat?: boolean
  guideRepeatScale?: number
}): Promise<void> {
  const {
    pattern,
    phrases,
    bpm,
    subdivision,
    mode,
    guideDuringRepeat = true,
    guideRepeatScale = 0.25,
  } = params
  if (!phrases.length) throw new Error('No hay frases para exportar.')

  const stepSec = (60 / bpm) * (subdivision === '16n' ? 0.25 : 0.5)
  const beatSec = 60 / bpm
  const gapBetweenPhrases = mode === 'listen_repeat' ? beatSec : Math.max(0.45, stepSec * 2)
  const sampleRate = 44100

  let cursor = 0.25
  const events: {
    type: 'note' | 'tick'
    freq?: number
    start: number
    dur: number
    accent?: boolean
    gain?: number
  }[] = []

  for (const phrase of phrases) {
    let phraseDur = 0
    phrase.notes.forEach((midi, idx) => {
      const dur = idx === phrase.notes.length - 1 ? stepSec * 1.85 : stepSec * 0.88
      events.push({ type: 'note', freq: midiToFreq(midi), start: cursor, dur, gain: 0.24 })
      const advance = idx === phrase.notes.length - 1 ? stepSec * 2 : stepSec
      cursor += advance
      phraseDur += advance
    })

    if (mode === 'listen_repeat') {
      const snappedBeats = Math.max(1, Math.ceil(phraseDur / beatSec - 1e-4))
      const alignPad = Math.max(0, snappedBeats * beatSec - phraseDur)
      const countInStart = cursor + alignPad

      events.push({ type: 'tick', start: countInStart, dur: 0.05, freq: 880, gain: 0.17 })
      events.push({ type: 'tick', start: countInStart + beatSec, dur: 0.05, freq: 880, gain: 0.14 })
      events.push({ type: 'tick', start: countInStart + beatSec * 2, dur: 0.05, freq: 880, gain: 0.14 })

      const repeatStart = countInStart + beatSec * 3
      events.push({ type: 'tick', start: repeatStart, dur: 0.05, accent: true, freq: 1180, gain: 0.2 })
      for (let b = 1; b < snappedBeats; b++) {
        events.push({ type: 'tick', start: repeatStart + b * beatSec, dur: 0.05, accent: false, freq: 680, gain: 0.08 })
      }
      if (guideDuringRepeat) {
        const repeatGain = Math.max(0.02, 0.24 * Math.max(0.05, Math.min(1, guideRepeatScale)))
        let repCursor = repeatStart
        phrase.notes.forEach((midi, idx) => {
          const isLast = idx === phrase.notes.length - 1
          const dur = isLast ? stepSec * 1.85 : stepSec * 0.88
          events.push({ type: 'note', freq: midiToFreq(midi), start: repCursor, dur, gain: repeatGain })
          repCursor += isLast ? stepSec * 2 : stepSec
        })
      }
      cursor = repeatStart + snappedBeats * beatSec + gapBetweenPhrases
    } else {
      cursor += gapBetweenPhrases
    }
  }

  const totalSec = Math.min(420, cursor + 0.5)
  const offline = new OfflineAudioContext(2, Math.ceil(totalSec * sampleRate), sampleRate)
  const master = offline.createGain()
  master.gain.value = 0.85
  master.connect(offline.destination)

  for (const ev of events) {
    if (ev.start >= totalSec - 0.1) break
    if (ev.type === 'note' && ev.freq) {
      scheduleWarmNote(offline, master, ev.freq, ev.start, ev.dur, ev.gain ?? 0.24)
    } else if (ev.type === 'tick') {
      scheduleClickTick(offline, master, ev.start, Boolean(ev.accent), {
        freq: ev.freq,
        gain: ev.gain,
      })
    }
  }

  const rendered = await offline.startRendering()
  const blob = encodeStereoMp3(rendered, 128)
  const modeTag = mode === 'listen_repeat' ? (guideDuringRepeat ? '_eco_guia' : '_eco_123') : ''
  const firstNote = phrases[0].rootName
  const lastNote = phrases[phrases.length - 1].rootName
  triggerDownload(blob, `auralis_vocalgym_${pattern.id}_${firstNote}-${lastNote}_${bpm}bpm${modeTag}.mp3`)
}
