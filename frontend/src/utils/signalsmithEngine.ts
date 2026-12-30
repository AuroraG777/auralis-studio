import SignalsmithStretch, { type StretchNode } from 'signalsmith-stretch'

export type StemBusType = 'vocal' | 'music' | 'perc'

export function isShowLrClickStem(stemName: string): boolean {
  const n = stemName.toLowerCase()
  return n.includes('show_live_lr') || n.includes('lr_click')
}

export function classifyStemBus(stemName: string): StemBusType {
  const n = stemName.toLowerCase()

  if (isShowLrClickStem(n)) return 'music'

  if (
    n === 'click_track' ||
    n.includes('click') ||
    n.includes('drum') ||
    n.includes('kick') ||
    n.includes('snare') ||
    /(^|[_-])toms?([_-]|$)/.test(n) ||
    n.includes('hihat') ||
    n.includes('hi-hat') ||
    n.includes('ride') ||
    n.includes('crash') ||
    n.includes('cymbal') ||
    n.includes('perc')
  ) {
    return 'perc'
  }

  if (
    n.includes('vocal') ||
    n === 'original_dry' ||
    n === 'clean_wet' ||
    n === 'acapella'
  ) {
    return 'vocal'
  }

  return 'music'
}

export async function createLiveStretchNode(
  ctx: AudioContext,
  options?: { isVocal?: boolean }
): Promise<{ node: StretchNode; latencySec: number }> {
  const node = await SignalsmithStretch(ctx, {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [2],
  })

  await node.configure({
    preset: 'default',
    splitComputation: true,
  })

  await node.schedule({
    active: false,
    semitones: 0,
    tonalityHz: 8000,
    formantCompensation: Boolean(options?.isVocal),
    formantBaseHz: 0,
  })

  const rawLatency = await node.latency()
  const latencySec = Number.isFinite(rawLatency) ? Math.max(0, Math.min(0.95, rawLatency)) : 0.08
  return { node, latencySec }
}

async function renderChannelsOffline(
  channels: Float32Array[],
  sampleRate: number,
  semitones: number,
  tempo: number,
  formantCompensation: boolean
): Promise<AudioBuffer> {
  const safeTempo = Math.max(0.5, Math.min(2.0, tempo))
  const channelCount = Math.max(1, Math.min(2, channels.length))
  const inputDuration = channels[0].length / sampleRate
  const outLength = Math.max(1, Math.ceil((inputDuration / safeTempo) * sampleRate))

  const offline = new OfflineAudioContext(channelCount, outLength, sampleRate)
  const stretch = await SignalsmithStretch(offline, {
    numberOfInputs: 0,
    numberOfOutputs: 1,
    outputChannelCount: [channelCount],
  })

  await stretch.configure({
    preset: 'default',
    splitComputation: false,
  })

  const copies = channels.slice(0, channelCount).map((ch) => new Float32Array(ch))
  await stretch.addBuffers(copies)
  stretch.connect(offline.destination)

  await stretch.schedule({
    output: 0,
    active: true,
    input: 0,
    rate: safeTempo,
    semitones,
    tonalityHz: 8000,
    formantCompensation: formantCompensation && Math.abs(semitones) > 1e-4,
    formantBaseHz: 0,
  })

  return offline.startRendering()
}

export async function stretchAudioBuffer(
  buffer: AudioBuffer,
  stemName: string,
  semitones: number,
  tempo: number,
  targetCtx: BaseAudioContext
): Promise<AudioBuffer> {
  const safeTempo = Math.max(0.5, Math.min(2.0, tempo))
  const needsTempo = Math.abs(safeTempo - 1.0) > 1e-4
  const needsPitch = Math.abs(semitones) > 1e-4

  if (isShowLrClickStem(stemName) && buffer.numberOfChannels >= 2) {
    if (!needsTempo && !needsPitch) return buffer

    const leftOrig = buffer.getChannelData(0)
    const rightOrig = buffer.getChannelData(1)

    const leftRendered = needsTempo
      ? (await renderChannelsOffline([leftOrig], buffer.sampleRate, 0, safeTempo, false)).getChannelData(0)
      : leftOrig

    const rightRendered = needsTempo || needsPitch
      ? (await renderChannelsOffline([rightOrig], buffer.sampleRate, semitones, safeTempo, false)).getChannelData(0)
      : rightOrig

    const outLen = Math.max(leftRendered.length, rightRendered.length)
    const merged = targetCtx.createBuffer(2, outLen, buffer.sampleRate)
    merged.getChannelData(0).set(leftRendered.subarray(0, outLen))
    merged.getChannelData(1).set(rightRendered.subarray(0, outLen))
    return merged
  }

  const bus = classifyStemBus(stemName)
  const effectiveSemitones = bus === 'perc' ? 0 : semitones
  if (Math.abs(effectiveSemitones) <= 1e-4 && !needsTempo) {
    return buffer
  }

  const srcChannels: Float32Array[] = [buffer.getChannelData(0)]
  if (buffer.numberOfChannels >= 2) {
    srcChannels.push(buffer.getChannelData(1))
  } else {
    srcChannels.push(buffer.getChannelData(0))
  }

  return renderChannelsOffline(
    srcChannels,
    buffer.sampleRate,
    effectiveSemitones,
    safeTempo,
    bus === 'vocal'
  )
}