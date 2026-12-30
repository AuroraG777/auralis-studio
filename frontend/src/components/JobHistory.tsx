import { Clock, CheckCircle2, AlertCircle, Loader2, Trash2, Music, HardDrive } from 'lucide-react'
import type { AudioJob } from '../types/audio'

interface JobHistoryProps {
  jobs: AudioJob[]
  selectedJobId: string | null
  onSelect: (job: AudioJob) => void
  onDelete: (jobId: string) => void
  onReleaseOriginal?: (jobId: string) => void
  releasingJobId?: string | null
}

const MODULE_LABELS: Record<string, string> = {
  vocal_lab: 'Vocal Lab',
  studio_stems: 'Estudio & Prod',
  post_prod: 'Postprod & Video',
  master_broadcast: 'Master & Broadcast',
  youtube_download: 'YouTube Audio',
}

function canReleaseOriginal(job: AudioJob): boolean {
  if (job.status !== 'completed') return false
  if (job.parameters?.original_released || job.parameters?.storage_cleaned) return false
  const orig = (job.original_path || '').trim()
  return Boolean(orig) && !['cleaned', 'released', 'youtube_pending'].includes(orig)
}

export function JobHistory({
  jobs,
  selectedJobId,
  onSelect,
  onDelete,
  onReleaseOriginal,
  releasingJobId,
}: JobHistoryProps) {
  if (jobs.length === 0) return null

  return (
    <section className="glass-panel rounded-2xl p-4 space-y-3">
      <div className="flex items-center justify-between px-1">
        <h2 className="text-xs font-semibold text-zinc-300 uppercase tracking-wider flex items-center gap-1.5">
          <Music className="w-3.5 h-3.5 text-violet-400" /> Mis Proyectos
        </h2>
        <span className="text-[11px] font-mono text-zinc-500">{jobs.length}</span>
      </div>

      <div className="rounded-lg bg-black/30 border border-white/[0.06] px-2.5 py-2 text-[10px] text-zinc-400 leading-relaxed">
        Descarga tus stems cuando termines y usa <span className="text-zinc-200 font-medium">Liberar original</span> para borrar solo el audio fuente y ahorrar espacio en la nube.
      </div>

      <div className="space-y-2 max-h-[380px] overflow-y-auto pr-1">
        {jobs.map((job) => {
          const isSelected = job.id === selectedJobId
          const isWorking = job.status === 'processing' || job.status === 'queued'
          const progress = typeof job.parameters?.progress === 'number' ? job.parameters.progress : job.status === 'queued' ? 5 : 15
          const progressMsg = job.parameters?.progress_msg || (job.status === 'queued' ? 'En cola...' : 'Procesando audio...')
          const eta = typeof job.parameters?.eta_seconds === 'number' ? job.parameters.eta_seconds : null
          const showReleaseBtn = Boolean(onReleaseOriginal) && canReleaseOriginal(job)
          const isReleasing = releasingJobId === job.id

          return (
            <div
              key={job.id}
              onClick={() => onSelect(job)}
              className={`p-3 rounded-xl border transition cursor-pointer space-y-2 ${
                isSelected
                  ? 'bg-violet-500/15 glow-border-active'
                  : 'bg-black/35 border-white/[0.07] hover:border-white/15 hover:bg-white/[0.04]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-medium text-white truncate">{job.title}</div>
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-zinc-400 mt-1">
                    <span className="px-1.5 py-0.5 rounded bg-white/[0.07] text-zinc-300">
                      {MODULE_LABELS[job.module] || job.module}
                    </span>
                    {Number(job.parameters?.semitones || 0) !== 0 && (
                      <span className="px-1.5 py-0.5 rounded bg-violet-500/20 text-violet-200 border border-violet-400/30 font-mono font-semibold">
                        {Number(job.parameters?.semitones) > 0 ? `+${job.parameters?.semitones}` : job.parameters?.semitones} st
                      </span>
                    )}
                    {job.parameters?.storage_cleaned ? (
                      <span className="px-1.5 py-0.5 rounded bg-zinc-500/20 text-zinc-300 border border-white/10">
                        Audio limpiado
                      </span>
                    ) : job.parameters?.original_released ? (
                      <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-400/25">
                        Original liberado
                      </span>
                    ) : null}
                    {job.created_at && (
                      <span className="text-zinc-500 font-mono">
                        {new Date(job.created_at).toLocaleString("es-CL", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}
                      </span>
                    )}
                    {job.detected_bpm && <span>{job.detected_bpm} BPM</span>}
                    {job.detected_key && <span>{job.detected_key}</span>}
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {job.status === 'completed' && <CheckCircle2 className="w-4 h-4 text-emerald-400" />}
                  {job.status === 'failed' && <AlertCircle className="w-4 h-4 text-red-400" />}
                  {isWorking && (
                    <span className="flex items-center gap-1 text-[11px] text-violet-300 font-mono">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      {progress}%
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      onDelete(job.id)
                    }}
                    title="Eliminar proyecto y sus archivos"
                    className="p-1 text-zinc-500 hover:text-red-400 rounded-md hover:bg-white/[0.06] cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {showReleaseBtn && (
                <div className="pt-0.5">
                  <button
                    type="button"
                    disabled={isReleasing}
                    onClick={(e) => {
                      e.stopPropagation()
                      onReleaseOriginal?.(job.id)
                    }}
                    className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md bg-black/40 hover:bg-amber-500/15 border border-white/[0.09] hover:border-amber-400/35 text-[10px] text-zinc-300 hover:text-amber-200 transition cursor-pointer disabled:opacity-50"
                  >
                    {isReleasing ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <HardDrive className="w-3 h-3 text-amber-300" />
                    )}
                    <span>{isReleasing ? 'Liberando...' : 'Liberar original'}</span>
                  </button>
                </div>
              )}

              {isWorking && (
                <div className="space-y-1">
                  <div className="w-full h-1.5 bg-black/50 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-violet-500 to-fuchsia-400 transition-all duration-500 rounded-full"
                      style={{ width: `${Math.min(100, Math.max(5, progress))}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[10px] text-zinc-400">
                    <span className="truncate text-violet-300">{progressMsg}</span>
                    {eta !== null && eta > 0 && (
                      <span className="shrink-0 font-mono flex items-center gap-1">
                        <Clock className="w-2.5 h-2.5" /> ~{eta}s
                      </span>
                    )}
                  </div>
                </div>
              )}

              {job.status === 'failed' && job.error_message && (
                <div className="text-[10px] text-red-400 truncate">{job.error_message}</div>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}
