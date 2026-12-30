import * as Tone from "tone"
import { Mp3Encoder } from "@breezystack/lamejs"
import { fetchWithStemCache } from "./stemCache"
import { classifyStemBus, isShowLrClickStem, stretchAudioBuffer } from "./signalsmithEngine"

export type ExportFormat = "mp3" | "wav" | "flac"

function getAudioContextConstructor(): typeof AudioContext {
  return (
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
  )
}

function floatTo16BitPCM(input: Float32Array): Int16Array {
  const out = new Int16Array(input.length)
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i]))
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff
  }
  return out
}

function encodeWav(buffer: AudioBuffer): Blob {
  const numChannels = Math.min(buffer.numberOfChannels, 2)
  const sampleRate = buffer.sampleRate
  const length = buffer.length
  const bytesPerSample = 2
  const blockAlign = numChannels * bytesPerSample
  const dataSize = length * blockAlign
  const arrayBuffer = new ArrayBuffer(44 + dataSize)
  const view = new DataView(arrayBuffer)

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i))
  }

  writeString(0, "RIFF")
  view.setUint32(4, 36 + dataSize, true)
  writeString(8, "WAVE")
  writeString(12, "fmt ")
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, numChannels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * blockAlign, true)
  view.setUint16(32, blockAlign, true)
  view.setUint16(34, 16, true)
  writeString(36, "data")
  view.setUint32(40, dataSize, true)

  const channels: Float32Array[] = []
  for (let c = 0; c < numChannels; c++) channels.push(buffer.getChannelData(c))

  let offset = 44
  for (let i = 0; i < length; i++) {
    for (let c = 0; c < numChannels; c++) {
      const sample = Math.max(-1, Math.min(1, channels[c][i]))
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true)
      offset += 2
    }
  }

  return new Blob([arrayBuffer], { type: "audio/wav" })
}

function encodeMp3(buffer: AudioBuffer, kbps = 320): Blob {
  const numChannels = Math.min(buffer.numberOfChannels, 2)
  const sampleRate = buffer.sampleRate
  const encoder = new Mp3Encoder(numChannels, sampleRate, kbps)
  const left = floatTo16BitPCM(buffer.getChannelData(0))
  const right = numChannels > 1 ? floatTo16BitPCM(buffer.getChannelData(1)) : left

  const mp3Data: BlobPart[] = []
  const blockSize = 1152

  for (let i = 0; i < left.length; i += blockSize) {
    const leftChunk = left.subarray(i, i + blockSize)
    const rightChunk = right.subarray(i, i + blockSize)
    const mp3buf =
      numChannels === 1
        ? encoder.encodeBuffer(leftChunk)
        : encoder.encodeBuffer(leftChunk, rightChunk)
    if (mp3buf.length > 0) mp3Data.push(new Uint8Array(mp3buf))
  }

  const endBuf = encoder.flush()
  if (endBuf.length > 0) mp3Data.push(new Uint8Array(endBuf))

  return new Blob(mp3Data, { type: "audio/mpeg" })
}

