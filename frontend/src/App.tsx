import { useEffect, useState } from 'react'
import { supabase } from './lib/supabase'
import { Auth } from './components/Auth'
import { UploadPanel } from './components/UploadPanel'
import { Mixer } from './components/Mixer'
import { JobHistory } from './components/JobHistory'
import { PricingModal } from './components/PricingModal'
import { NotesPanel } from './components/NotesPanel'
import { LogOut, Crown, Music2, Sparkles } from 'lucide-react'
import type { Session } from '@supabase/supabase-js'
import type { AudioJob, AudioModule, UserProfile } from './types/audio'

const API_URL = import.meta.env.VITE_API_URL

export default function App() {
  const [session, setSession] = useState<Session | null>(null)
  const [profile, setProfile] = useState<UserProfile | null>(null)
  const [jobs, setJobs] = useState<AudioJob[]>([])
  const [activeJob, setActiveJob] = useState<AudioJob | null>(null)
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
        // Reintenta silenciosamente en el siguiente ciclo si el backend parpadea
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
    <div className="min-h-screen bg-zinc-950 text-zinc-100 p-4 sm:p-6">
      <div className="max-w-6xl mx-auto space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-800 pb-4">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-violet-600/20 text-violet-400 rounded-xl">
              <Music2 className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-xl font-bold tracking-tight text-white">Auralis Studio</h1>
              <p className="text-xs text-zinc-400">{session.user.email}</p>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              onClick={() => setPricingOpen(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-violet-600/15 hover:bg-violet-600/25 border border-violet-500/40 text-xs font-medium text-violet-300 cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" /> Planes Pro
            </button>

            <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-zinc-900 border border-zinc-800 text-xs">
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
              className="flex items-center gap-1.5 text-xs text-zinc-400 hover:text-white px-3 py-1.5 rounded-xl border border-zinc-800 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" /> Salir
            </button>
          </div>
        </header>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 space-y-6">
            <UploadPanel onProcess={handleProcess} uploading={uploading} />
            {activeJob && (
              <>
                <Mixer job={activeJob} />
                <NotesPanel
                  jobId={activeJob.id}
                  initialNotes={activeJob.parameters?.notes || ''}
                />
              </>
            )}
          </div>

          <div className="lg:col-span-1">
            <JobHistory
              jobs={jobs}
              selectedJobId={activeJob?.id || null}
              onSelect={selectJob}
              onDelete={deleteJob}
            />
          </div>
        </div>
      </div>

      <PricingModal
        open={pricingOpen}
        currentRole={currentRole}
        onClose={() => setPricingOpen(false)}
      />
    </div>
  )
}