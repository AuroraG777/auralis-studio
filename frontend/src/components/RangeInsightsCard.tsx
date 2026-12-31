import { useMemo } from 'react'
import { Compass, History, Trash2 } from 'lucide-react'
import { midiToNote } from '../utils/vocalGymPatterns'
import {
  VOICE_TYPE_REFS,
  interpretVocalRange,
  type ComfortZone,
  type RangeHistoryEntry,
  type RangePreferences,
} from '../utils/vocalInsights'

interface RangeInsightsCardProps {
  lowMidi: number
  highMidi: number
  history: RangeHistoryEntry[]
  preferences: RangePreferences
  onChangePreferences: (next: RangePreferences) => void
  onClearHistory: () => void
}

const MIN_MIDI = 36 // C2
const MAX_MIDI = 84 // C6
const TOTAL_ST = MAX_MIDI - MIN_MIDI
const BRIDGE_OPTIONS = Array.from({ length: 21 }, (_, i) => 52 + i) // E3–C5

const COMFORT_OPTIONS: { id: ComfortZone; label: string }[] = [
  { id: 'auto', label: 'Auto' },
  { id: 'low', label: 'Grave' },
  { id: 'mid', label: 'Media' },
  { id: 'high', label: 'Aguda' },
]

function toX(midi: number, left: number, width: number): number {
  const clamped = Math.max(MIN_MIDI, Math.min(MAX_MIDI, midi))
  return left + ((clamped - MIN_MIDI) / TOTAL_ST) * width
}

