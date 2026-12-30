import * as Tone from "tone"
import { Mp3Encoder } from "@breezystack/lamejs"
import { fetchWithStemCache } from "./stemCache"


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

async function renderMixBuffer(
  decoded: { name: string; buffer: AudioBuffer; gain: number }[],
  livePitch = 0,
  liveTempo = 1.0
): Promise<AudioBuffer> {
  const sampleRate = decoded[0].buffer.sampleRate
  const maxDuration = Math.max(...decoded.map((d) => d.buffer.duration))
  const needsLiveFx = Math.abs(livePitch) > 1e-4 || Math.abs(liveTempo - 1.0) > 1e-4

  if (!needsLiveFx) {
    const maxLength = Math.max(...decoded.map((d) => d.buffer.length))
    const offline = new OfflineAudioContext(2, maxLength, sampleRate)
    for (const { buffer, gain: g } of decoded) {
      const source = offline.createBufferSource()
      source.buffer = buffer
      const gainNode = offline.createGain()
      gainNode.gain.value = g
      source.connect(gainNode)
      gainNode.connect(offline.destination)
      source.start(0)
    }
    return offline.startRendering()
  }

  const safeTempo = Math.max(0.5, Math.min(2.0, liveTempo))
  const outDuration = maxDuration / safeTempo + 0.15
  const toneBuffer = await Tone.Offline(({ destination }) => {
    const pitchNode = new Tone.PitchShift({
      pitch: livePitch,
      windowSize: 0.1,
      delayTime: 0,
      feedback: 0,
      wet: Math.abs(livePitch) > 1e-4 ? 1 : 0,
    }).connect(destination)

    for (const { buffer, gain: g } of decoded) {
      const player = new Tone.Player(buffer)
      player.playbackRate = safeTempo
      const gainNode = new Tone.Gain(g).connect(pitchNode)
      player.connect(gainNode)
      player.start(0)
    }
  }, outDuration, 2, sampleRate)

  const raw = toneBuffer.get()
  if (!raw) throw new Error("Error al renderizar el audio con efectos en vivo.")
  return raw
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
  const decoded: { name: string; buffer: AudioBuffer; gain: number }[] = []

  try {
    for (const [name, url] of activeStems) {
      const res = await fetch(url)
      if (!res.ok) {
        throw new Error(`No se pudo cargar ${name} (HTTP ${res.status}).`)
      }
      const arr = await res.arrayBuffer()
      const audioBuffer = await decodeCtx.decodeAudioData(arr)
      decoded.push({ name, buffer: audioBuffer, gain: volumes[name] ?? 1 })
    }
  } finally {
    await decodeCtx.close()
  }

  const rendered = await renderMixBuffer(decoded, livePitch, liveTempo)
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
  const needsLiveFx = Math.abs(livePitch) > 1e-4 || Math.abs(liveTempo - 1.0) > 1e-4
  const res = await fetch(url)
  if (!res.ok) {
    throw new Error(`No se pudo descargar ${stemName} (HTTP ${res.status}).`)
  }

  if (format === "flac" && !needsLiveFx) {
    return { blob: await res.blob(), ext: "flac" }
  }

  const AudioCtx = getAudioContextConstructor()
  const decodeCtx = new AudioCtx()
  let audioBuffer: AudioBuffer
  try {
    const arr = await res.arrayBuffer()
    audioBuffer = await decodeCtx.decodeAudioData(arr)
  } finally {
    await decodeCtx.close()
  }

  const rendered = await renderMixBuffer(
    [{ name: stemName, buffer: audioBuffer, gain: 1 }],
    livePitch,
    liveTempo
  )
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
