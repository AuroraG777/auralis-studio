import { useEffect, useMemo, useState } from 'react'
import { Activity, Play, Scale, Square, Trash2, TrendingUp, Wind } from 'lucide-react'
import {
  BREATH_CONTEXT_LABELS,
  computeBreathStats,
  computeSZRatio,
  interpretBreath,
  type BreathLevelColor,
  type BreathRecord,
} from '../utils/vocalInsights'

interface BreathInsightsCardProps {
  records: BreathRecord[]
  onClear: () => void
}

const PACER_PHASES = [
  { label: 'Inhala suave por nariz', seconds: 4, scale: 'scale-100', ring: 'border-sky-400 bg-sky-500/15' },
  { label: 'Sostén sin apretar', seconds: 4, scale: 'scale-100', ring: 'border-violet-400 bg-violet-500/20' },
  { label: 'Suelta en "sss" pareja', seconds: 12, scale: 'scale-75', ring: 'border-emerald-400 bg-emerald-500/15' },
] as const

const LEVEL_BADGE_CLASSES: Record<BreathLevelColor, string> = {
  amber: 'bg-amber-500/15 border-amber-400/35 text-amber-200',
  sky: 'bg-sky-500/15 border-sky-400/35 text-sky-200',
  emerald: 'bg-emerald-500/15 border-emerald-400/35 text-emerald-200',
  violet: 'bg-violet-500/15 border-violet-400/35 text-violet-200',
}

function stabilityBadgeClass(label: BreathRecord['stabilityLabel']): string {
  if (label === 'Muy pareja') return 'bg-emerald-500/15 border-emerald-400/35 text-emerald-200'
  if (label === 'Aceptable') return 'bg-amber-500/15 border-amber-400/35 text-amber-200'
  return 'bg-rose-500/15 border-rose-400/35 text-rose-200'
}