export function RangeInsightsCard({
  lowMidi,
  highMidi,
  history,
  preferences,
  onChangePreferences,
  onClearHistory,
}: RangeInsightsCardProps) {
  const info = useMemo(
    () => interpretVocalRange(lowMidi, highMidi, preferences),
    [lowMidi, highMidi, preferences]
  )
  const matchIds = useMemo(() => new Set(info.closestTypes.map((c) => c.ref.id)), [info])

  const svgW = 420
  const padL = 74
  const padR = 12
  const plotW = svgW - padL - padR
  const ticks = [36, 48, 60, 72, 84]

  return (
    <div className="space-y-4 pt-2 border-t border-white/[0.06]">
      <div className="glass-card rounded-xl p-4 space-y-3 border border-white/[0.08]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Compass className="w-4 h-4 text-emerald-300 shrink-0" />
            <h3 className="text-xs font-semibold text-white">Lectura orientativa de tu registro</h3>
          </div>
          <span className="px-2.5 py-0.5 rounded-full bg-violet-500/15 border border-violet-400/35 text-[10px] font-mono text-violet-200">
            {info.spanLabel}
          </span>
        </div>

        {/* Ajustes manuales para evitar etiquetas equivocadas por los graves */}
        <div className="rounded-lg bg-black/40 border border-white/[0.07] p-2.5 flex flex-wrap items-center justify-between gap-2.5 text-[11px]">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-zinc-400">Zona más cómoda:</span>
            {COMFORT_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChangePreferences({ ...preferences, comfortZone: opt.id })}
                className={`px-2 py-0.5 rounded-md border transition cursor-pointer ${
                  preferences.comfortZone === opt.id
                    ? 'bg-emerald-500/20 border-emerald-400/45 text-emerald-100'
                    : 'bg-black/40 border-white/[0.08] text-zinc-400 hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5">
            <span className="text-zinc-400">Cambio a mixta:</span>
            <select
              value={preferences.mixBridgeMidi ?? ''}
              onChange={(e) => {
                const raw = e.target.value
                onChangePreferences({
                  ...preferences,
                  mixBridgeMidi: raw ? Number(raw) : null,
                })
              }}
              className="rounded-md bg-zinc-950 border border-white/[0.12] px-2 py-0.5 text-[11px] font-mono text-white outline-none focus:border-violet-400"
            >
              <option value="">Auto</option>
              {BRIDGE_OPTIONS.map((m) => (
                <option key={m} value={m}>
                  {midiToNote(m)}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
          <div className="rounded-lg bg-black/40 border border-white/[0.07] p-2.5 space-y-0.5">
            <div className="text-[10px] uppercase tracking-wider text-zinc-400">Rango compatible</div>
            <div className="font-medium text-white">
              {info.closestTypes.map((c) => c.ref.label).join(' / ')}
            </div>
          </div>
          <div className="rounded-lg bg-black/40 border border-white/[0.07] p-2.5 space-y-0.5">
            <div className="text-[10px] uppercase tracking-wider text-zinc-400">Zona cómoda sugerida</div>
            <div className="font-mono font-medium text-emerald-300">
              {midiToNote(info.comfortLow)}–{midiToNote(info.comfortHigh)}
            </div>
          </div>
          <div className="rounded-lg bg-black/40 border border-white/[0.07] p-2.5 space-y-0.5">
            <div className="text-[10px] uppercase tracking-wider text-zinc-400">
              {preferences.mixBridgeMidi !== null ? 'Tu puente / agudo' : 'Puentes aprox.'}
            </div>
            <div className="font-mono font-medium text-amber-200 text-[11px]">
              {info.lowerBridgeLabel} · {info.upperBridgeLabel}
            </div>
          </div>
        </div>

        {/* Mapa comparativo C2–C6 */}
        <div className="rounded-xl bg-black/45 border border-white/[0.07] p-2.5 space-y-1.5">
          <svg viewBox={`0 0 ${svgW} 146`} className="w-full h-auto select-none">
            {ticks.map((m) => {
              const x = toX(m, padL, plotW)
              return (
                <g key={m}>
                  <line x1={x} y1={10} x2={x} y2={126} stroke="#27272A" strokeWidth={1} />
                  <text x={x} y={140} textAnchor="middle" fontSize={8} fill="#71717A" fontFamily="monospace">
                    {midiToNote(m)}
                  </text>
                </g>
              )
            })}

            <text x={padL - 8} y={24} textAnchor="end" fontSize={8.5} fill="#E4E4E7" fontWeight={600}>
              Tu rango
            </text>
            <rect x={padL} y={16} width={plotW} height={11} rx={5} fill="#18181B" />
            <rect
              x={toX(info.lowMidi, padL, plotW)}
              y={16}
              width={Math.max(4, toX(info.highMidi, padL, plotW) - toX(info.lowMidi, padL, plotW))}
              height={11}
              rx={5}
              fill="#7C3AED"
              opacity={0.75}
            />
            <rect
              x={toX(info.comfortLow, padL, plotW)}
              y={17.5}
              width={Math.max(3, toX(info.comfortHigh, padL, plotW) - toX(info.comfortLow, padL, plotW))}
              height={8}
              rx={4}
              fill="#34D399"
              opacity={0.9}
            />
            <rect
              x={toX(info.lowerBridge[0], padL, plotW)}
              y={14}
              width={Math.max(3, toX(info.lowerBridge[1], padL, plotW) - toX(info.lowerBridge[0], padL, plotW))}
              height={15}
              rx={2}
              fill="none"
              stroke="#FBBF24"
              strokeWidth={1.2}
              strokeDasharray="2 2"
            />
            <rect
              x={toX(info.upperBridge[0], padL, plotW)}
              y={14}
              width={Math.max(3, toX(info.upperBridge[1], padL, plotW) - toX(info.upperBridge[0], padL, plotW))}
              height={15}
              rx={2}
              fill="none"
              stroke="#FBBF24"
              strokeWidth={1.2}
              strokeDasharray="2 2"
            />

            {VOICE_TYPE_REFS.map((vt, idx) => {
              const y = 39 + idx * 14.5
              const isMatch = matchIds.has(vt.id)
              return (
                <g key={vt.id}>
                  <text
                    x={padL - 8}
                    y={y + 7}
                    textAnchor="end"
                    fontSize={8}
                    fill={isMatch ? '#E4E4E7' : '#71717A'}
                    fontWeight={isMatch ? 600 : 400}
                  >
                    {vt.label}
                  </text>
                  <rect
                    x={toX(vt.low, padL, plotW)}
                    y={y}
                    width={Math.max(4, toX(vt.high, padL, plotW) - toX(vt.low, padL, plotW))}
                    height={8}
                    rx={4}
                    fill={isMatch ? '#38BDF8' : '#3F3F46'}
                    opacity={isMatch ? 0.65 : 0.45}
                  />
                </g>
              )
            })}
          </svg>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-zinc-400 pt-0.5">
            <span className="flex items-center gap-1">
              <span className="w-2.5 h-2 rounded-sm bg-violet-600 inline-block" /> Total
            </span>
            <span className="flex items-center gap-1">
              <span className="w-2.5 h-2 rounded-sm bg-emerald-400 inline-block" /> Cómoda
            </span>
            <span className="flex items-center gap-1">
              <span className="w-2.5 h-2 rounded-sm border border-dashed border-amber-400 inline-block" /> Passaggio aprox.
            </span>
            <span className="flex items-center gap-1">
              <span className="w-2.5 h-2 rounded-sm bg-sky-400/70 inline-block" /> Compatible
            </span>
          </div>
        </div>

        <p className="text-[10px] text-zinc-400 leading-relaxed">
          Una voz mezzo también suele alcanzar graves tipo contralto: el tipo vocal real se define más por tu color de timbre y la zona donde cantas cómoda varios minutos seguidos que por las notas extremas.
        </p>
      </div>

      {/* Historial de rangos guardados */}
      {history.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] uppercase tracking-wider text-zinc-400 flex items-center gap-1.5">
              <History className="w-3 h-3 text-violet-300" />
              Registros guardados ({history.length})
            </span>
            <button
              type="button"
              onClick={onClearHistory}
              className="text-[11px] text-zinc-500 hover:text-rose-300 flex items-center gap-1 cursor-pointer"
            >
              <Trash2 className="w-3 h-3" /> Limpiar
            </button>
          </div>
          <div className="space-y-1.5 max-h-36 overflow-y-auto pr-1">
            {history.slice(0, 6).map((entry, idx) => {
              const prev = history[idx + 1]
              const diff = prev ? entry.spanSemitones - prev.spanSemitones : null
              return (
                <div
                  key={entry.id}
                  className="flex items-center justify-between gap-2 text-xs px-3 py-1.5 rounded-lg bg-black/35 border border-white/[0.06]"
                >
                  <div className="flex items-center gap-2">
                    <span className="text-zinc-400">{entry.date}</span>
                    <span className="font-mono text-white">
                      {midiToNote(entry.low)}–{midiToNote(entry.high)}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 font-mono text-[11px]">
                    <span className="text-zinc-400">{entry.spanSemitones} st</span>
                    {diff !== null && diff !== 0 && (
                      <span className={diff > 0 ? 'text-emerald-300' : 'text-amber-300'}>
                        {diff > 0 ? `+${diff}` : diff} st
                      </span>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
