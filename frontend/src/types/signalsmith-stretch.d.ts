declare module 'signalsmith-stretch' {
    export interface SignalsmithConfigureOptions {
      blockMs?: number | null
      intervalMs?: number
      splitComputation?: boolean
      preset?: 'default' | 'cheaper'
    }
  
    export interface SignalsmithScheduleOptions {
      output?: number
      active?: boolean
      input?: number
      rate?: number
      semitones?: number
      tonalityHz?: number
      formantSemitones?: number
      formantCompensation?: boolean
      formantBaseHz?: number
      loopStart?: number
      loopEnd?: number
    }
  
    export interface StretchNode extends AudioWorkletNode {
      inputTime: number
      configure(options: SignalsmithConfigureOptions): Promise<void>
      schedule(options: SignalsmithScheduleOptions): Promise<void>
      start(when?: number, offset?: number, duration?: number, rate?: number, semitones?: number): Promise<void>
      stop(when?: number): Promise<void>
      addBuffers(buffers: Float32Array[]): Promise<number>
      dropBuffers(toSeconds?: number): Promise<{ start: number; end: number } | void>
      latency(): Promise<number>
      setUpdateInterval(seconds: number, callback?: ((time: number) => void) | null): Promise<void>
    }
  
    export default function SignalsmithStretch(
      audioContext: BaseAudioContext,
      options?: AudioWorkletNodeOptions
    ): Promise<StretchNode>
  }