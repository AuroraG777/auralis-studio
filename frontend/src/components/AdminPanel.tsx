import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import {
  RefreshCw, ShieldCheck, Users, History, HardDrive,
  Trash2, Loader2, AlertTriangle, CheckCircle2, Clock,
  XCircle, Coins,
} from 'lucide-react'

const API_URL = import.meta.env.VITE_API_URL

interface AdminUser {
  id: string
  email: string
  role: string
  is_admin: boolean
  credits_songs: number
  total_purchased: number
  total_used: number
  plan_tier?: string | null
  created_at?: string | null
  total_jobs: number
  completed_jobs: number
  failed_jobs: number
  active_storage_jobs: number
  last_job_at?: string | null
}

interface AdminTransaction {
  id: string
  user_id: string
  user_email: string
  amount: number
  reason: string
  job_id?: string | null
  note?: string | null
  created_at?: string | null
}

interface AdminJob {
  id: string
  user_id: string
  user_email: string
  title: string
  module: string
  status: string
  error_message?: string | null
  duration_seconds?: number | null
  created_at?: string | null
  credit_charged: boolean
  storage_cleaned: boolean
  has_storage_files: boolean
  storage_file_count: number
  output_keys: string[]
}

interface AdminOverview {
  stats: {
    total_users: number
    total_credits_in_circulation: number
    total_purchased: number
    total_used: number
    completed_jobs: number
    failed_jobs: number
    jobs_with_storage: number
  }
  users: AdminUser[]
  transactions: AdminTransaction[]
  recent_jobs: AdminJob[]
}

const REASON_LABELS: Record<string, string> = {
  purchase: 'Compra',
  job_usage: 'Uso canción',
  refund: 'Reembolso',
  admin_adjust: 'Ajuste manual',
  bonus: 'Regalo',
}

