import { X, Check, Crown, Sparkles } from 'lucide-react'

interface PricingModalProps {
  open: boolean
  currentRole: string
  onClose: () => void
}

const PLANS = [
  {
    name: 'Free',
    price: '$0',
    period: '/ mes',
    minutes: '15 min / mes',
    features: [
      'Separación 4 Stems estándar',
      'Acapella y Karaoke básico',
      'Detector de BPM, Key y Acordes',
      'Exportación FLAC individual',
    ],
  },
  {
    name: 'Pro',
    price: '$14',
    period: '/ mes',
    minutes: '300 min / mes',
    highlight: true,
    features: [
      'Motor BS-Roformer (Acapella Ultra Pro)',
      'Generador de Armonías y Coros IA',
      'Lead vs. Backing Vocals + Vocal Align',
      'Letra Karaoke sincronizada (.SRT)',
      'Convertidor Audio a MIDI (.MID)',
      'Match EQ por referencia + Stems ZIP',
    ],
  },
  {
    name: 'Studio',
    price: '$39',
    period: '/ mes',
    minutes: 'Ilimitado',
    features: [
      'Todo lo incluido en el plan Pro',
      'Drum Stem Splitter (Bombo/Caja/Platos)',
      'Preparador de Setlist en lote',
      'Postprod de rodajes y Auto-Cut',
      'Prioridad máxima de procesamiento',
    ],
  },
]

export function PricingModal({ open, currentRole, onClose }: PricingModalProps) {
  if (!open) return null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="bg-zinc-900 border border-zinc-800 rounded-2xl max-w-4xl w-full p-6 space-y-6 relative max-h-[90vh] overflow-y-auto">
        <button
          onClick={onClose}
          className="absolute top-4 right-4 p-2 text-zinc-400 hover:text-white rounded-lg hover:bg-zinc-800 cursor-pointer"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="space-y-1">
          <div className="flex items-center gap-2 text-violet-400 text-xs font-medium uppercase tracking-wider">
            <Sparkles className="w-4 h-4" /> Planes Auralis Studio
          </div>
          <h2 className="text-2xl font-bold text-white">Elige tu capacidad de estudio</h2>
          <p className="text-xs text-zinc-400">
            Tu plan actual: <strong className="text-emerald-400 uppercase">{currentRole}</strong>
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {PLANS.map((plan) => {
            const isCurrent = currentRole.toLowerCase() === plan.name.toLowerCase()
            return (
              <div
                key={plan.name}
                className={`rounded-2xl p-5 border flex flex-col justify-between space-y-5 ${
                  plan.highlight
                    ? 'border-violet-500 bg-violet-500/10'
                    : 'border-zinc-800 bg-zinc-950'
                }`}
              >
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <span className="text-base font-semibold text-white flex items-center gap-1.5">
                      {plan.name === 'Studio' && <Crown className="w-4 h-4 text-amber-400" />}
                      {plan.name}
                    </span>
                    <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-violet-300">
                      {plan.minutes}
                    </span>
                  </div>

                  <div className="flex items-baseline gap-1">
                    <span className="text-3xl font-bold text-white">{plan.price}</span>
                    <span className="text-xs text-zinc-400">{plan.period}</span>
                  </div>

                  <ul className="space-y-2 text-xs text-zinc-300">
                    {plan.features.map((feat) => (
                      <li key={feat} className="flex items-start gap-2">
                        <Check className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                        <span>{feat}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <button
                  onClick={onClose}
                  className={`w-full py-2.5 rounded-xl text-xs font-medium transition cursor-pointer ${
                    isCurrent
                      ? 'bg-zinc-800 text-zinc-400'
                      : plan.highlight
                        ? 'bg-violet-600 hover:bg-violet-500 text-white'
                        : 'bg-zinc-800 hover:bg-zinc-700 text-white'
                  }`}
                >
                  {isCurrent ? 'Plan Actual' : currentRole.toLowerCase() === 'founder' ? 'Incluido en Founder' : `Elegir ${plan.name}`}
                </button>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}