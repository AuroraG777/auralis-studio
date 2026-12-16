import { useEffect, useState } from 'react'
import { supabase } from './lib/supabase'
import { Auth } from './components/Auth'
import { AuralisLogo } from './components/AuralisLogo'
import { UploadPanel } from './components/UploadPanel'
import { Mixer } from './components/Mixer'
import { JobHistory } from './components/JobHistory'
import { PricingModal } from './components/PricingModal'
import { NotesPanel } from './components/NotesPanel'
import { LogOut, Crown, Sparkles, Mic2, Layers, Video, Radio } from 'lucide-react'
import type { Session } from '@supabase/supabase-js'
import type { AudioJob, AudioModule, UserProfile } from './types/audio'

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
  const [jobs, setJobs] = useState<AudioJob[]>([])
  const [activeJob, setActiveJob] = useState<AudioJob | null>(null)
  const [activeModule, setActiveModule] = useState<AudioModule>('studio_stems')
  const [uploading, setUploading] = useState(false)
  const [pricingOpen, setPricingOpen] = useState(false)

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session))
    const { data: listener } = supabase.auth.onAuthStateChange((_e, s) => setSession(s))
    return () => listener.subscription.unsubscribe()
  }, [])

  useEffect(() => {
    if (!session) return
    const userId = session.user.id

    fetch(`${API_URL}/api/users/${userId}/profile`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => { if (data) setProfile(data) })
      .catch(() => {})

    loadJobs(userId)
  }, [session])

  const loadJobs = async (userId: string) => {
    try {
      const res = await fetch(`${API_URL}/api/audio/users/${userId}/jobs`)
      if (res.ok) {
        const data: AudioJob[] = await res.json()
        setJobs(data)
      }
    } catch { /* silencioso */ }
  }

  const selectJob = async (jobOrId: AudioJob | string) => {
    const targetJob = typeof jobOrId === 'string' ? jobs.find((j) => j.id === jobOrId) : jobOrId
    const jobId = typeof jobOrId === 'string' ? jobOrId : jobOrId.id

    if (targetJob) {
      setActiveJob(targetJob)
    }

    try {
      const res = await fetch(`${API_URL}/api/audio/jobs/${jobId}`)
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
    const res = await fetch(`${API_URL}/api/audio/jobs/${jobId}`, { method: 'DELETE' })
    if (res.ok) {
      setJobs((prev) => prev.filter((j) => j.id !== jobId))
      if (activeJob?.id === jobId) setActiveJob(null)
    }
  }

  useEffect(() => {
    if (!activeJob || activeJob.status === 'completed' || activeJob.status === 'failed') return

    const interval = setInterval(async () => {
      try {
        const res = await fetch(`${API_URL}/api/audio/jobs/${activeJob.id}`)
        if (res.ok) {
          const updated: AudioJob = await res.json()
          setActiveJob(updated)
          setJobs((prev) => prev.map((j) => (j.id === updated.id ? updated : j)))
        }
      } catch {
        // Reintenta silenciosamente
      }
    }, 4000)

    return () => clearInterval(interval)
  }, [activeJob])

  if (!session) return <Auth />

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

      const res = await fetch(`${API_URL}/api/audio/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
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
        throw new Error('Te quedaste sin minutos disponibles. Revisa los planes Pro.')
      }
      if (!res.ok) throw new Error('Error al crear el trabajo en el backend')

      const data = await res.json()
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
    } catch (err: any) {
      alert(err.message || 'Error subiendo archivo')
    } finally {
      setUploading(false)
    }
  }

  const currentRole = profile?.role || 'Free'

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

          {/* Selector de 4 Módulos en el Encabezado */}
          <nav className="flex items-center gap-1 p-1 rounded-xl bg-black/45 border border-white/[0.07] overflow-x-auto max-w-full">
            {TOP_MODULES.map((m) => {
              const Icon = m.icon
              const isActive = activeModule === m.id
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setActiveModule(m.id)}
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
          </nav>

          {/* Estado, Plan y Sesión */}
          <div className="flex items-center gap-2">
            <button
              onClick={() => setPricingOpen(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-violet-500/15 hover:bg-violet-500/25 border border-violet-400/35 text-xs font-medium text-violet-200 transition cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5 text-violet-300" /> Planes Pro
            </button>

            <div className="hidden sm:flex items-center gap-2 px-3 py-1.5 rounded-xl bg-black/45 border border-white/[0.08] text-xs">
              <Crown className="w-3.5 h-3.5 text-amber-400" />
              <span className="uppercase font-medium text-zinc-200">{currentRole}</span>
              {currentRole.toLowerCase() === 'founder' ? (
                <span className="text-emerald-400">• Ilimitado</span>
              ) : (
                profile?.credits_minutes !== undefined && (
                  <span className="text-zinc-400">• {profile.credits_minutes} min</span>
                )
              )}
            </div>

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

        {/* Espacio de Trabajo Dividido (Estructura Fusión B + Estética Fusión A) */}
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
                    Sube una canción o pega un enlace de YouTube en el panel izquierdo, o selecciona uno de tus proyectos anteriores para abrir los stems, ajustar volúmenes y descargar pistas individuales o en ZIP.
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2 pt-2 text-[11px] text-violet-300/90">
                    <span className="px-2.5 py-1 rounded-full bg-violet-500/10 border border-violet-400/25">6 Stems BS-Roformer</span>
                    <span className="px-2.5 py-1 rounded-full bg-violet-500/10 border border-violet-400/25">DrumSep por piezas</span>
                    <span className="px-2.5 py-1 rounded-full bg-violet-500/10 border border-violet-400/25">FLAC 24-bit · GPU T4</span>
                  </div>
                </div>
              </div>
            )}
          </section>
        </main>
      </div>

      <PricingModal
        open={pricingOpen}
        currentRole={currentRole}
        onClose={() => setPricingOpen(false)}
      />
    </div>
  )
}
