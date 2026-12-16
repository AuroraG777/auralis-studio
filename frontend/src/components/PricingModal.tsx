import { useState } from 'react'
import { X, Check, Copy, MessageCircle, Sparkles, Coins, ShieldCheck, Crown, Info } from 'lucide-react'

interface PricingModalProps {
  open: boolean
  currentRole: string
  creditsSongs: number
  userEmail?: string
  onClose: () => void
}

const CREDIT_PACKS = [
  {
    id: 'pack_5',
    name: 'Pack Inicial',
    credits: 5,
    priceLabel: '$3.990',
    perSong: '$798 c/u',
    features: [
      '1 canción = 1 crédito (sin vencimiento)',
      '4 Stems y 6 Stems Pro · BS-Roformer SW',
      'DrumSep 6 piezas (Kick, Snare, Toms, HH, Ride, Crash)',
      'Descarga MP3 320 kbps, WAV y FLAC original',
    ],
  },
  {
    id: 'pack_10',
    name: 'Pack Estudio',
    credits: 10,
    priceLabel: '$6.990',
    perSong: '$699 c/u',
    highlight: true,
    features: [
      'Todo lo del Pack Inicial (sin vencimiento)',
      'Vocal Lab (Lead vs. Coros) y Karaoke',
      'Pista Show L/R + click separado + BPM',
      'EQ Master interactivo y export en ZIP',
    ],
  },
  {
    id: 'pack_25',
    name: 'Pack Banda',
    credits: 25,
    priceLabel: '$14.990',
    perSong: '$600 c/u',
    features: [
      'Ideal para repertorios, bandas y coros',
      'Incluye todos los módulos de Auralis Studio',
      'Sin vencimiento ni cobros mensuales',
      'Mejor precio por canción procesada',
    ],
  },
]

const BANK_NAME = import.meta.env.VITE_BANK_NAME || ''
const BANK_ACCOUNT_TYPE = import.meta.env.VITE_BANK_ACCOUNT_TYPE || ''
const BANK_ACCOUNT_NUMBER = import.meta.env.VITE_BANK_ACCOUNT_NUMBER || ''
const BANK_HOLDER = import.meta.env.VITE_BANK_HOLDER || ''
const BANK_RUT = import.meta.env.VITE_BANK_RUT || ''
const BANK_EMAIL = import.meta.env.VITE_BANK_EMAIL || ''
const WHATSAPP_RAW = import.meta.env.VITE_WHATSAPP_NUMBER || ''

const HAS_BANK_INFO = Boolean(BANK_NAME && BANK_ACCOUNT_NUMBER)
const WHATSAPP_DIGITS = WHATSAPP_RAW.replace(/\D/g, '')

