import { Mp3Encoder } from "@breezystack/lamejs"

export type ExportFormat = "wav" | "mp3"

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

export async function exportCustomMixWav(
  stems: [string, string][],
  volumes: Record<string, number>,
  muted: Record<string, boolean>,
  soloed: Record<string, boolean>,
  filename: string,
  format: ExportFormat = "wav"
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

  const decodeCtx = new AudioContext()
  const decoded: { name: string; buffer: AudioBuffer }[] = []

  try {
    for (const [name, url] of activeStems) {
      const res = await fetch(url)
      const arr = await res.arrayBuffer()
      const audioBuffer = await decodeCtx.decodeAudioData(arr)
      decoded.push({ name, buffer: audioBuffer })
    }
  } finally {
    await decodeCtx.close()
  }

  const sampleRate = decoded[0].buffer.sampleRate
  const maxLength = Math.max(...decoded.map((d) => d.buffer.length))
  const offline = new OfflineAudioContext(2, maxLength, sampleRate)

  for (const { name, buffer } of decoded) {
    const source = offline.createBufferSource()
    source.buffer = buffer
    const gain = offline.createGain()
    gain.gain.value = volumes[name] ?? 1
    source.connect(gain)
    gain.connect(offline.destination)
    source.start(0)
  }

  const rendered = await offline.startRendering()
  const blob = format === "mp3" ? encodeMp3(rendered, 320) : encodeWav(rendered)

  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = `${filename.replace(/\.[^/.]+$/, "")}_auralis_mix.${format}`
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}
