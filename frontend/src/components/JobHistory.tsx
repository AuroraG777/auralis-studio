import { Clock, CheckCircle2, AlertCircle, Loader2, Trash2 } from 'lucide-react'
import type { AudioJob } from '../types/audio'

interface JobHistoryProps {
  jobs: AudioJob[]
  selectedJobId: string | null
  onSelect: (job: AudioJob) => void
  onDelete: (jobId: string) => void
}

const MODULE_LABELS: Record<string, string> = {
  vocal_lab: 'Vocal Lab',
  studio_stems: 'Estudio & Prod',
  post_prod: 'Postprod & Video',
  master_broadcast: 'Master & Broadcast',
  youtube_download: 'YouTube Audio',
}

export function JobHistory({ jobs, selectedJobId, onSelect, onDelete }: JobHistoryProps) {
  if (jobs.length === 0) return null

  return (
    <section className="space-y-3">
      <h2 className="text-sm font-medium text-zinc-400 uppercase tracking-wider">Mis Proyectos</h2>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {jobs.map((job) => {
          const isSelected = job.id === selectedJobId
          const isWorking = job.status === 'processing' || job.status === 'queued'
          const progress = typeof job.parameters?.progress === 'number' ? job.parameters.progress : job.status === 'queued' ? 5 : 15
          const progressMsg = job.parameters?.progress_msg || (job.status === 'queued' ? 'En cola...' : 'Procesando audio...')
          const eta = typeof job.parameters?.eta_seconds === 'number' ? job.parameters.eta_seconds : null

          return (
            <div
              key={job.id}
              onClick={() => onSelect(job)}
              className={`p-4 rounded-xl border transition cursor-pointer flex flex-col justify-between gap-3 ${
                isSelected
                  ? 'bg-zinc-900 border-violet-500'
                  : 'bg-zinc-900/60 border-zinc-800 hover:border-zinc-700'
              }`}
            >
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-white truncate">{job.original_filename}</div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-400 mt-1">
                    <span className="px-2 py-0.5 rounded bg-zinc-800 text-zinc-300">
                      {MODULE_LABELS[job.module] || job.module}
                    </span>
                    {job.detected_bpm && <span>{job.detected_bpm} BPM</span>}
                    {job.detected_key && <span>{job.detected_key}</span>}
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {job.status === 'completed' && <CheckCircle2 className="w-5 h-5 text-emerald-400" />}
                  {job.status === 'failed' && <AlertCircle className="w-5 h-5 text-red-400" />}
                  {isWorking && (
                    <span className="flex items-center gap-1.5 text-xs text-violet-400 font-mono">
                      <Loader2 className="w-4 h-4 animate-spin" />
                      {progress}%
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      onDelete(job.id)
                    }}
                    className="p-1.5 text-zinc-500 hover:text-red-400 rounded-lg hover:bg-zinc-800 cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Barra de carga en tiempo real */}
              {isWorking && (
                <div className="space-y-1.5 pt-1">
                  <div className="w-full h-2 bg-zinc-800 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-violet-600 to-fuchsia-500 transition-all duration-500 rounded-full"
                      style={{ width: `${Math.min(100, Math.max(5, progress))}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-zinc-400">
                    <span className="truncate text-violet-300">{progressMsg}</span>
                    {eta !== null && eta > 0 && (
                      <span className="shrink-0 font-mono text-zinc-400 flex items-center gap-1">
                        <Clock className="w-3 h-3" /> ~{eta}s
                      </span>
                    )}
                  </div>
                </div>
              )}

              {job.status === 'failed' && job.error_message && (
                <div className="text-[11px] text-red-400 truncate">{job.error_message}</div>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}