export function PricingModal({ open, currentRole, creditsSongs, userEmail, onClose }: PricingModalProps) {
  const [selectedPackId, setSelectedPackId] = useState<string>('pack_10')
  const [copied, setCopied] = useState(false)

  if (!open) return null

  const selectedPack = CREDIT_PACKS.find((p) => p.id === selectedPackId) || CREDIT_PACKS[1]
  const roleLower = currentRole.toLowerCase()
  const isFounder = roleLower === 'founder'
  const isPro = roleLower === 'pro'
  const roleLabel = isFounder ? 'FOUNDER' : isPro ? 'PRO' : 'FREE'

  const transferLines = [
    BANK_HOLDER && `Nombre: ${BANK_HOLDER}`,
    BANK_RUT && `RUT: ${BANK_RUT}`,
    BANK_NAME && `Banco: ${BANK_NAME}`,
    BANK_ACCOUNT_TYPE && `Tipo: ${BANK_ACCOUNT_TYPE}`,
    BANK_ACCOUNT_NUMBER && `N° Cuenta: ${BANK_ACCOUNT_NUMBER}`,
    BANK_EMAIL && `Correo: ${BANK_EMAIL}`,
    `Monto: ${selectedPack.priceLabel} CLP (${selectedPack.name} - ${selectedPack.credits} créditos)`,
    userEmail && `Cuenta Auralis: ${userEmail}`,
  ].filter(Boolean) as string[]

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(transferLines.join('\n'))
      setCopied(true)
      setTimeout(() => setCopied(false), 2200)
    } catch {
      /* silencioso */
    }
  }

  const waMessage = encodeURIComponent(
    `Hola! Quiero recargar el ${selectedPack.name} (${selectedPack.credits} créditos - ${selectedPack.priceLabel} CLP) en Auralis Studio.\nMi correo de cuenta es: ${userEmail || 'sin correo'}`
  )
  const waHref = WHATSAPP_DIGITS ? `https://wa.me/${WHATSAPP_DIGITS}?text=${waMessage}` : ''

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        className="bg-[#0d0d16] border border-white/12 rounded-2xl max-w-4xl w-full p-5 sm:p-6 space-y-5 relative max-h-[92vh] overflow-y-auto shadow-2xl shadow-black/80"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Cerrar"
          className="absolute top-4 right-4 p-2 text-zinc-400 hover:text-white rounded-lg hover:bg-white/[0.06] cursor-pointer"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="space-y-1.5 pr-10">
          <div className="flex items-center gap-2 text-violet-400 text-[11px] font-medium uppercase tracking-wider">
            <Sparkles className="w-3.5 h-3.5" /> Créditos Auralis Studio · Beta
          </div>
          <h2 className="text-xl sm:text-2xl font-bold text-white">Recarga créditos por canción</h2>
          <div className="text-xs text-zinc-400 flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold border ${
                isFounder
                  ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-300'
                  : isPro
                    ? 'border-violet-400/45 bg-violet-500/20 text-violet-200'
                    : 'border-white/12 bg-white/[0.05] text-zinc-300'
              }`}
            >
              {isFounder && <Crown className="w-3 h-3 text-amber-400" />}
              Plan {roleLabel}
            </span>
            <span className="text-zinc-600">•</span>
            <span>
              Saldo actual:{' '}
              <strong className={isFounder ? 'text-emerald-400' : creditsSongs > 0 ? 'text-violet-300' : 'text-amber-300'}>
                {isFounder ? 'Ilimitado' : `${creditsSongs} ${creditsSongs === 1 ? 'crédito' : 'créditos'}`}
              </strong>
            </span>
            <span className="text-zinc-600">•</span>
            <span>Sin suscripción mensual ni vencimiento</span>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
          {CREDIT_PACKS.map((pack) => {
            const isSelected = selectedPack.id === pack.id
            return (
              <button
                key={pack.id}
                type="button"
                onClick={() => setSelectedPackId(pack.id)}
                className={`text-left rounded-2xl p-4 border flex flex-col justify-between space-y-4 transition cursor-pointer ${
                  isSelected
                    ? 'border-violet-400/70 bg-violet-500/12 shadow-[0_0_24px_-10px_rgba(139,92,246,0.65)]'
                    : pack.highlight
                      ? 'border-violet-500/35 bg-violet-500/[0.06] hover:border-violet-400/60'
                      : 'border-white/[0.09] bg-black/35 hover:border-white/25'
                }`}
              >
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-white flex items-center gap-1.5">
                      <Coins className="w-4 h-4 text-violet-300" />
                      {pack.name}
                    </span>
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-black/50 border border-white/10 text-violet-200">
                      {pack.credits} canciones
                    </span>
                  </div>

                  <div>
                    <div className="flex items-baseline gap-1.5">
                      <span className="text-2xl sm:text-3xl font-bold text-white">{pack.priceLabel}</span>
                      <span className="text-[11px] text-zinc-400">CLP · pago único</span>
                    </div>
                    <div className="text-[11px] text-emerald-300/90 font-mono mt-0.5">{pack.perSong}</div>
                  </div>

                  <ul className="space-y-1.5 text-[11px] text-zinc-300">
                    {pack.features.map((feat) => (
                      <li key={feat} className="flex items-start gap-2">
                        <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                        <span>{feat}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div
                  className={`w-full py-2 rounded-xl text-center text-xs font-medium transition ${
                    isSelected
                      ? 'bg-violet-600 text-white'
                      : 'bg-white/[0.06] text-zinc-300'
                  }`}
                >
                  {isSelected ? 'Pack seleccionado' : 'Elegir este pack'}
                </div>
              </button>
            )
          })}
        </div>

        <div className="rounded-2xl border border-white/[0.09] bg-black/40 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-semibold text-white">
                Activación por transferencia · {selectedPack.name} ({selectedPack.priceLabel} CLP)
              </h3>
              <p className="text-[11px] text-zinc-400">
                Envía el comprobante indicando tu correo ({userEmail || 'tu cuenta'}) y activamos tus créditos al instante.
              </p>
            </div>
            <div className="flex items-center gap-2">
              {HAS_BANK_INFO && (
                <button
                  type="button"
                  onClick={handleCopy}
                  className="px-3 py-1.5 rounded-lg border border-white/12 bg-white/[0.05] hover:bg-white/[0.1] text-xs font-medium text-zinc-100 flex items-center gap-1.5 cursor-pointer transition"
                >
                  {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  {copied ? 'Copiado' : 'Copiar datos'}
                </button>
              )}
              {waHref && (
                <a
                  href={waHref}
                  target="_blank"
                  rel="noreferrer"
                  className="px-3 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/40 text-xs font-medium text-emerald-200 flex items-center gap-1.5 transition"
                >
                  <MessageCircle className="w-3.5 h-3.5" />
                  Avisar por WhatsApp
                </a>
              )}
            </div>
          </div>

          {HAS_BANK_INFO ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 pt-1 text-[11px]">
              {transferLines.slice(0, 6).map((line) => (
                <div
                  key={line}
                  className="px-2.5 py-1.5 rounded-lg bg-white/[0.03] border border-white/[0.06] font-mono text-zinc-200 truncate"
                >
                  {line}
                </div>
              ))}
            </div>
          ) : (
            <p className="text-[11px] text-zinc-300 bg-white/[0.03] border border-white/[0.06] rounded-xl px-3 py-2">
              Escríbeme por Instagram o WhatsApp indicando el <strong className="text-white">{selectedPack.name}</strong> y tu correo <strong className="font-mono text-violet-200">{userEmail}</strong> para enviarte los datos de transferencia y cargar tus {selectedPack.credits} créditos.
            </p>
          )}
        </div>

        <div className="rounded-2xl border border-white/[0.08] bg-white/[0.02] p-4 space-y-2.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
            <Info className="w-4 h-4 text-violet-300 shrink-0" />
            Cómo funcionan los créditos y los planes en la beta
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[11px] text-zinc-300 leading-relaxed">
            <div className="space-y-1">
              <div className="font-semibold text-white">1 canción procesada = 1 crédito</div>
              <p className="text-zinc-400">
                El crédito se descuenta al iniciar el procesamiento y da acceso a todos los módulos (Vocal Lab, 6 Stems Pro · SW, DrumSep 6 piezas y Pista Show L/R). Los créditos no vencen.
              </p>
            </div>
            <div className="space-y-1">
              <div className="font-semibold text-white">Plan FREE y Plan PRO</div>
              <p className="text-zinc-400">
                Toda cuenta nueva parte en <strong className="text-zinc-200">FREE</strong> con 0 créditos. En esta etapa beta, tanto <strong className="text-zinc-200">FREE</strong> como <strong className="text-violet-200">PRO</strong> acceden a las mismas herramientas usando su saldo de créditos; <strong className="text-violet-200">PRO</strong> distingue a usuarios frecuentes o de estudio.
              </p>
            </div>
            <div className="space-y-1">
              <div className="font-semibold text-white">Mezcla y descargas sin costo extra</div>
              <p className="text-zinc-400">
                Una vez procesada una canción, puedes abrir el Mixer, mover el EQ, tono o tempo en vivo y descargar stems, mezcla o ZIP en MP3, WAV o FLAC las veces que quieras sin gastar más créditos.
              </p>
            </div>
            <div className="space-y-1">
              <div className="font-semibold text-white">Reembolsos y respaldo de tus archivos</div>
              <p className="text-zinc-400">
                Si un trabajo falla en el servidor, el crédito vuelve solo a tu saldo. Recuerda descargar tus stems al terminar, ya que los archivos antiguos pueden limpiarse para liberar espacio.
              </p>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 text-[11px] text-zinc-400">
          <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>Cobro manual por transferencia durante la beta: sin renovación automática ni cargos sorpresa.</span>
        </div>
      </div>
    </div>
  )
}