export function BreathInsightsCard({ records, onClear }: BreathInsightsCardProps) {
  const [pacerOpen, setPacerOpen] = useState(false)
  const [pacerRunning, setPacerRunning] = useState(false)
  const [phaseIdx, setPhaseIdx] = useState(0)
  const [secLeft, setSecLeft] = useState<number>(PACER_PHASES[0].seconds)

  useEffect(() => {
    if (!pacerRunning) return
    const id = window.setInterval(() => {
      setSecLeft((prev) => {
        if (prev <= 1) {
          setPhaseIdx((curr) => {
            const next = (curr + 1) % PACER_PHASES.length
            setSecLeft(PACER_PHASES[next].seconds)
            return next
          })
          return PACER_PHASES[0].seconds
        }
        return prev - 1
      })
    }, 1000)
    return () => window.clearInterval(id)
  }, [pacerRunning])

  const togglePacer = () => {
    if (pacerRunning) {
      setPacerRunning(false)
    } else {
      setPhaseIdx(0)
      setSecLeft(PACER_PHASES[0].seconds)
      setPacerRunning(true)
    }
  }

  const latest = records[0] || null
  const stats = useMemo(() => computeBreathStats(records), [records])
  const interp = useMemo(() => (latest ? interpretBreath(latest.seconds) : null), [latest])
  const szInfo = useMemo(() => computeSZRatio(records), [records])
  const chartRecords = useMemo(() => [...records].reverse(), [records])
  const currentPacer = PACER_PHASES[phaseIdx]

  const sparklinePath = useMemo(() => {
    const pts = latest?.curve
    if (!pts || pts.length < 2) return null
    const w = 260
    const h = 42
    const step = w / (pts.length - 1)
    return pts
      .map((val, i) => {
        const x = (i * step).toFixed(1)
        const y = (h - 4 - (val / 100) * (h - 8)).toFixed(1)
        return `${i === 0 ? 'M' : 'L'}${x},${y}`
      })
      .join(' ')
  }, [latest])

  const maxScale = Math.max(20, Math.ceil((stats.best || 20) / 5) * 5)
  const chartW = 360
  const chartH = 112
  const padL = 28
  const padR = 10
  const padT = 16
  const padB = 22
  const plotW = chartW - padL - padR
  const plotH = chartH - padT - padB
  const avgY = padT + plotH - (Math.min(maxScale, stats.avg) / maxScale) * plotH

  return (
    <div className="space-y-4 pt-1 border-t border-white/[0.06]">
      {/* Guía visual de respiración 4-4-12 */}
      <div className="space-y-2.5">
        <button
          type="button"
          onClick={() => {
            if (pacerOpen && pacerRunning) setPacerRunning(false)
            setPacerOpen((v) => !v)
          }}
          className="w-full flex items-center justify-between px-3 py-2 rounded-xl bg-black/35 hover:bg-white/[0.05] border border-white/[0.08] text-xs text-zinc-200 transition cursor-pointer"
        >
          <span className="flex items-center gap-2">
            <Wind className="w-3.5 h-3.5 text-sky-300" />
            <span>Guía previa de preparación (4–4–12 s)</span>
          </span>
          <span className="text-[11px] text-zinc-400">{pacerOpen ? 'Ocultar' : 'Abrir'}</span>
        </button>

        {pacerOpen && (
          <div className="glass-card rounded-xl p-4 flex flex-col items-center gap-3">
            <div className="h-24 flex items-center justify-center">
              <div
                className={`w-20 h-20 rounded-full border-2 flex flex-col items-center justify-center transition-all duration-1000 ease-in-out ${
                  pacerRunning ? `${currentPacer.scale} ${currentPacer.ring}` : 'scale-90 border-white/15 bg-black/40'
                }`}
              >
                <span className="font-mono text-lg font-semibold text-white">
                  {pacerRunning ? secLeft : '4-4-12'}
                </span>
              </div>
            </div>
            <div className="text-center space-y-0.5">
              <div className="text-xs font-medium text-white">
                {pacerRunning ? currentPacer.label : 'Inhala 4 s · Sostén 4 s · "sss" 12 s'}
              </div>
              <p className="text-[10px] text-zinc-500">
                Detén el ciclo si sientes mareo, falta de aire o tensión en el cuello.
              </p>
            </div>
            <button
              type="button"
              onClick={togglePacer}
              className={`px-3.5 py-1.5 rounded-lg text-[11px] font-medium flex items-center gap-1.5 cursor-pointer transition ${
                pacerRunning
                  ? 'bg-rose-500/20 border border-rose-400/40 text-rose-200 hover:bg-rose-500/30'
                  : 'bg-sky-500/20 border border-sky-400/40 text-sky-100 hover:bg-sky-500/30'
              }`}
            >
              {pacerRunning ? <Square className="w-3 h-3" /> : <Play className="w-3 h-3" />}
              <span>{pacerRunning ? 'Detener guía' : 'Iniciar ciclo'}</span>
            </button>
          </div>
        )}
      </div>

      {/* Relación S / Z */}
      {szInfo && (
        <div className="rounded-xl bg-black/40 border border-white/[0.08] p-3 flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-0.5 min-w-0">
            <div className="flex items-center gap-2 text-xs">
              <Scale className="w-3.5 h-3.5 text-violet-300 shrink-0" />
              <span className="font-medium text-white">Relación S / Z:</span>
              <span className="font-mono font-semibold text-white">{szInfo.ratio.toFixed(2)}</span>
              <span className={`px-2 py-0.5 rounded-full text-[10px] font-medium border ${LEVEL_BADGE_CLASSES[szInfo.color]}`}>
                {szInfo.label}
              </span>
            </div>
            <p className="text-[10px] text-zinc-400">{szInfo.note}</p>
          </div>
          <div className="text-[10px] font-mono text-zinc-400 shrink-0">
            S {szInfo.sSeconds.toFixed(1)}s / Z {szInfo.zSeconds.toFixed(1)}s
          </div>
        </div>
      )}

      {/* Interpretación del último intento + sparkline */}
      {latest && interp && (
        <div className="glass-card rounded-xl p-3.5 space-y-2.5 border border-white/[0.08]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="px-2 py-0.5 rounded-md bg-white/[0.07] text-[10px] font-mono text-zinc-200">
                {(latest.sound || 'sss').toUpperCase()}
              </span>
              {latest.context && (
                <span className="px-2 py-0.5 rounded-md bg-white/[0.05] text-[10px] text-zinc-300">
                  {BREATH_CONTEXT_LABELS[latest.context]}
                </span>
              )}
              <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-medium border ${LEVEL_BADGE_CLASSES[interp.color]}`}>
                {interp.level}
              </span>
              {latest.stabilityLabel && typeof latest.stabilityPct === 'number' && (
                <span className={`px-2 py-0.5 rounded-full text-[10px] font-medium border flex items-center gap-1 ${stabilityBadgeClass(latest.stabilityLabel)}`}>
                  <Activity className="w-3 h-3" />
                  {latest.stabilityLabel} · {latest.stabilityPct}%
                  {latest.dropouts ? ` (${latest.dropouts} ${latest.dropouts === 1 ? 'corte' : 'cortes'})` : ''}
                </span>
              )}
            </div>
            {stats.deltaFromAvg !== null && (
              <span className={`text-[11px] font-mono flex items-center gap-1 ${stats.deltaFromAvg >= 0 ? 'text-emerald-300' : 'text-amber-300'}`}>
                <TrendingUp className="w-3 h-3" />
                {stats.deltaFromAvg >= 0 ? `+${stats.deltaFromAvg.toFixed(1)}` : stats.deltaFromAvg.toFixed(1)} s vs media
              </span>
            )}
          </div>

          {sparklinePath && (
            <div className="rounded-lg bg-black/45 border border-white/[0.06] px-2.5 py-1.5 space-y-1">
              <div className="flex justify-between text-[10px] text-zinc-500">
                <span>Forma del último soplo ({(latest.sound || 'sss').toUpperCase()})</span>
                <span>inicio → final</span>
              </div>
              <svg viewBox="0 0 260 42" className="w-full h-10 select-none">
                <line x1={0} y1={38} x2={260} y2={38} stroke="#27272A" strokeWidth={1} />
                <path
                  d={sparklinePath}
                  fill="none"
                  stroke={latest.stabilityLabel === 'Muy pareja' ? '#34D399' : '#38BDF8'}
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
          )}

          <p className="text-[11px] text-zinc-200 leading-relaxed">{interp.description}</p>
          <p className="text-[11px] text-zinc-400 leading-relaxed">
            <span className="text-zinc-300 font-medium">Foco sugerido:</span> {interp.tip}
          </p>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-white/[0.06] text-[10px] text-zinc-500">
            <span>Referencia orientativa: varía según complexión e intensidad del soplo.</span>
            {stats.consistencyLabel && (
              <span className="font-mono text-zinc-400">Regularidad: {stats.consistencyLabel}</span>
            )}
          </div>
        </div>
      )}

      {/* Gráfico SVG de evolución */}
      {records.length >= 2 && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[10px] text-zinc-400">
            <span className="uppercase tracking-wider">Evolución (últimos {chartRecords.length})</span>
            <span className="font-mono">Línea punteada: media ({stats.avg.toFixed(1)} s)</span>
          </div>
          <div className="rounded-xl bg-black/40 border border-white/[0.07] p-2">
            <svg viewBox={`0 0 ${chartW} ${chartH}`} className="w-full h-auto select-none">
              <text x={padL - 4} y={padT + 4} textAnchor="end" fontSize={8} fill="#71717A" fontFamily="monospace">
                {maxScale}s
              </text>
              <text x={padL - 4} y={padT + plotH} textAnchor="end" fontSize={8} fill="#71717A" fontFamily="monospace">
                0
              </text>
              <line x1={padL} y1={padT + plotH} x2={chartW - padR} y2={padT + plotH} stroke="#27272A" strokeWidth={1} />
              <line
                x1={padL}
                y1={avgY}
                x2={chartW - padR}
                y2={avgY}
                stroke="#A78BFA"
                strokeWidth={1}
                strokeDasharray="3 3"
                opacity={0.75}
              />
              {chartRecords.map((rec, i) => {
                const slotW = plotW / chartRecords.length
                const barW = Math.min(26, Math.max(10, slotW * 0.58))
                const x = padL + i * slotW + (slotW - barW) / 2
                const h = Math.max(3, (rec.seconds / maxScale) * plotH)
                const y = padT + plotH - h
                const isBest = rec.seconds === stats.best
                const isLatest = i === chartRecords.length - 1
                const fill = isBest ? '#34D399' : isLatest ? '#8B5CF6' : rec.sound === 'zzz' ? '#38BDF8' : '#3F3F46'
                return (
                  <g key={rec.id}>
                    <title>
                      {`${rec.date} (${(rec.sound || 'sss').toUpperCase()}): ${rec.seconds.toFixed(2)} s${
                        rec.stabilityLabel ? ` · ${rec.stabilityLabel} (${rec.stabilityPct}%)` : ''
                      }`}
                    </title>
                    <rect x={x} y={y} width={barW} height={h} rx={3} fill={fill} />
                    <text
                      x={x + barW / 2}
                      y={y - 3}
                      textAnchor="middle"
                      fontSize={7.5}
                      fill={isBest ? '#A7F3D0' : '#D4D4D8'}
                      fontFamily="monospace"
                    >
                      {rec.seconds.toFixed(0)}
                    </text>
                    <text
                      x={x + barW / 2}
                      y={chartH - 7}
                      textAnchor="middle"
                      fontSize={7}
                      fill="#71717A"
                      fontFamily="monospace"
                    >
                      {(rec.sound || 'sss')[0].toUpperCase()}
                    </text>
                  </g>
                )
              })}
            </svg>
          </div>
        </div>
      )}

      {/* Historial detallado */}
      {records.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] uppercase tracking-wider text-zinc-400">Últimos intentos</span>
            <button
              type="button"
              onClick={onClear}
              className="text-[11px] text-zinc-500 hover:text-rose-300 flex items-center gap-1 cursor-pointer"
            >
              <Trash2 className="w-3 h-3" /> Limpiar
            </button>
          </div>
          <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
            {records.map((rec) => (
              <div
                key={rec.id}
                className="flex items-center justify-between gap-2 text-xs px-3 py-1.5 rounded-lg bg-black/35 border border-white/[0.06]"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="px-1.5 py-0.5 rounded bg-white/[0.06] text-[10px] font-mono text-zinc-300">
                    {(rec.sound || 'sss').toUpperCase()}
                  </span>
                  <span className="text-zinc-400 truncate">
                    {rec.date}
                    {rec.context ? ` · ${BREATH_CONTEXT_LABELS[rec.context]}` : ''}
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {rec.stabilityLabel && (
                    <span className="text-[10px] font-mono text-zinc-400">
                      {rec.stabilityLabel}
                    </span>
                  )}
                  <span className="font-mono text-white">{rec.seconds.toFixed(2)} s</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
