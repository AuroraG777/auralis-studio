import { useEffect, useState } from 'react'
import {
  Upload, Loader2, Sliders, Sparkles, Users,
  BookmarkPlus, Trash2, GitMerge, ListMusic, Link2, Download,
} from 'lucide-react'
import { supabase } from '../lib/supabase'
import type { AudioModule } from '../types/audio'

interface UploadPanelProps {
  module: AudioModule
  onModuleChange: (m: AudioModule) => void
  onProcess: (
    file: File,
    module: AudioModule,
    parameters: Record<string, any>,
    referenceFile?: File | null,
    extraFiles?: File[]
  ) => Promise<void>
  onUrlJobCreated?: () => void
  uploading: boolean
  userEmail?: string | null
}

interface CustomPreset {
  id: string
  name: string
  module: AudioModule
  config: Record<string, any>
}

const MODULE_LABELS: Record<AudioModule, string> = {
  vocal_lab: 'Vocal Lab',
  studio_stems: 'Estudio & Prod',
  post_prod: 'Postprod & Video',
  master_broadcast: 'Master & Broadcast',
}

const YT_QUALITIES = [
  { id: 'wav', label: 'WAV 24-bit', desc: 'Máxima calidad para stems' },
  { id: 'm4a', label: 'M4A 256k', desc: 'Liviano y limpio' },
  { id: 'mp3_320', label: 'MP3 320k', desc: 'Alta calidad universal' },
  { id: 'mp3_128', label: 'MP3 128k', desc: 'Rápido para ensayos' },
]

const HARMONY_OPTIONS = [
  { id: '2da_arriba', label: '2da arriba (+2 st)' },
  { id: '3ra_arriba', label: '3ra arriba (auto)' },
  { id: '3ra_abajo', label: '3ra abajo (auto)' },
  { id: '5ta_arriba', label: '5ta arriba (+7 st)' },
  { id: '5ta_abajo', label: '5ta abajo (-5 st)' },
  { id: 'octava_arriba', label: 'Octava arriba' },
  { id: 'octava_abajo', label: 'Octava abajo' },
]

const MASTER_PRESETS = [
  { label: 'Spotify / YT', lufs: -14, tp: -1.0 },
  { label: 'Podcasts', lufs: -16, tp: -1.0 },
  { label: 'TV / Cine', lufs: -23, tp: -2.0 },
  { label: 'Club / Loud', lufs: -9, tp: -1.0 },
]

const API_URL = import.meta.env.VITE_API_URL || 'http://127.0.0.1:8000'

