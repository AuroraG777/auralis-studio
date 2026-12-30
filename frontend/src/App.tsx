import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from './lib/supabase'
import { deleteJobStemsFromCache } from './utils/stemCache'
import { Auth } from './components/Auth'
import { AuralisLogo } from './components/AuralisLogo'
import { UploadPanel } from './components/UploadPanel'
import { Mixer } from './components/Mixer'
import { JobHistory } from './components/JobHistory'
import { NotesPanel } from './components/NotesPanel'
import { LogOut, Crown, Mic2, Layers, Video, Radio, Coins, ShieldCheck, Dumbbell, RefreshCw } from 'lucide-react'
import type { Session } from '@supabase/supabase-js'
import type { AudioJob, AudioModule, UserProfile } from './types/audio'

const PricingModal = lazy(() =>
  import('./components/PricingModal').then((m) => ({ default: m.PricingModal }))
)
const AdminPanel = lazy(() =>
  import('./components/AdminPanel').then((m) => ({ default: m.AdminPanel }))
)
const VocalGym = lazy(() =>
  import('./components/VocalGym').then((m) => ({ default: m.VocalGym }))
)

const API_URL = import.meta.env.VITE_API_URL

const TOP_MODULES: { id: AudioModule; label: string; icon: typeof Mic2 }[] = [
  { id: 'vocal_lab', label: 'Vocal Lab', icon: Mic2 },
  { id: 'studio_stems', label: 'Estudio & Prod', icon: Layers },
  { id: 'post_prod', label: 'Postprod & Video', icon: Video },
  { id: 'master_broadcast', label: 'Master & Broadcast', icon: Radio },
]

