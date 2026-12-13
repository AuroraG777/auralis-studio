import { useEffect, useState } from 'react'
import { FileText, Check, Loader2 } from 'lucide-react'
import { supabase } from '../lib/supabase'

interface NotesPanelProps {
  jobId: string
  initialNotes: string
}

export function NotesPanel({ jobId, initialNotes }: NotesPanelProps) {
  const [notes, setNotes] = useState(initialNotes)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    setNotes(initialNotes)
    setSaved(false)
  }, [jobId, initialNotes])

  const handleSave = async () => {
    setSaving(true)
    setSaved(false)
    try {
      const { data } = await supabase
        .from('audio_jobs')
        .select('parameters')
        .eq('id', jobId)
        .single()

      const currentParams = (data?.parameters as Record<string, any>) || {}
      await supabase
        .from('audio_jobs')
        .update({ parameters: { ...currentParams, notes } })
        .eq('id', jobId)

      setSaved(true)
      setTimeout(() => setSaved(false), 2500)
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5 space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-sm font-medium text-white">
          <FileText className="w-4 h-4 text-violet-400" />
          <span>Notas de Sesión / Letra / Arreglos</span>
        </div>
        <button
          type="button"
          onClick={handleSave}
          disabled={saving}
          className="px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 rounded-lg text-xs text-zinc-200 flex items-center gap-1.5 cursor-pointer"
        >
          {saving ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : saved ? (
            <Check className="w-3.5 h-3.5 text-emerald-400" />
          ) : null}
          {saved ? 'Guardado' : 'Guardar notas'}
        </button>
      </div>

      <textarea
        rows={3}
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
        placeholder="Anota aquí estructura del tema, entradas de coros, tono cómodo o ajustes para el show..."
        className="w-full bg-zinc-950 border border-zinc-800 focus:border-violet-500 rounded-xl p-3 text-xs text-zinc-200 placeholder-zinc-600 outline-none resize-y"
      />
    </section>
  )
}