function ToggleRow({
  label,
  sub,
  checked,
  onChange,
}: {
  label: string
  sub?: string
  checked: boolean
  onChange: (v: boolean) => void
}) {
  return (
    <label className="flex items-center justify-between gap-3 py-1 cursor-pointer group">
      <div className="min-w-0">
        <div className="text-xs text-zinc-200 group-hover:text-white transition leading-snug">{label}</div>
        {sub && <div className="text-[10px] text-zinc-500 leading-tight">{sub}</div>}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={`relative w-9 h-5 rounded-full transition-colors shrink-0 cursor-pointer ${
          checked ? 'bg-violet-600 shadow-[0_0_12px_rgba(139,92,246,0.7)]' : 'bg-zinc-800 border border-white/10'
        }`}
      >
        <span
          className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white transition-transform ${
            checked ? 'translate-x-4' : 'translate-x-0'
          }`}
        />
      </button>
    </label>
  )
}

const YOUTUBE_ALLOWED_EMAILS = ["auroragc21@gmail.com"]

export function UploadPanel({
  module, onModuleChange, onProcess, onUrlJobCreated, uploading, userEmail,
}: UploadPanelProps) {
  const canUseYoutube = YOUTUBE_ALLOWED_EMAILS.includes((userEmail || "").toLowerCase())
  const [sourceMode, setSourceMode] = useState<'file' | 'youtube'>('file')
  const [youtubeUrl, setYoutubeUrl] = useState('')
  const [ytQuality, setYtQuality] = useState('wav')
  const [submittingUrl, setSubmittingUrl] = useState(false)

  const [file, setFile] = useState<File | null>(null)
  const [referenceFile, setReferenceFile] = useState<File | null>(null)
  const [extraFiles, setExtraFiles] = useState<File[]>([])

  // Vocal Lab
  const [vocalMode, setVocalMode] = useState<'stems' | 'harmonies' | 'lead_backing' | 'demo_clean' | 'vocal_align'>('stems')
  const [harmonies, setHarmonies] = useState<string[]>(['3ra_arriba', '5ta_arriba'])
  const [semitones, setSemitones] = useState(0)
  const [tempoRate, setTempoRate] = useState(1.0)
  const [protectSubBass, setProtectSubBass] = useState(true)
  const [exportLrClick, setExportLrClick] = useState(false)
  const [countInClick, setCountInClick] = useState(false)
  const [transcribeLyrics, setTranscribeLyrics] = useState(false)
  const [detectVocalRange, setDetectVocalRange] = useState(false)
  const [useBsRoformer, setUseBsRoformer] = useState(false)

  // Estudio & Prod
  const [stemMode, setStemMode] = useState<'4_stems' | '6_stems'>('6_stems')
  const [splitDrums, setSplitDrums] = useState(false)
  const [splitBrass, setSplitBrass] = useState(false)
  const [splitStrings, setSplitStrings] = useState(false)
  const [exportMidi, setExportMidi] = useState(false)
  const [extendLoop, setExtendLoop] = useState(false)

  // Postprod
  const [denoiseLevel, setDenoiseLevel] = useState<'light' | 'medium' | 'strong'>('medium')
  const [windFilter, setWindFilter] = useState(true)
  const [dereverb, setDereverb] = useState(true)
  const [vocalPresence, setVocalPresence] = useState(true)
  const [compress, setCompress] = useState(true)
  const [autoCutSilence, setAutoCutSilence] = useState(false)

  // Master & Broadcast
  const [masterMode, setMasterMode] = useState<'lufs' | 'matchering' | 'setlist'>('lufs')
  const [targetLufs, setTargetLufs] = useState(-14)
  const [truePeak, setTruePeak] = useState(-1.0)

  const [presets, setPresets] = useState<CustomPreset[]>([])

  useEffect(() => {
    try {
      const saved = localStorage.getItem('auralis_custom_presets')
      if (saved) setPresets(JSON.parse(saved))
    } catch { /* ignore */ }
  }, [])

  const saveCurrentPreset = () => {
    const name = prompt('Nombre para este Preset:')
    if (!name?.trim()) return
    const newPreset: CustomPreset = {
      id: Date.now().toString(),
      name: name.trim(),
      module,
      config: {
        vocalMode, harmonies, semitones, tempoRate, protectSubBass, exportLrClick, countInClick,
        transcribeLyrics, detectVocalRange, useBsRoformer, stemMode, splitDrums, splitBrass, splitStrings,
        exportMidi, extendLoop, denoiseLevel, windFilter, dereverb, vocalPresence,
        compress, autoCutSilence, masterMode, targetLufs, truePeak,
      },
    }
    const updated = [newPreset, ...presets].slice(0, 8)
    setPresets(updated)
    localStorage.setItem('auralis_custom_presets', JSON.stringify(updated))
  }

  const applyPreset = (p: CustomPreset) => {
    onModuleChange(p.module)
    const c = p.config
    if (c.vocalMode) setVocalMode(c.vocalMode)
    if (c.harmonies) setHarmonies(c.harmonies)
    if (c.semitones !== undefined) setSemitones(c.semitones)
    if (c.tempoRate !== undefined) setTempoRate(c.tempoRate)
    if (c.protectSubBass !== undefined) setProtectSubBass(c.protectSubBass)
    if (c.exportLrClick !== undefined) setExportLrClick(c.exportLrClick)
    if (c.countInClick !== undefined) setCountInClick(c.countInClick)
    if (c.transcribeLyrics !== undefined) setTranscribeLyrics(c.transcribeLyrics)
    if (c.detectVocalRange !== undefined) setDetectVocalRange(c.detectVocalRange)
    if (c.useBsRoformer !== undefined) setUseBsRoformer(c.useBsRoformer)
    if (c.stemMode) setStemMode(c.stemMode)
    if (c.splitDrums !== undefined) setSplitDrums(c.splitDrums)
    if (c.splitBrass !== undefined) setSplitBrass(c.splitBrass)
    if (c.splitStrings !== undefined) setSplitStrings(c.splitStrings)
    if (c.exportMidi !== undefined) setExportMidi(c.exportMidi)
    if (c.extendLoop !== undefined) setExtendLoop(c.extendLoop)
    if (c.denoiseLevel) setDenoiseLevel(c.denoiseLevel)
    if (c.windFilter !== undefined) setWindFilter(c.windFilter)
    if (c.dereverb !== undefined) setDereverb(c.dereverb)
    if (c.vocalPresence !== undefined) setVocalPresence(c.vocalPresence)
    if (c.compress !== undefined) setCompress(c.compress)
    if (c.autoCutSilence !== undefined) setAutoCutSilence(c.autoCutSilence)
    if (c.masterMode) setMasterMode(c.masterMode)
    if (c.targetLufs !== undefined) setTargetLufs(c.targetLufs)
    if (c.truePeak !== undefined) setTruePeak(c.truePeak)
  }

  const deletePreset = (id: string) => {
    const updated = presets.filter((p) => p.id !== id)
    setPresets(updated)
    localStorage.setItem('auralis_custom_presets', JSON.stringify(updated))
  }

  const toggleHarmony = (id: string) => {
    setHarmonies((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]))
  }

  const buildParameters = () => {
    if (module === 'vocal_lab') {
      return {
        vocal_mode: vocalMode,
        harmonies: harmonies.length ? harmonies : ['3ra_arriba'],
        semitones,
        tempo_rate: tempoRate,
        protect_sub_bass: protectSubBass,
        export_lr_click: exportLrClick,
        count_in_click: countInClick,
        transcribe_lyrics: transcribeLyrics,
        detect_vocal_range: detectVocalRange,
        use_bs_roformer: useBsRoformer,
      }
    }
    if (module === 'studio_stems') {
      return {
        stem_mode: stemMode,
        split_drums: splitDrums,
        split_brass: splitBrass,
        split_strings: splitStrings,
        semitones,
        tempo_rate: tempoRate,
        export_lr_click: exportLrClick,
        count_in_click: countInClick,
        export_midi: exportMidi,
        extend_loop: extendLoop,
      }
    }
    if (module === 'post_prod') {
      return {
        denoise_level: denoiseLevel,
        wind_filter: windFilter,
        dereverb,
        vocal_presence: vocalPresence,
        compress,
        auto_cut_silence: autoCutSilence,
        transcribe_lyrics: transcribeLyrics,
      }
    }
    return { master_mode: masterMode, target_lufs: targetLufs, true_peak: truePeak }
  }

  const needsReference =
    sourceMode === 'file' &&
    ((module === 'vocal_lab' && vocalMode === 'vocal_align') ||
      (module === 'master_broadcast' && masterMode === 'matchering'))

  const isSetlist = sourceMode === 'file' && module === 'master_broadcast' && masterMode === 'setlist'

  const handleSubmit = async (downloadOnly = false) => {
    if (sourceMode === 'youtube') {
      if (!youtubeUrl.trim()) return
      setSubmittingUrl(true)
      try {
        const { data: { user } } = await supabase.auth.getUser()
        if (!user) throw new Error('Sesión no iniciada')
        const parameters = {
          ...(downloadOnly ? {} : buildParameters()),
          yt_quality: ytQuality,
        }
        const res = await fetch(`${API_URL}/api/jobs/from-url`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            user_id: user.id,
            url: youtubeUrl.trim(),
            module: downloadOnly ? 'youtube_download' : module,
            parameters,
          }),
        })
        if (!res.ok) throw new Error('Error al enviar link de YouTube')
        setYoutubeUrl('')
        onUrlJobCreated?.()
      } catch (err: any) {
        alert(err.message || 'No se pudo procesar el enlace')
      } finally {
        setSubmittingUrl(false)
      }
      return
    }

    if (!file) return
    if (needsReference && !referenceFile) {
      alert('Selecciona también el segundo archivo (Voz Guía o Canción de Referencia).')
      return
    }

    await onProcess(file, module, buildParameters(), needsReference ? referenceFile : null, isSetlist ? extraFiles : [])
    setFile(null)
    setReferenceFile(null)
    setExtraFiles([])
  }

  const isBusy = uploading || submittingUrl

  return (
    <section className="glass-panel rounded-2xl p-5 space-y-5">
      {/* Encabezado Entrada de Audio + Guardar Preset */}
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
          Entrada de Audio
        </h2>
        <button
          type="button"
          onClick={saveCurrentPreset}
          className="text-[11px] text-violet-300 hover:text-violet-200 flex items-center gap-1 cursor-pointer transition"
        >
          <BookmarkPlus className="w-3.5 h-3.5" /> Guardar Preset
        </button>
      </div>

      {presets.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {presets.map((p) => (
            <div key={p.id} className="flex items-center bg-black/40 border border-white/10 rounded-lg overflow-hidden">
              <button
                type="button"
                onClick={() => applyPreset(p)}
                className="px-2.5 py-1 text-[11px] text-zinc-300 hover:text-white hover:bg-white/[0.06] cursor-pointer"
              >
                {p.name}
              </button>
              <button
                type="button"
                onClick={() => deletePreset(p.id)}
                className="px-1.5 py-1 text-zinc-600 hover:text-red-400 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Selector Archivo vs YouTube (solo usuarios autorizados) */}
      {canUseYoutube && (
      <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-black/45 border border-white/[0.07]">
        <button
          type="button"
          onClick={() => setSourceMode('file')}
          className={`py-1.5 px-2.5 rounded-lg text-xs font-medium flex items-center justify-center gap-1.5 transition cursor-pointer ${
            sourceMode === 'file'
              ? 'bg-violet-500/20 text-violet-200 border border-violet-400/40'
              : 'text-zinc-400 hover:text-zinc-200 border border-transparent'
          }`}
        >
          <Upload className="w-3.5 h-3.5" /> Archivo Local
        </button>
        <button
          type="button"
          onClick={() => setSourceMode('youtube')}
          className={`py-1.5 px-2.5 rounded-lg text-xs font-medium flex items-center justify-center gap-1.5 transition cursor-pointer ${
            sourceMode === 'youtube'
              ? 'bg-violet-500/20 text-violet-200 border border-violet-400/40'
              : 'text-zinc-400 hover:text-zinc-200 border border-transparent'
          }`}
        >
          <Link2 className="w-3.5 h-3.5" /> YouTube URL
        </button>
      </div>
      )}

      {/* Zona de Carga */}
      {sourceMode === 'file' ? (
        <div className="space-y-2.5">
          <label className="group relative flex flex-col items-center justify-center gap-2 px-4 py-6 rounded-xl border border-dashed border-violet-400/35 hover:border-violet-400/75 bg-violet-500/[0.04] hover:bg-violet-500/[0.08] cursor-pointer text-center transition">
            <div className="p-2.5 rounded-xl bg-violet-500/15 text-violet-300 group-hover:scale-105 transition">
              <Upload className="w-4 h-4" />
            </div>
            <div className="text-xs font-medium text-zinc-200 truncate max-w-full px-2">
              {file
                ? isSetlist && extraFiles.length > 0
                  ? `${file.name} (+${extraFiles.length} temas más)`
                  : file.name
                : isSetlist
                  ? 'Seleccionar múltiples canciones (Setlist)'
                  : module === 'vocal_lab' && vocalMode === 'vocal_align'
                    ? '1. Subir Voz Secundaria / Coro'
                    : module === 'post_prod'
                      ? 'Arrastra o elige Audio / Video'
                      : 'Arrastra tu audio aquí o selecciona un archivo'}
            </div>
            <div className="text-[10px] text-zinc-500">
              {module === 'post_prod' ? 'WAV, MP3, MP4, MOV' : 'Soporta WAV, MP3, FLAC, M4A'}
            </div>
            <input
              type="file"
              multiple={isSetlist}
              accept={module === 'post_prod' ? 'audio/*,video/mp4,video/quicktime,.mp4,.mov' : 'audio/*'}
              className="hidden"
              onChange={(e) => {
                const files = Array.from(e.target.files || [])
                setFile(files[0] || null)
                setExtraFiles(files.slice(1))
              }}
            />
          </label>

          {needsReference && (
            <label className="w-full flex items-center justify-center gap-2 px-3 py-2.5 border border-dashed border-amber-500/45 hover:border-amber-400 bg-amber-500/5 rounded-xl cursor-pointer text-xs text-amber-200 transition">
              <Upload className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              <span className="truncate">
                {referenceFile
                  ? `Referencia: ${referenceFile.name}`
                  : module === 'vocal_lab'
                    ? '2. Subir Voz Guía'
                    : '2. Subir Canción de Referencia'}
              </span>
              <input
                type="file"
                accept="audio/*"
                className="hidden"
                onChange={(e) => setReferenceFile(e.target.files?.[0] || null)}
              />
            </label>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          <input
            type="url"
            value={youtubeUrl}
            onChange={(e) => setYoutubeUrl(e.target.value)}
            placeholder="Pegar enlace de YouTube..."
            className="w-full bg-black/45 border border-white/10 focus:border-violet-500/70 rounded-xl px-3.5 py-2.5 text-xs text-white placeholder-zinc-500 outline-none transition"
          />
          <div className="grid grid-cols-2 gap-1.5">
            {YT_QUALITIES.map((q) => (
              <button
                key={q.id}
                type="button"
                onClick={() => setYtQuality(q.id)}
                className={`p-2 rounded-lg border text-left cursor-pointer transition ${
                  ytQuality === q.id
                    ? 'border-violet-500/60 bg-violet-500/15'
                    : 'border-white/[0.07] bg-black/30 hover:border-white/15'
                }`}
              >
                <div className="text-[11px] font-medium text-white">{q.label}</div>
                <div className="text-[10px] text-zinc-500 leading-tight">{q.desc}</div>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="border-t border-white/[0.07] pt-4 space-y-4">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
            Configuración · {MODULE_LABELS[module]}
          </span>
        </div>

        {/* ESTUDIO & PROD */}
        {module === 'studio_stems' && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-black/45 border border-white/[0.07]">
              <button
                type="button"
                onClick={() => setStemMode('4_stems')}
                className={`py-2 px-2 rounded-lg text-xs font-medium transition cursor-pointer ${
                  stemMode === '4_stems'
                    ? 'bg-gradient-to-r from-violet-600 to-indigo-600 text-white shadow-md shadow-violet-900/40'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                4 Stems
              </button>
              <button
                type="button"
                onClick={() => setStemMode('6_stems')}
                className={`py-2 px-2 rounded-lg text-xs font-medium transition cursor-pointer ${
                  stemMode === '6_stems'
                    ? 'bg-gradient-to-r from-violet-600 to-indigo-600 text-white shadow-md shadow-violet-900/40'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                6 Stems Pro
              </button>
            </div>

            <ToggleRow
              label="Separar batería por piezas"
              sub="Bombo, Caja, Platos y Toms (DrumSep)"
              checked={splitDrums}
              onChange={setSplitDrums}
            />
            <ToggleRow
              label="Aislar sección de bronces (Brass)"
              sub="Trompetas, saxos y metales desde Otros"
              checked={splitBrass}
              onChange={setSplitBrass}
            />
            <ToggleRow
              label="Aislar sección de cuerdas (Strings)"
              sub="Violines, cellos y arreglos orquestales"
              checked={splitStrings}
              onChange={setSplitStrings}
            />

            <ToggleRow
              label="Pista Show (L: Inst / R: Click)"
              sub="Genera pista L/R + click.flac aparte (estéreo)"
              checked={exportLrClick}
              onChange={setExportLrClick}
            />
            {exportLrClick && (
              <ToggleRow
                label="Conteo previo (1 compás)"
                sub="4 clicks antes de entrar (solo en L/R)"
                checked={countInClick}
                onChange={setCountInClick}
              />
            )}

            <div className="space-y-3 pt-1">
              <div>
                <div className="flex justify-between text-xs mb-1.5">
                  <span className="text-zinc-400">Tono (Pitch Shift)</span>
                  <span className="text-violet-300 font-mono">{semitones > 0 ? `+${semitones}` : semitones} st</span>
                </div>
                <input
                  type="range"
                  min={-6}
                  max={6}
                  step={1}
                  value={semitones}
                  onChange={(e) => setSemitones(Number(e.target.value))}
                  className="w-full auralis-slider"
                />
              </div>

              <div>
                <div className="flex justify-between text-xs mb-1.5">
                  <span className="text-zinc-400">Velocidad (Tempo)</span>
                  <span className="text-violet-300 font-mono">{Math.round(tempoRate * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0.75}
                  max={1.25}
                  step={0.05}
                  value={tempoRate}
                  onChange={(e) => setTempoRate(Number(e.target.value))}
                  className="w-full auralis-slider"
                />
              </div>
            </div>

            <div className="space-y-1.5 pt-1 border-t border-white/[0.06]">
              <ToggleRow label="Convertir melodía a MIDI (.mid)" checked={exportMidi} onChange={setExportMidi} />
              <ToggleRow label="Extender Loop x2 (Crossfade)" checked={extendLoop} onChange={setExtendLoop} />
              <ToggleRow label="Pista Show (L: Inst / R: Click)" sub="Genera pista L/R + click.flac aparte" checked={exportLrClick} onChange={setExportLrClick} />
                  {exportLrClick && (
                    <ToggleRow label="Conteo previo (1 compás)" sub="4 clicks antes de entrar (solo en L/R)" checked={countInClick} onChange={setCountInClick} />
                  )}
            </div>
          </div>
        )}

        {/* VOCAL LAB */}
        {module === 'vocal_lab' && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-1.5">
              {([
                { id: 'stems', label: 'Acapella & Karaoke' },
                { id: 'lead_backing', label: 'Lead vs Coros' },
                { id: 'harmonies', label: 'Armonías', icon: Users },
                { id: 'demo_clean', label: 'Demo Celular', icon: Sparkles },
                { id: 'vocal_align', label: 'Vocal Align', icon: GitMerge },
              ] as const).map((item) => {
                const active = vocalMode === item.id
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setVocalMode(item.id)}
                    className={`py-2 px-2.5 rounded-lg border text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer transition ${
                      active
                        ? 'border-violet-400/60 bg-violet-500/20 text-white'
                        : 'border-white/[0.07] bg-black/30 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {'icon' in item && <item.icon className="w-3.5 h-3.5" />}
                    {item.label}
                  </button>
                )
              })}
            </div>

            {vocalMode === 'harmonies' && (
              <div className="grid grid-cols-2 gap-1.5">
                {HARMONY_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => toggleHarmony(opt.id)}
                    className={`px-2.5 py-1.5 rounded-lg border text-left text-[11px] cursor-pointer transition ${
                      harmonies.includes(opt.id)
                        ? 'border-violet-400/60 bg-violet-500/15 text-violet-200'
                        : 'border-white/[0.07] bg-black/25 text-zinc-400'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            )}

            {(vocalMode === 'stems' || vocalMode === 'harmonies') && (
              <div className="space-y-3">
                <div>
                  <div className="flex justify-between text-xs mb-1.5">
                    <span className="text-zinc-400">Tono (Pitch Shift)</span>
                    <span className="text-violet-300 font-mono">{semitones > 0 ? `+${semitones}` : semitones} st</span>
                  </div>
                  <input type="range" min={-6} max={6} step={1} value={semitones} onChange={(e) => setSemitones(Number(e.target.value))} className="w-full auralis-slider" />
                </div>
                <div>
                  <div className="flex justify-between text-xs mb-1.5">
                    <span className="text-zinc-400">Velocidad (Tempo)</span>
                    <span className="text-violet-300 font-mono">{Math.round(tempoRate * 100)}%</span>
                  </div>
                  <input type="range" min={0.75} max={1.25} step={0.05} value={tempoRate} onChange={(e) => setTempoRate(Number(e.target.value))} className="w-full auralis-slider" />
                </div>
              </div>
            )}

            <div className="space-y-1.5 pt-1 border-t border-white/[0.06]">
              {(vocalMode === 'stems' || vocalMode === 'harmonies') && (
                <>
                  <ToggleRow label="Motor BS-Roformer" sub="Acapella calidad de estudio" checked={useBsRoformer} onChange={setUseBsRoformer} />
                  <ToggleRow label="Proteger sub-graves (<120 Hz)" checked={protectSubBass} onChange={setProtectSubBass} />
                  <ToggleRow label="Pista Show (L: Inst / R: Click)" checked={exportLrClick} onChange={setExportLrClick} />
                </>
              )}
              <ToggleRow label="Letra Karaoke sincronizada" checked={transcribeLyrics} onChange={setTranscribeLyrics} />
              <ToggleRow label="Detectar Rango Vocal" checked={detectVocalRange} onChange={setDetectVocalRange} />
            </div>
          </div>
        )}

        {/* POSTPROD & VIDEO */}
        {module === 'post_prod' && (
          <div className="space-y-4">
            <div className="grid grid-cols-3 gap-1.5">
              {(['light', 'medium', 'strong'] as const).map((lvl) => (
                <button
                  key={lvl}
                  type="button"
                  onClick={() => setDenoiseLevel(lvl)}
                  className={`py-1.5 text-xs rounded-lg border cursor-pointer transition ${
                    denoiseLevel === lvl
                      ? 'border-violet-400/60 bg-violet-500/20 text-white'
                      : 'border-white/[0.07] bg-black/30 text-zinc-400'
                  }`}
                >
                  {lvl === 'light' ? 'Suave' : lvl === 'medium' ? 'Medio' : 'Fuerte'}
                </button>
              ))}
            </div>
            <div className="space-y-1.5">
              <ToggleRow label="Filtro de viento" checked={windFilter} onChange={setWindFilter} />
              <ToggleRow label="Quitar eco / reverb" checked={dereverb} onChange={setDereverb} />
              <ToggleRow label="Claridad de diálogo" checked={vocalPresence} onChange={setVocalPresence} />
              <ToggleRow label="Compresión vocal" checked={compress} onChange={setCompress} />
              <ToggleRow label="Auto-Cut silencios" checked={autoCutSilence} onChange={setAutoCutSilence} />
              <ToggleRow label="Generar Subtítulos (.SRT)" checked={transcribeLyrics} onChange={setTranscribeLyrics} />
            </div>
          </div>
        )}

        {/* MASTER & BROADCAST */}
        {module === 'master_broadcast' && (
          <div className="space-y-4">
            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                onClick={() => setMasterMode('lufs')}
                className={`py-2 px-2 rounded-lg border text-xs font-medium cursor-pointer transition ${
                  masterMode === 'lufs' ? 'border-violet-400/60 bg-violet-500/20 text-white' : 'border-white/[0.07] bg-black/30 text-zinc-400'
                }`}
              >
                LUFS
              </button>
              <button
                type="button"
                onClick={() => setMasterMode('matchering')}
                className={`py-2 px-2 rounded-lg border text-xs font-medium cursor-pointer transition ${
                  masterMode === 'matchering' ? 'border-violet-400/60 bg-violet-500/20 text-white' : 'border-white/[0.07] bg-black/30 text-zinc-400'
                }`}
              >
                Match EQ
              </button>
              <button
                type="button"
                onClick={() => setMasterMode('setlist')}
                className={`py-2 px-2 rounded-lg border text-xs font-medium flex items-center justify-center gap-1 cursor-pointer transition ${
                  masterMode === 'setlist' ? 'border-violet-400/60 bg-violet-500/20 text-white' : 'border-white/[0.07] bg-black/30 text-zinc-400'
                }`}
              >
                <ListMusic className="w-3.5 h-3.5" /> Setlist
              </button>
            </div>

            {masterMode !== 'matchering' && (
              <div className="grid grid-cols-2 gap-1.5">
                {MASTER_PRESETS.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => { setTargetLufs(p.lufs); setTruePeak(p.tp) }}
                    className={`p-2 rounded-lg border text-left cursor-pointer transition ${
                      targetLufs === p.lufs && truePeak === p.tp
                        ? 'border-violet-400/60 bg-violet-500/15'
                        : 'border-white/[0.07] bg-black/30'
                    }`}
                  >
                    <div className="text-xs font-medium text-white">{p.label}</div>
                    <div className="text-[11px] text-violet-300 font-mono">{p.lufs} LUFS</div>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Botones CTA */}
      {sourceMode === 'youtube' ? (
        <div className="space-y-2 pt-1">
          <button
            type="button"
            onClick={() => handleSubmit(false)}
            disabled={!youtubeUrl.trim() || isBusy}
            className="w-full py-3 px-4 bg-gradient-to-r from-violet-600 via-purple-600 to-indigo-600 hover:from-violet-500 hover:to-indigo-500 disabled:opacity-40 rounded-xl text-xs font-semibold text-white flex items-center justify-center gap-2 transition cursor-pointer glow-violet"
          >
            {submittingUrl ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sliders className="w-4 h-4" />}
            Procesar en {MODULE_LABELS[module]} (GPU T4)
          </button>
          <button
            type="button"
            onClick={() => handleSubmit(true)}
            disabled={!youtubeUrl.trim() || isBusy}
            className="w-full py-2.5 px-4 bg-white/[0.05] hover:bg-white/[0.09] border border-white/10 disabled:opacity-40 rounded-xl text-xs font-medium text-zinc-200 flex items-center justify-center gap-2 transition cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-emerald-400" />
            Solo Descargar Audio Limpio
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => handleSubmit(false)}
          disabled={!file || isBusy}
          className="w-full py-3 px-4 bg-gradient-to-r from-violet-600 via-purple-600 to-indigo-600 hover:from-violet-500 hover:to-indigo-500 disabled:opacity-40 rounded-xl text-sm font-semibold text-white flex items-center justify-center gap-2 transition cursor-pointer glow-violet"
        >
          {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sliders className="w-4 h-4" />}
          {uploading ? 'Subiendo audio...' : module === 'studio_stems' ? 'Separar Stems (GPU T4)' : 'Procesar Audio (GPU T4)'}
        </button>
      )}
    </section>
  )
}