export default function App() {
  const [session, setSession] = useState<Session | null>(null)
  const [profile, setProfile] = useState<UserProfile | null>(null)
  const [profileLoading, setProfileLoading] = useState(true)
  const [profileError, setProfileError] = useState(false)
  const [releasingJobId, setReleasingJobId] = useState<string | null>(null)
  const profileReqRef = useRef(0)
  const [jobs, setJobs] = useState<AudioJob[]>([])
  const [activeJob, setActiveJob] = useState<AudioJob | null>(null)
  const [activeModule, setActiveModule] = useState<AudioModule>('studio_stems')
  const [activeView, setActiveView] = useState<'studio' | 'admin' | 'gym'>(() =>
    typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('gym') === '1'
      ? 'gym'
      : 'studio'
  )
  const [uploading, setUploading] = useState(false)
  const [pricingOpen, setPricingOpen] = useState(false)

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session))
    const { data: listener } = supabase.auth.onAuthStateChange((_e, s) => {
      setSession(s)
      if (!s) {
        profileReqRef.current += 1
        setProfile(null)
        setProfileError(false)
        setProfileLoading(false)
        setJobs([])
        setActiveJob(null)
      }
    })
    return () => listener.subscription.unsubscribe()
  }, [])

  const getAuthHeaders = useCallback(async (json = false): Promise<HeadersInit> => {
    const { data: { session: liveSession } } = await supabase.auth.getSession()
    const token = liveSession?.access_token
    const headers: Record<string, string> = {}
    if (json) headers['Content-Type'] = 'application/json'
    if (token) headers.Authorization = `Bearer ${token}`
    return headers
  }, [])

  const loadProfile = useCallback(async (userId: string) => {
    const reqId = ++profileReqRef.current
    setProfileLoading(true)
    setProfileError(false)
    const delays = [0, 2500, 5000, 8000, 12000]
    let refreshedOnce = false

    for (let attempt = 0; attempt < delays.length; attempt++) {
      if (delays[attempt] > 0) {
        await new Promise((resolve) => setTimeout(resolve, delays[attempt]))
      }
      if (profileReqRef.current !== reqId) return
      try {
        const headers = await getAuthHeaders()
        const res = await fetch(`${API_URL}/api/users/${userId}/profile`, { headers })
        if (profileReqRef.current !== reqId) return
        if (res.ok) {
          const data = await res.json()
          if (profileReqRef.current !== reqId) return
          setProfile(data)
          setProfileError(false)
          setProfileLoading(false)
          return
        }
        if (res.status === 401 && !refreshedOnce) {
          refreshedOnce = true
          await supabase.auth.refreshSession().catch(() => {})
          continue
        }
        if (res.status >= 400 && res.status < 500) {
          break
        }
      } catch {
        // Reintenta en errores de red o mientras Render despierta
      }
    }

    if (profileReqRef.current === reqId) {
      setProfileError(true)
      setProfileLoading(false)
    }
  }, [getAuthHeaders])

  const loadJobs = useCallback(async (userId: string) => {
    try {
      const headers = await getAuthHeaders()
      const res = await fetch(`${API_URL}/api/audio/users/${userId}/jobs`, { headers })
      if (res.ok) {
        const data: AudioJob[] = await res.json()
        setJobs(data)
      }
    } catch { /* silencioso */ }
  }, [getAuthHeaders])

  useEffect(() => {
    if (!session) return
    loadProfile(session.user.id)
    loadJobs(session.user.id)
  }, [session, loadProfile, loadJobs])

  const selectJob = async (jobOrId: AudioJob | string) => {
    const targetJob = typeof jobOrId === 'string' ? jobs.find((j) => j.id === jobOrId) : jobOrId
    const jobId = typeof jobOrId === 'string' ? jobOrId : jobOrId.id

    setActiveView('studio')
    if (targetJob) {
      setActiveJob(targetJob)
    }

    try {
      const headers = await getAuthHeaders()
      const res = await fetch(`${API_URL}/api/audio/jobs/${jobId}`, { headers })
      if (res.ok) {
        const fullJob: AudioJob = await res.json()
        setActiveJob(fullJob)
      }
    } catch (err) {
      console.error('Error cargando proyecto:', err)
    }
  }

  const deleteJob = async (jobId: string) => {
    if (!confirm('¿Eliminar este proyecto y sus archivos de audio?')) return
    const headers = await getAuthHeaders()
    const res = await fetch(`${API_URL}/api/audio/jobs/${jobId}`, { method: 'DELETE', headers })
    if (res.ok) {
      void deleteJobStemsFromCache(jobId)
      setJobs((prev) => prev.filter((j) => j.id !== jobId))
      if (activeJob?.id === jobId) setActiveJob(null)
    }
  }


  const releaseOriginal = async (jobId: string) => {
    if (!confirm('¿Liberar el audio original en la nube? Tus stems procesados se conservarán.')) return
    setReleasingJobId(jobId)
    try {
      const headers = await getAuthHeaders()
      const res = await fetch(`${API_URL}/api/audio/jobs/${jobId}/release-original`, {
        method: 'POST',
        headers,
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(data.detail || 'No se pudo liberar el audio original.')
      }
      const applyRelease = (j: AudioJob): AudioJob =>
        j.id === jobId
          ? {
              ...j,
              original_path: 'cleaned',
              parameters: {
                ...(j.parameters || {}),
                original_released: true,
              },
            }
          : j
      setJobs((prev) => prev.map(applyRelease))
      setActiveJob((curr) => (curr ? applyRelease(curr) : curr))
    } catch (err: any) {
      alert(err.message || 'Error liberando el audio original.')
    } finally {
      setReleasingJobId(null)
    }
  }

  const pendingIdsKey = Array.from(
    new Set([
      ...jobs
        .filter((j) => j.status === 'queued' || j.status === 'processing')
        .map((j) => j.id),
      ...(activeJob && (activeJob.status === 'queued' || activeJob.status === 'processing')
        ? [activeJob.id]
        : []),
    ])
  )
    .sort()
    .join(',')

  useEffect(() => {
    if (!session || !pendingIdsKey) return
    const ids = pendingIdsKey.split(',').filter(Boolean)
    let cancelled = false
    let inFlight = false

    const tick = async () => {
      if (inFlight || cancelled) return
      inFlight = true
      try {
        const headers = await getAuthHeaders()
        let anySettled = false
        const results = await Promise.all(
          ids.map(async (id) => {
            try {
              const res = await fetch(`${API_URL}/api/audio/jobs/${id}`, { headers })
              return res.ok ? ((await res.json()) as AudioJob) : null
            } catch {
              return null
            }
          })
        )
        if (cancelled) return
        const updates = new Map<string, AudioJob>()
        for (const updated of results) {
          if (!updated) continue
          updates.set(updated.id, updated)
          if (updated.status === 'completed' || updated.status === 'failed') {
            anySettled = true
          }
        }
        if (updates.size > 0) {
          setJobs((prev) => prev.map((j) => updates.get(j.id) ?? j))
          setActiveJob((curr) => (curr && updates.has(curr.id) ? updates.get(curr.id)! : curr))
        }
        if (anySettled) {
          loadProfile(session.user.id)
        }
      } finally {
        inFlight = false
      }
    }

    const interval = setInterval(tick, 4000)
    return () => {
      cancelled = true
      clearInterval(interval)
    }
  }, [pendingIdsKey, session, getAuthHeaders, loadProfile])

  if (!session) return <Auth />

  const currentRole = profile?.role || 'free'
  const isAdmin = Boolean(profile?.is_admin) || currentRole.toLowerCase() === 'founder'
  const creditsSongs = profile?.credits_songs ?? 0

  const uploadToStorage = async (userId: string, file: File) => {
    const cleanName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_')
    const storagePath = `${userId}/${Date.now()}_${Math.random().toString(36).slice(2, 6)}_${cleanName}`
    const { error } = await supabase.storage.from('audio-files').upload(storagePath, file)
    if (error) throw error
    return storagePath
  }

  const handleProcess = async (
    file: File,
    module: AudioModule,
    parameters: Record<string, any>,
    referenceFile?: File | null,
    extraFiles?: File[]
  ) => {
    if (!profile) {
      if (profileLoading) {
        alert('Aún estamos verificando tu plan y créditos. Intenta de nuevo en unos segundos.')
      } else {
        void loadProfile(session.user.id)
        alert('No pudimos verificar tu perfil aún (el servidor puede estar despertando). Reintenta en unos segundos.')
      }
      return
    }
    if (!isAdmin && creditsSongs <= 0) {
      setPricingOpen(true)
      return
    }

    setUploading(true)
    try {
      const userId = session.user.id
      const storagePath = await uploadToStorage(userId, file)
      const finalParams = { ...parameters }

      if (referenceFile) {
        finalParams.reference_path = await uploadToStorage(userId, referenceFile)
      }
      if (extraFiles && extraFiles.length > 0) {
        const paths: string[] = []
        for (const f of extraFiles) {
          paths.push(await uploadToStorage(userId, f))
        }
        finalParams.extra_paths = paths
      }

      const headers = await getAuthHeaders(true)
      const res = await fetch(`${API_URL}/api/audio/jobs`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          user_id: userId,
          title: file.name,
          original_path: storagePath,
          module,
          parameters: finalParams,
        }),
      })

      if (res.status === 402) {
        setPricingOpen(true)
        throw new Error('No te quedan créditos disponibles. Recarga un pack para continuar.')
      }
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}))
        throw new Error(errData.detail || 'Error al crear el trabajo en el backend')
      }

      const data = await res.json()
      if (typeof data.balance === 'number') {
        setProfile((prev) => (prev ? { ...prev, credits_songs: data.balance } : prev))
      }
      const newJob: AudioJob = {
        id: data.job_id,
        user_id: userId,
        title: file.name,
        module,
        parameters: finalParams,
        status: 'queued',
      }
      setActiveJob(newJob)
      setJobs((prev) => [newJob, ...prev])
      setActiveView('studio')
    } catch (err: any) {
      alert(err.message || 'Error subiendo archivo')
    } finally {
      setUploading(false)
    }
  }

  return (
    <div className="relative min-h-screen bg-[#09090B] text-zinc-100 overflow-x-hidden">
      {/* Luces ambientales Aurora (Obsidian Glass) */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden z-0">
        <div className="absolute -top-44 left-1/2 -translate-x-1/2 w-[920px] h-[380px] rounded-full bg-violet-600/20 blur-[140px]" />
        <div className="absolute top-12 left-1/4 w-[380px] h-[220px] rounded-full bg-indigo-500/10 blur-[110px]" />
        <div className="absolute bottom-[-180px] right-[-100px] w-[520px] h-[420px] rounded-full bg-fuchsia-700/10 blur-[140px]" />
      </div>

      <div className="relative z-10 max-w-[1440px] mx-auto px-4 sm:px-6 py-4 space-y-5">
        {/* Barra Superior Compacta */}
        <header className="glass-panel rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-4">
          <AuralisLogo size="md" />

          {/* Selector de Secciones en el Encabezado */}
          <nav className="flex items-center gap-1 p-1 rounded-xl bg-black/45 border border-white/[0.07] overflow-x-auto max-w-full">
            {TOP_MODULES.map((m) => {
              const Icon = m.icon
              const isActive = activeView === 'studio' && activeModule === m.id
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => {
                    setActiveView('studio')
                    setActiveModule(m.id)
                  }}
                  className={`relative px-3.5 py-2 rounded-lg text-xs font-medium flex items-center gap-2 transition whitespace-nowrap cursor-pointer ${
                    isActive
                      ? 'bg-violet-500/20 text-white border border-violet-400/50 shadow-[0_0_20px_-6px_rgba(139,92,246,0.75)]'
                      : 'text-zinc-400 hover:text-zinc-100 border border-transparent hover:bg-white/[0.04]'
                  }`}
                >
                  <Icon className={`w-3.5 h-3.5 ${isActive ? 'text-violet-300' : 'text-zinc-500'}`} />
                  <span>{m.label}</span>
                  {isActive && (
                    <span className="absolute bottom-0 left-3 right-3 h-[2px] rounded-full bg-gradient-to-r from-violet-400 via-fuchsia-300 to-indigo-400" />
                  )}
                </button>
              )
            })}

            <button
              type="button"
              onClick={() => setActiveView('gym')}
              className={`relative px-3.5 py-2 rounded-lg text-xs font-medium flex items-center gap-2 transition whitespace-nowrap cursor-pointer ${
                activeView === 'gym'
                  ? 'bg-violet-500/20 text-white border border-violet-400/50 shadow-[0_0_20px_-6px_rgba(139,92,246,0.75)]'
                  : 'text-zinc-400 hover:text-zinc-100 border border-transparent hover:bg-white/[0.04]'
              }`}
            >
              <Dumbbell className={`w-3.5 h-3.5 ${activeView === 'gym' ? 'text-violet-300' : 'text-zinc-500'}`} />
              <span>Vocal Gym</span>
              {activeView === 'gym' && (
                <span className="absolute bottom-0 left-3 right-3 h-[2px] rounded-full bg-gradient-to-r from-violet-400 via-fuchsia-300 to-indigo-400" />
              )}
            </button>
          </nav>

          {/* Admin, Créditos y Sesión */}
          <div className="flex items-center gap-2">
            {isAdmin && (
              <button
                type="button"
                onClick={() => setActiveView((v) => (v === 'admin' ? 'studio' : 'admin'))}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-medium transition cursor-pointer ${
                  activeView === 'admin'
                    ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200'
                    : 'bg-black/45 border-white/[0.08] text-zinc-300 hover:text-white hover:bg-white/[0.06]'
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                <span>Admin</span>
              </button>
            )}

            {!profile && profileLoading ? (
              <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-white/[0.08] bg-black/45 text-xs text-zinc-400">
                <RefreshCw className="w-3 h-3 animate-spin text-violet-300" />
                <span>Verificando plan...</span>
              </div>
            ) : !profile && profileError ? (
              <button
                type="button"
                onClick={() => void loadProfile(session.user.id)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-amber-400/45 bg-amber-500/15 hover:bg-amber-500/25 text-xs font-medium text-amber-200 transition cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Reintentar perfil</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setPricingOpen(true)}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-medium transition cursor-pointer ${
                  isAdmin
                    ? 'bg-black/45 border-white/[0.08] text-zinc-200 hover:bg-white/[0.06]'
                    : creditsSongs > 0
                      ? 'bg-violet-500/15 hover:bg-violet-500/25 border-violet-400/35 text-violet-100'
                      : 'bg-amber-500/15 hover:bg-amber-500/25 border-amber-400/45 text-amber-200'
                }`}
              >
                {isAdmin ? (
                  <>
                    <Crown className="w-3.5 h-3.5 text-amber-400" />
                    <span className="uppercase">Founder</span>
                    <span className="text-emerald-400">• ∞</span>
                  </>
                ) : (
                  <>
                    <Coins className={`w-3.5 h-3.5 ${creditsSongs > 0 ? 'text-violet-300' : 'text-amber-300'}`} />
                    <span className="font-mono font-semibold">{creditsSongs}</span>
                    <span>{creditsSongs === 1 ? 'crédito' : 'créditos'}</span>
                    <span className="text-zinc-400 hidden sm:inline">• Recargar</span>
                  </>
                )}
              </button>
            )}

            <button
              onClick={() => supabase.auth.signOut()}
              title={session.user.email || 'Cerrar sesión'}
              className="flex items-center gap-1.5 text-xs text-zinc-400 hover:text-white px-3 py-1.5 rounded-xl bg-black/30 hover:bg-white/[0.06] border border-white/[0.08] transition cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Salir</span>
            </button>
          </div>
        </header>

        {activeView === 'gym' ? (
          <Suspense
            fallback={
              <div className="glass-panel rounded-2xl p-10 text-center text-xs text-zinc-400">
                Cargando Gimnasio Vocal...
              </div>
            }
          >
            <VocalGym />
          </Suspense>
        ) : activeView === 'admin' && isAdmin ? (
          <Suspense
            fallback={
              <div className="glass-panel rounded-2xl p-10 text-center text-xs text-zinc-400">
                Cargando panel de administración...
              </div>
            }
          >
            <AdminPanel onBalanceChanged={() => loadProfile(session.user.id)} />
          </Suspense>
        ) : (
          <main className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
            {/* Panel Izquierdo: Entrada de Audio + Controles + Proyectos */}
            <aside className="xl:col-span-4 space-y-5">
              <UploadPanel
                module={activeModule}
                onModuleChange={setActiveModule}
                onProcess={handleProcess}
                onUrlJobCreated={() => loadJobs(session.user.id)}
                uploading={uploading}
                userEmail={session.user.email}
              />
              <JobHistory
                jobs={jobs}
                selectedJobId={activeJob?.id || null}
                onSelect={selectJob}
                onDelete={deleteJob}
                onReleaseOriginal={releaseOriginal}
                releasingJobId={releasingJobId}
              />
            </aside>

            {/* Panel Derecho: Consola Multipista Amplia */}
            <section className="xl:col-span-8 space-y-5">
              {activeJob ? (
                <>
                  <Mixer job={activeJob} />
                  <NotesPanel
                    jobId={activeJob.id}
                    initialNotes={activeJob.parameters?.notes || ''}
                  />
                </>
              ) : (
                <div className="glass-panel rounded-2xl p-10 sm:p-14 min-h-[540px] flex flex-col items-center justify-center text-center relative overflow-hidden">
                  <div className="pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[360px] h-[360px] rounded-full bg-violet-600/15 blur-[100px]" />
                  <div className="relative space-y-4 max-w-md">
                    <div className="flex justify-center">
                      <AuralisLogo size="lg" />
                    </div>
                    <h2 className="text-lg font-medium text-white">
                      Tu consola multipista está lista
                    </h2>
                    <p className="text-xs sm:text-sm text-zinc-400 leading-relaxed">
                      Sube una canción en el panel izquierdo o selecciona uno de tus proyectos anteriores para abrir los stems, ajustar volúmenes, EQ y descargar pistas individuales o en ZIP.
                    </p>
                    <div className="flex flex-wrap items-center justify-center gap-2 pt-2 text-[11px] text-violet-300/90">
                      <span className="px-2.5 py-1 rounded-full bg-violet-500/10 border border-violet-400/25">6 Stems BS-Roformer SW</span>
                      <span className="px-2.5 py-1 rounded-full bg-violet-500/10 border border-violet-400/25">DrumSep 6 piezas</span>
                      <span className="px-2.5 py-1 rounded-full bg-violet-500/10 border border-violet-400/25">MP3 · WAV · FLAC</span>
                    </div>
                  </div>
                </div>
              )}
            </section>
          </main>
        )}
      </div>

      {pricingOpen && (
        <Suspense fallback={null}>
          <PricingModal
            open={pricingOpen}
            currentRole={currentRole}
            creditsSongs={creditsSongs}
            userEmail={session.user.email}
            onClose={() => setPricingOpen(false)}
          />
        </Suspense>
      )}
    </div>
  )
}