function fmtDate(iso?: string | null) {
  if (!iso) return '—'
  try {
    return new Date(iso).toLocaleString('es-CL', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return iso
  }
}

export function AdminPanel({ onBalanceChanged }: { onBalanceChanged?: () => void }) {
  const [data, setData] = useState<AdminOverview | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [subTab, setSubTab] = useState<'users' | 'jobs' | 'history'>('users')
  const [busyUserId, setBusyUserId] = useState<string | null>(null)
  const [cleaningJobId, setCleaningJobId] = useState<string | null>(null)
  const [noteByUser, setNoteByUser] = useState<Record<string, string>>({})
  const [customByUser, setCustomByUser] = useState<Record<string, string>>({})
  const [toast, setToast] = useState<string | null>(null)

  const getHeaders = useCallback(async () => {
    const { data: { session } } = await supabase.auth.getSession()
    if (!session?.access_token) throw new Error('Sesión no iniciada.')
    return {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.access_token}`,
    }
  }, [])

  const loadOverview = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const headers = await getHeaders()
      const res = await fetch(`${API_URL}/api/admin/overview`, { headers })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        throw new Error(err.detail || `Error cargando panel admin (HTTP ${res.status}).`)
      }
      const json: AdminOverview = await res.json()
      setData(json)
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Error cargando panel admin.')
    } finally {
      setLoading(false)
    }
  }, [getHeaders])

  useEffect(() => {
    loadOverview()
  }, [loadOverview])

  const showToast = (msg: string) => {
    setToast(msg)
    setTimeout(() => setToast(null), 3200)
  }

  const adjustCredits = async (
    user: AdminUser,
    delta: number,
    reason: 'purchase' | 'admin_adjust' | 'bonus' = delta > 0 ? 'purchase' : 'admin_adjust',
    planTier?: string
  ) => {
    if (!delta || busyUserId) return
    setBusyUserId(user.id)
    setError(null)
    try {
      const headers = await getHeaders()
      const note = (noteByUser[user.id] || '').trim()
      const res = await fetch(`${API_URL}/api/admin/users/${user.id}/credits`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          delta,
          reason,
          note: note || undefined,
          plan_tier: planTier || undefined,
        }),
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        throw new Error(err.detail || 'No se pudo ajustar el saldo.')
      }
      const result = await res.json()
      setNoteByUser((p) => ({ ...p, [user.id]: '' }))
      setCustomByUser((p) => ({ ...p, [user.id]: '' }))
      showToast(`${user.email}: saldo actualizado a ${result.new_balance} créditos (${result.applied_delta > 0 ? '+' : ''}${result.applied_delta}).`)
      await loadOverview()
      onBalanceChanged?.()
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Error ajustando créditos.')
    } finally {
      setBusyUserId(null)
    }
  }

  const changeUserRole = async (user: AdminUser, role: 'free' | 'pro') => {
    if (busyUserId || user.is_admin || user.role === role) return
    setBusyUserId(user.id)
    setError(null)
    try {
      const headers = await getHeaders()
      const res = await fetch(`${API_URL}/api/admin/users/${user.id}/role`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ role }),
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        throw new Error(err.detail || 'No se pudo cambiar el rol.')
      }
      showToast(`${user.email}: rol actualizado a ${role.toUpperCase()}.`)
      await loadOverview()
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Error cambiando rol.')
    } finally {
      setBusyUserId(null)
    }
  }

  const cleanJobStorage = async (job: AdminJob) => {
    if (cleaningJobId) return
    if (!confirm(`¿Borrar los archivos de audio de "${job.title}" en Supabase Storage?\n\nSe conservará la fila de historial.`)) return
    setCleaningJobId(job.id)
    setError(null)
    try {
      const headers = await getHeaders()
      const res = await fetch(`${API_URL}/api/admin/jobs/${job.id}/clean-storage`, {
        method: 'POST',
        headers,
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        throw new Error(err.detail || 'No se pudo limpiar el almacenamiento.')
      }
      const result = await res.json()
      showToast(`Eliminados ${result.removed_count} archivos de "${job.title}".`)
      await loadOverview()
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Error limpiando Storage.')
    } finally {
      setCleaningJobId(null)
    }
  }

  return (
    <div className="space-y-5">
      <div className="glass-panel rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <h2 className="text-base sm:text-lg font-semibold text-white flex items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-emerald-400" />
              Panel de Administración · Créditos y Storage
            </h2>
            <p className="text-xs text-zinc-400">
              Gestiona saldos por transferencia, revisa jobs de Modal y libera archivos antiguos en Supabase Storage.
            </p>
          </div>
          <button
            type="button"
            onClick={loadOverview}
            disabled={loading}
            className="px-3 py-1.5 rounded-xl border border-white/12 bg-white/[0.05] hover:bg-white/[0.1] disabled:opacity-50 text-xs font-medium text-zinc-100 flex items-center gap-1.5 cursor-pointer transition"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Actualizar
          </button>
        </div>

        {toast && (
          <div className="px-3 py-2 rounded-xl border border-emerald-400/35 bg-emerald-500/15 text-xs text-emerald-200 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{toast}</span>
          </div>
        )}

        {error && (
          <div className="px-3 py-2 rounded-xl border border-red-400/35 bg-red-500/15 text-xs text-red-200 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {data && (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-xl border border-white/[0.08] bg-black/35 p-3">
              <div className="text-[11px] text-zinc-400 flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5 text-violet-300" /> Usuarios
              </div>
              <div className="text-xl font-bold text-white mt-1">{data.stats.total_users}</div>
            </div>
            <div className="rounded-xl border border-white/[0.08] bg-black/35 p-3">
              <div className="text-[11px] text-zinc-400 flex items-center gap-1.5">
                <Coins className="w-3.5 h-3.5 text-amber-300" /> En circulación
              </div>
              <div className="text-xl font-bold text-white mt-1">{data.stats.total_credits_in_circulation}</div>
              <div className="text-[10px] text-zinc-500">Vendidos: {data.stats.total_purchased} · Usados: {data.stats.total_used}</div>
            </div>
            <div className="rounded-xl border border-white/[0.08] bg-black/35 p-3">
              <div className="text-[11px] text-zinc-400 flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-300" /> Jobs OK / Fallidos
              </div>
              <div className="text-xl font-bold text-white mt-1">
                {data.stats.completed_jobs}{' '}
                <span className="text-sm font-normal text-red-300">/ {data.stats.failed_jobs}</span>
              </div>
            </div>
            <div className="rounded-xl border border-white/[0.08] bg-black/35 p-3">
              <div className="text-[11px] text-zinc-400 flex items-center gap-1.5">
                <HardDrive className="w-3.5 h-3.5 text-cyan-300" /> Jobs con audio
              </div>
              <div className="text-xl font-bold text-white mt-1">{data.stats.jobs_with_storage}</div>
              <div className="text-[10px] text-zinc-500">En Supabase Storage</div>
            </div>
          </div>
        )}

        <div className="flex items-center gap-1.5 border-b border-white/[0.08] pb-2">
          {[
            { id: 'users' as const, label: 'Usuarios y saldos', icon: Users },
            { id: 'jobs' as const, label: 'Jobs y Storage', icon: HardDrive },
            { id: 'history' as const, label: 'Movimientos', icon: History },
          ].map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setSubTab(id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 cursor-pointer transition ${
                subTab === id
                  ? 'bg-violet-500/20 text-violet-100 border border-violet-400/40'
                  : 'text-zinc-400 hover:text-white border border-transparent hover:bg-white/[0.04]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {label}
            </button>
          ))}
        </div>

        {loading && !data ? (
          <div className="py-12 flex items-center justify-center gap-2 text-xs text-zinc-400">
            <Loader2 className="w-4 h-4 animate-spin text-violet-400" /> Cargando datos...
          </div>
        ) : null}

        {/* TAB 1: Usuarios */}
        {data && subTab === 'users' && (
          <div className="space-y-2.5">
            <div className="rounded-xl border border-white/[0.07] bg-white/[0.025] px-3.5 py-2.5 text-[11px] text-zinc-300 space-y-1">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <span><strong className="text-zinc-100">FREE:</strong> rol por defecto (0 créditos).</span>
                <span><strong className="text-violet-200">PRO:</strong> etiqueta de cliente frecuente/estudio; usa las mismas herramientas y <strong>sí descuenta créditos</strong> (no da uso infinito ni acceso Admin).</span>
                <span><strong className="text-emerald-300">FOUNDER:</strong> exclusivo de tu cuenta.</span>
              </div>
              <div className="text-zinc-400">
                Referencia rápida de packs: <strong className="text-zinc-200">+5</strong> Inicial ($3.990) · <strong className="text-zinc-200">+10</strong> Estudio ($6.990) · <strong className="text-zinc-200">+25</strong> Banda ($14.990) — sin vencimiento, 1 canción = 1 crédito.
              </div>
            </div>
            {data.users.map((u) => {
              const isBusy = busyUserId === u.id
              const customVal = parseInt(customByUser[u.id] || '', 10)
              return (
                <div
                  key={u.id}
                  className="rounded-xl border border-white/[0.08] bg-black/35 p-3.5 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-medium text-white truncate">{u.email}</span>
                        {u.is_admin ? (
                          <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded border border-emerald-400/40 bg-emerald-500/15 text-emerald-300">
                            founder
                          </span>
                        ) : (
                          <div className="inline-flex items-center rounded-md border border-white/10 bg-black/50 overflow-hidden">
                            {(['free', 'pro'] as const).map((r, idx) => (
                              <button
                                key={r}
                                type="button"
                                disabled={isBusy}
                                onClick={() => changeUserRole(u, r)}
                                className={`px-2 py-0.5 text-[10px] font-mono uppercase transition cursor-pointer disabled:opacity-50 ${
                                  idx > 0 ? 'border-l border-white/10' : ''
                                } ${
                                  u.role === r
                                    ? r === 'pro'
                                      ? 'bg-violet-500/25 text-violet-200 font-semibold'
                                      : 'bg-white/[0.12] text-white font-semibold'
                                    : 'text-zinc-500 hover:text-zinc-200'
                                }`}
                              >
                                {r}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="text-[11px] text-zinc-400 flex flex-wrap items-center gap-x-3 gap-y-0.5 mt-0.5">
                        <span>Comprados: <strong className="text-zinc-200">{u.total_purchased}</strong></span>
                        <span>Usados: <strong className="text-zinc-200">{u.total_used}</strong></span>
                        <span>Jobs: <strong className="text-emerald-300">{u.completed_jobs}</strong> ok / <strong className="text-red-300">{u.failed_jobs}</strong> fail</span>
                        <span>Con audio: <strong className="text-cyan-300">{u.active_storage_jobs}</strong></span>
                        <span>Último: {fmtDate(u.last_job_at)}</span>
                      </div>
                    </div>

                    <div className="px-3 py-1.5 rounded-xl bg-violet-500/12 border border-violet-400/30 text-right">
                      <div className="text-[9px] uppercase tracking-wider text-violet-300">Saldo</div>
                      <div className="text-base font-bold font-mono text-white leading-tight">
                        {u.is_admin ? '∞' : u.credits_songs}
                      </div>
                    </div>
                  </div>

                  {!u.is_admin && (
                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-white/[0.06]">
                      <input
                        type="text"
                        placeholder="Nota (ej: Pack 10 trans. hoy)"
                        value={noteByUser[u.id] || ''}
                        onChange={(e) => setNoteByUser((p) => ({ ...p, [u.id]: e.target.value }))}
                        className="flex-1 min-w-[180px] rounded-lg border border-white/10 bg-black/50 px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-violet-400/50"
                      />
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => adjustCredits(u, 1, 'bonus')}
                          className="px-2.5 py-1.5 rounded-lg border border-emerald-400/35 bg-emerald-500/15 hover:bg-emerald-500/25 disabled:opacity-50 text-xs font-mono font-semibold text-emerald-200 cursor-pointer transition"
                        >
                          +1
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => adjustCredits(u, 5, 'purchase', 'pack_5')}
                          className="px-2.5 py-1.5 rounded-lg border border-emerald-400/35 bg-emerald-500/15 hover:bg-emerald-500/25 disabled:opacity-50 text-xs font-mono font-semibold text-emerald-200 cursor-pointer transition"
                        >
                          +5
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => adjustCredits(u, 10, 'purchase', 'pack_10')}
                          className="px-2.5 py-1.5 rounded-lg border border-violet-400/45 bg-violet-500/20 hover:bg-violet-500/30 disabled:opacity-50 text-xs font-mono font-semibold text-violet-100 cursor-pointer transition"
                        >
                          +10
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => adjustCredits(u, 25, 'purchase', 'pack_25')}
                          className="px-2.5 py-1.5 rounded-lg border border-cyan-400/40 bg-cyan-500/15 hover:bg-cyan-500/25 disabled:opacity-50 text-xs font-mono font-semibold text-cyan-100 cursor-pointer transition"
                        >
                          +25
                        </button>
                        <button
                          type="button"
                          disabled={isBusy || u.credits_songs <= 0}
                          onClick={() => adjustCredits(u, -1, 'admin_adjust')}
                          className="px-2.5 py-1.5 rounded-lg border border-red-400/30 bg-red-500/10 hover:bg-red-500/20 disabled:opacity-40 text-xs font-mono font-semibold text-red-200 cursor-pointer transition"
                        >
                          -1
                        </button>
                        <div className="flex items-center gap-1">
                          <input
                            type="number"
                            placeholder="±N"
                            value={customByUser[u.id] || ''}
                            onChange={(e) => setCustomByUser((p) => ({ ...p, [u.id]: e.target.value }))}
                            className="w-16 rounded-lg border border-white/10 bg-black/50 px-2 py-1.5 text-xs font-mono text-zinc-100 outline-none focus:border-violet-400/50"
                          />
                          <button
                            type="button"
                            disabled={isBusy || Number.isNaN(customVal) || customVal === 0}
                            onClick={() => adjustCredits(u, customVal, customVal > 0 ? 'purchase' : 'admin_adjust')}
                            className="px-2.5 py-1.5 rounded-lg border border-white/12 bg-white/[0.06] hover:bg-white/[0.12] disabled:opacity-40 text-xs text-zinc-100 cursor-pointer transition"
                          >
                            {isBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Aplicar'}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}

        {/* TAB 2: Jobs y Storage */}
        {data && subTab === 'jobs' && (
          <div className="space-y-2">
            {data.recent_jobs.map((j) => (
              <div
                key={j.id}
                className="rounded-xl border border-white/[0.08] bg-black/35 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    {j.status === 'completed' ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    ) : j.status === 'failed' ? (
                      <XCircle className="w-3.5 h-3.5 text-red-400 shrink-0" />
                    ) : (
                      <Clock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    )}
                    <span className="text-xs font-medium text-white truncate max-w-[260px]">{j.title}</span>
                    <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white/[0.05] text-zinc-400">
                      {j.module}
                    </span>
                    {j.credit_charged && (
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-violet-500/15 text-violet-200 border border-violet-400/25">
                        -1 cr
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-zinc-400 flex flex-wrap items-center gap-x-2.5">
                    <span>{j.user_email}</span>
                    <span>{fmtDate(j.created_at)}</span>
                    {j.duration_seconds ? <span>{Math.round(j.duration_seconds)}s</span> : null}
                    <span>{j.storage_cleaned ? 'Storage limpio' : `${j.storage_file_count} archivo(s)`}</span>
                  </div>
                  {j.error_message && (
                    <div className="text-[10px] text-red-300 truncate">{j.error_message}</div>
                  )}
                </div>

                {j.has_storage_files && (
                  <button
                    type="button"
                    disabled={cleaningJobId !== null}
                    onClick={() => cleanJobStorage(j)}
                    className="px-2.5 py-1.5 rounded-lg border border-amber-400/35 bg-amber-500/10 hover:bg-amber-500/20 disabled:opacity-50 text-[11px] font-medium text-amber-200 flex items-center gap-1.5 cursor-pointer transition shrink-0"
                  >
                    {cleaningJobId === j.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                    Limpiar audio
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {/* TAB 3: Movimientos */}
        {data && subTab === 'history' && (
          <div className="space-y-1.5">
            {data.transactions.length === 0 ? (
              <div className="py-8 text-center text-xs text-zinc-500">Todavía no hay movimientos de créditos.</div>
            ) : (
              data.transactions.map((t) => (
                <div
                  key={t.id}
                  className="rounded-xl border border-white/[0.06] bg-black/30 px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className={`font-mono font-bold ${t.amount > 0 ? 'text-emerald-300' : 'text-red-300'}`}>
                        {t.amount > 0 ? `+${t.amount}` : t.amount}
                      </span>
                      <span className="text-zinc-200 font-medium">{t.user_email}</span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/[0.05] text-zinc-400">
                        {REASON_LABELS[t.reason] || t.reason}
                      </span>
                    </div>
                    {t.note && <div className="text-[11px] text-zinc-400 truncate mt-0.5">{t.note}</div>}
                  </div>
                  <div className="text-[11px] font-mono text-zinc-500">{fmtDate(t.created_at)}</div>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  )
}