export function triggerDownload(blob: Blob, downloadName: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = downloadName
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

export async function downloadRemoteFile(url: string, downloadName: string) {
  const res = await fetchWithStemCache(url)
  if (!res.ok) {
    throw new Error(`No se pudo descargar ${downloadName} (HTTP ${res.status}).`)
  }
  const blob = await res.blob()
  triggerDownload(blob, downloadName)
}

async function processStemFallback(
  stemName: string,
  buffer: AudioBuffer,
  livePitch: number,
  liveTempo: number
): Promise<AudioBuffer> {
  const bus = classifyStemBus(stemName)
  const effectivePitch = bus === "perc" && !isShowLrClickStem(stemName) ? 0 : livePitch
  const safeTempo = Math.max(0.5, Math.min(2.0, liveTempo))
  const needsFx = Math.abs(effectivePitch) > 1e-4 || Math.abs(safeTempo - 1.0) > 1e-4
  if (!needsFx) return buffer

  const outDuration = buffer.duration / safeTempo + 0.12
  const toneBuffer = await Tone.Offline(({ destination }) => {
    const pitchNode = new Tone.PitchShift({
      pitch: effectivePitch,
      windowSize: 0.12,
      delayTime: 0,
      feedback: 0,
      wet: Math.abs(effectivePitch) > 1e-4 ? 1 : 0,
    }).connect(destination)

    const player = new Tone.Player(buffer)
    player.playbackRate = safeTempo
    player.connect(pitchNode)
    player.start(0)
  }, outDuration, Math.min(2, buffer.numberOfChannels), buffer.sampleRate)

  const raw = toneBuffer.get()
  if (!raw) throw new Error(`Error al renderizar ${stemName}.`)
  return raw
}

async function processStemBuffer(
  stemName: string,
  buffer: AudioBuffer,
  livePitch: number,
  liveTempo: number,
  targetCtx: BaseAudioContext
): Promise<AudioBuffer> {
  try {
    return await stretchAudioBuffer(buffer, stemName, livePitch, liveTempo, targetCtx)
  } catch (err) {
    console.warn(`[Auralis] Signalsmith offline fallback en "${stemName}":`, err)
    return processStemFallback(stemName, buffer, livePitch, liveTempo)
  }
}

export async function exportCustomMixWav(
  stems: [string, string][],
  volumes: Record<string, number>,
  muted: Record<string, boolean>,
  soloed: Record<string, boolean>,
  filename: string,
  format: ExportFormat = "wav",
  livePitch = 0,
  liveTempo = 1.0
) {
  const anySolo = Object.values(soloed).some(Boolean)
  const activeStems = stems.filter(([name]) => {
    const isMutedBySolo = anySolo && !soloed[name]
    const vol = volumes[name] ?? 1
    return !muted[name] && !isMutedBySolo && vol > 0
  })

  if (!activeStems.length) {
    throw new Error("Activa al menos una pista antes de exportar la mezcla.")
  }

  const AudioCtx = getAudioContextConstructor()
  const decodeCtx = new AudioCtx()

  let rendered: AudioBuffer
  try {
    let sampleRate = 0
    let maxLength = 0
    let mixLeft = new Float32Array(0)
    let mixRight = new Float32Array(0)

    for (const [name, url] of activeStems) {
      const res = await fetchWithStemCache(url)
      if (!res.ok) {
        throw new Error(`No se pudo cargar ${name} (HTTP ${res.status}).`)
      }
      const arr = await res.arrayBuffer()
      const decoded = await decodeCtx.decodeAudioData(arr)
      const processed = await processStemBuffer(name, decoded, livePitch, liveTempo, decodeCtx)

      if (sampleRate === 0) sampleRate = processed.sampleRate
      const len = processed.length
      if (len > maxLength) {
        const nextLeft = new Float32Array(len)
        const nextRight = new Float32Array(len)
        nextLeft.set(mixLeft)
        nextRight.set(mixRight)
        mixLeft = nextLeft
        mixRight = nextRight
        maxLength = len
      }

      const gain = volumes[name] ?? 1
      const ch0 = processed.getChannelData(0)
      const ch1 = processed.numberOfChannels > 1 ? processed.getChannelData(1) : ch0

      for (let i = 0; i < len; i++) {
        mixLeft[i] += ch0[i] * gain
        mixRight[i] += ch1[i] * gain
      }
    }

    let peak = 0
    for (let i = 0; i < maxLength; i++) {
      const al = Math.abs(mixLeft[i])
      const ar = Math.abs(mixRight[i])
      if (al > peak) peak = al
      if (ar > peak) peak = ar
    }
    if (peak > 0.99) {
      const scale = 0.99 / peak
      for (let i = 0; i < maxLength; i++) {
        mixLeft[i] *= scale
        mixRight[i] *= scale
      }
    }

    rendered = decodeCtx.createBuffer(2, Math.max(1, maxLength), sampleRate || 44100)
    rendered.getChannelData(0).set(mixLeft)
    rendered.getChannelData(1).set(mixRight)
  } finally {
    await decodeCtx.close()
  }

  const outExt: "mp3" | "wav" = format === "mp3" ? "mp3" : "wav"
  const blob = outExt === "mp3" ? encodeMp3(rendered, 320) : encodeWav(rendered)
  const pitchTag = Math.abs(livePitch) > 1e-4 ? `_${livePitch > 0 ? "+" : ""}${livePitch}st` : ""
  triggerDownload(blob, `${filename.replace(/\.[^/.]+$/, "")}_auralis_mix${pitchTag}.${outExt}`)
}

export async function buildStemBlob(
  stemName: string,
  url: string,
  format: ExportFormat = "mp3",
  livePitch = 0,
  liveTempo = 1.0
): Promise<{ blob: Blob; ext: "mp3" | "wav" | "flac" }> {
  const bus = classifyStemBus(stemName)
  const effectivePitch = bus === "perc" && !isShowLrClickStem(stemName) ? 0 : livePitch
  const needsLiveFx = Math.abs(effectivePitch) > 1e-4 || Math.abs(liveTempo - 1.0) > 1e-4

  const res = await fetchWithStemCache(url)
  if (!res.ok) {
    throw new Error(`No se pudo descargar ${stemName} (HTTP ${res.status}).`)
  }

  if (format === "flac" && !needsLiveFx) {
    return { blob: await res.blob(), ext: "flac" }
  }

  const AudioCtx = getAudioContextConstructor()
  const decodeCtx = new AudioCtx()
  let rendered: AudioBuffer
  try {
    const arr = await res.arrayBuffer()
    const audioBuffer = await decodeCtx.decodeAudioData(arr)
    rendered = await processStemBuffer(stemName, audioBuffer, livePitch, liveTempo, decodeCtx)
  } finally {
    await decodeCtx.close()
  }

  const outExt: "mp3" | "wav" = format === "mp3" ? "mp3" : "wav"
  const blob = outExt === "mp3" ? encodeMp3(rendered, 320) : encodeWav(rendered)
  return { blob, ext: outExt }
}

export async function exportSingleStem(
  stemName: string,
  url: string,
  prefix: string,
  format: ExportFormat = "mp3",
  livePitch = 0,
  liveTempo = 1.0
) {
  const { blob, ext } = await buildStemBlob(stemName, url, format, livePitch, liveTempo)
  const pitchTag = Math.abs(livePitch) > 1e-4 ? `_${livePitch > 0 ? "+" : ""}${livePitch}st` : ""
  triggerDownload(blob, `${prefix}_${stemName}${pitchTag}.${ext}`)
  return ext
}