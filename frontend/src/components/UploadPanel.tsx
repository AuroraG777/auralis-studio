import { useEffect, useState } from 'react'
import {
  Upload, Loader2, Sliders, Mic2, Layers, Video, Radio,
  Sparkles, Users, BookmarkPlus, Trash2, GitMerge, ListMusic, Link2, Download,
} from 'lucide-react'
import { supabase } from '../lib/supabase'
import type { AudioModule } from '../types/audio'

interface UploadPanelProps {
  onProcess: (
    file: File,
    module: AudioModule,
    parameters: Record<string, any>,
    referenceFile?: File | null,
    extraFiles?: File[]
  ) => Promise<void>
  onUrlJobCreated?: () => void
  uploading: boolean
}

interface CustomPreset {
  id: string
  name: string
  module: AudioModule
  config: Record<string, any>
}

const MODULES = [
  { id: 'vocal_lab' as AudioModule, label: 'Vocal Lab', desc: 'Cantantes, Coros y Align', icon: Mic2 },
  { id: 'studio_stems' as AudioModule, label: 'Estudio & Prod', desc: 'Stems, Batería, MIDI y Loops', icon: Layers },
  { id: 'post_prod' as AudioModule, label: 'Postprod & Video', desc: 'Ruido, Auto-Cut y .SRT', icon: Video },
  { id: 'master_broadcast' as AudioModule, label: 'Master & Broadcast', desc: 'LUFS, Match EQ y Setlist', icon: Radio },
]

const YT_QUALITIES = [
  { id: 'wav', label: 'WAV 24-bit (Máxima Calidad)', desc: 'Sin recomprimir, ideal para separar stems' },
  { id: 'm4a', label: 'M4A / AAC 256 kbps', desc: 'Calidad Apple Music, liviano y limpio' },
  { id: 'mp3_320', label: 'MP3 320 kbps', desc: 'Estándar universal alta calidad' },
  { id: 'mp3_128', label: 'MP3 128 kbps', desc: 'Rápido y liviano para ensayos' },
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
  { label: 'Spotify / YouTube', lufs: -14, tp: -1.0 },
  { label: 'Podcasts / Apple', lufs: -16, tp: -1.0 },
  { label: 'TV / Cine', lufs: -23, tp: -2.0 },
  { label: 'Club / Potente', lufs: -9, tp: -1.0 },
]

const API_URL = import.meta.env.VITE_API_URL || 'http://127.0.0.1:8000'

export function UploadPanel({ onProcess, onUrlJobCreated, uploading }: UploadPanelProps) {
  const [sourceMode, setSourceMode] = useState<'file' | 'youtube'>('file')
  const [youtubeUrl, setYoutubeUrl] = useState('')
  const [ytQuality, setYtQuality] = useState('wav')
  const [submittingUrl, setSubmittingUrl] = useState(false)

  const [file, setFile] = useState<File | null>(null)
  const [referenceFile, setReferenceFile] = useState<File | null>(null)
  const [extraFiles, setExtraFiles] = useState<File[]>([])
  const [module, setModule] = useState<AudioModule>('vocal_lab')

  // Vocal Lab
  const [vocalMode, setVocalMode] = useState<'stems' | 'harmonies' | 'lead_backing' | 'demo_clean' | 'vocal_align'>('stems')
  const [harmonies, setHarmonies] = useState<string[]>(['3ra_arriba', '5ta_arriba'])
  const [semitones, setSemitones] = useState(0)
  const [tempoRate, setTempoRate] = useState(1.0)
  const [protectSubBass, setProtectSubBass] = useState(true)
  const [exportLrClick, setExportLrClick] = useState(false)
  const [transcribeLyrics, setTranscribeLyrics] = useState(false)
  const [detectVocalRange, setDetectVocalRange] = useState(false)
  const [useBsRoformer, setUseBsRoformer] = useState(false)

  // Estudio & Prod
  const [stemMode, setStemMode] = useState<'4_stems' | '6_stems'>('4_stems')
  const [splitDrums, setSplitDrums] = useState(false)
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
        vocalMode, harmonies, semitones, tempoRate, protectSubBass, exportLrClick,
        transcribeLyrics, detectVocalRange, useBsRoformer, stemMode, splitDrums,
        exportMidi, extendLoop, denoiseLevel, windFilter, dereverb, vocalPresence,
        compress, autoCutSilence, masterMode, targetLufs, truePeak,
      },
    }
    const updated = [newPreset, ...presets].slice(0, 8)
    setPresets(updated)
    localStorage.setItem('auralis_custom_presets', JSON.stringify(updated))
  }

  const applyPreset = (p: CustomPreset) => {
    setModule(p.module)
    const c = p.config
    if (c.vocalMode) setVocalMode(c.vocalMode)
    if (c.harmonies) setHarmonies(c.harmonies)
    if (c.semitones !== undefined) setSemitones(c.semitones)
    if (c.tempoRate !== undefined) setTempoRate(c.tempoRate)
    if (c.protectSubBass !== undefined) setProtectSubBass(c.protectSubBass)
    if (c.exportLrClick !== undefined) setExportLrClick(c.exportLrClick)
    if (c.transcribeLyrics !== undefined) setTranscribeLyrics(c.transcribeLyrics)
    if (c.detectVocalRange !== undefined) setDetectVocalRange(c.detectVocalRange)
    if (c.useBsRoformer !== undefined) setUseBsRoformer(c.useBsRoformer)
    if (c.stemMode) setStemMode(c.stemMode)
    if (c.splitDrums !== undefined) setSplitDrums(c.splitDrums)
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
        transcribe_lyrics: transcribeLyrics,
        detect_vocal_range: detectVocalRange,
        use_bs_roformer: useBsRoformer,
      }
    }
    if (module === 'studio_stems') {
      return {
        stem_mode: stemMode,
        split_drums: splitDrums,
        semitones,
        tempo_rate: tempoRate,
        export_lr_click: exportLrClick,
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
    <section className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5 space-y-5">
      {/* Presets */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {presets.map((p) => (
            <div key={p.id} className="flex items-center bg-zinc-950 border border-zinc-800 rounded-lg overflow-hidden">
              <button
                type="button"
                onClick={() => applyPreset(p)}
                className="px-2.5 py-1 text-[11px] text-zinc-300 hover:text-white hover:bg-zinc-800 cursor-pointer"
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
        <button
          type="button"
          onClick={saveCurrentPreset}
          className="text-[11px] text-violet-400 hover:text-violet-300 flex items-center gap-1 cursor-pointer"
        >
          <BookmarkPlus className="w-3.5 h-3.5" /> Guardar Preset actual
        </button>
      </div>

      {/* 4 Pilares */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
        {MODULES.map((m) => {
          const Icon = m.icon
          const active = module === m.id
          return (
            <button
              key={m.id}
              type="button"
              onClick={() => setModule(m.id)}
              className={`p-3 rounded-xl border text-left transition cursor-pointer ${
                active ? 'border-violet-500 bg-violet-500/10' : 'border-zinc-800 bg-zinc-950 hover:border-zinc-700'
              }`}
            >
              <div className="flex items-center gap-2 mb-1">
                <Icon className={`w-4 h-4 ${active ? 'text-violet-400' : 'text-zinc-400'}`} />
                <span className="text-sm font-medium text-white">{m.label}</span>
              </div>
              <div className="text-[11px] text-zinc-400 leading-tight">{m.desc}</div>
            </button>
          )
        })}
      </div>

      {/* VOCAL LAB */}
      {module === 'vocal_lab' && (
        <div className="bg-zinc-950 p-4 rounded-xl border border-zinc-800 space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
            <button
              type="button"
              onClick={() => setVocalMode('stems')}
              className={`py-2 px-2 rounded-lg border text-xs font-medium cursor-pointer ${
                vocalMode === 'stems' ? 'border-violet-500 bg-violet-500/15 text-violet-300' : 'border-zinc-800 text-zinc-400'
              }`}
            >
              Acapella & Karaoke
            </button>
            <button
              type="button"
              onClick={() => setVocalMode('lead_backing')}
              className={`py-2 px-2 rounded-lg border text-xs font-medium cursor-pointer ${
                vocalMode === 'lead_backing' ? 'border-violet-500 bg-violet-500/15 text-violet-300' : 'border-zinc-800 text-zinc-400'
              }`}
            >
              Lead vs Coros
            </button>
            <button
              type="button"
              onClick={() => setVocalMode('harmonies')}
              className={`py-2 px-2 rounded-lg border text-xs font-medium flex items-center justify-center gap-1 cursor-pointer ${
                vocalMode === 'harmonies' ? 'border-violet-500 bg-violet-500/15 text-violet-300' : 'border-zinc-800 text-zinc-400'
              }`}
            >
              <Users className="w-3.5 h-3.5" /> Armonías
            </button>
            <button
              type="button"
              onClick={() => setVocalMode('demo_clean')}
              className={`py-2 px-2 rounded-lg border text-xs font-medium flex items-center justify-center gap-1 cursor-pointer ${
                vocalMode === 'demo_clean' ? 'border-violet-500 bg-violet-500/15 text-violet-300' : 'border-zinc-800 text-zinc-400'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" /> Demo Celular
            </button>
            <button
              type="button"
              onClick={() => setVocalMode('vocal_align')}
              className={`py-2 px-2 rounded-lg border text-xs font-medium flex items-center justify-center gap-1 cursor-pointer ${
                vocalMode === 'vocal_align' ? 'border-violet-500 bg-violet-500/15 text-violet-300' : 'border-zinc-800 text-zinc-400'
              }`}
            >
              <GitMerge className="w-3.5 h-3.5" /> Vocal Align
            </button>
          </div>

          {vocalMode === 'harmonies' && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {HARMONY_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => toggleHarmony(opt.id)}
                  className={`px-2.5 py-1.5 rounded-lg border text-left text-xs cursor-pointer ${
                    harmonies.includes(opt.id) ? 'border-violet-500 bg-violet-500/15 text-violet-200' : 'border-zinc-800 text-zinc-400'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}

          {(vocalMode === 'stems' || vocalMode === 'harmonies') && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="text-xs text-zinc-400 flex justify-between mb-1">
                  <span>Tono (Pitch Shift)</span>
                  <span className="text-violet-400 font-mono">{semitones > 0 ? `+${semitones}` : semitones} st</span>
                </label>
                <input
                  type="range"
                  min={-6}
                  max={6}
                  step={1}
                  value={semitones}
                  onChange={(e) => setSemitones(Number(e.target.value))}
                  className="w-full accent-violet-500"
                />
              </div>
              <div>
                <label className="text-xs text-zinc-400 flex justify-between mb-1">
                  <span>Velocidad (Tempo)</span>
                  <span className="text-violet-400 font-mono">{Math.round(tempoRate * 100)}%</span>
                </label>
                <input
                  type="range"
                  min={0.75}
                  max={1.25}
                  step={0.05}
                  value={tempoRate}
                  onChange={(e) => setTempoRate(Number(e.target.value))}
                  className="w-full accent-violet-500"
                />
              </div>
            </div>
          )}

          <div className="flex flex-wrap gap-4">
            {(vocalMode === 'stems' || vocalMode === 'harmonies') && (
              <>
                <label className="flex items-center gap-2 text-xs text-fuchsia-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={useBsRoformer}
                    onChange={(e) => setUseBsRoformer(e.target.checked)}
                    className="accent-fuchsia-500"
                  />
                  Motor BS-Roformer (Acapella Ultra Pro)
                </label>
                <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={protectSubBass}
                    onChange={(e) => setProtectSubBass(e.target.checked)}
                    className="accent-violet-500"
                  />
                  Proteger sub-graves (&lt;120 Hz)
                </label>
                <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={exportLrClick}
                    onChange={(e) => setExportLrClick(e.target.checked)}
                    className="accent-violet-500"
                  />
                  Pista Show (L: Inst / R: Click)
                </label>
              </>
            )}
            <label className="flex items-center gap-2 text-xs text-cyan-300 cursor-pointer">
              <input
                type="checkbox"
                checked={transcribeLyrics}
                onChange={(e) => setTranscribeLyrics(e.target.checked)}
                className="accent-cyan-500"
              />
              Letra Karaoke sincronizada (Whisper)
            </label>
            <label className="flex items-center gap-2 text-xs text-amber-300 cursor-pointer">
              <input
                type="checkbox"
                checked={detectVocalRange}
                onChange={(e) => setDetectVocalRange(e.target.checked)}
                className="accent-amber-500"
              />
              Detectar Rango Vocal
            </label>
          </div>
        </div>
      )}

      {/* ESTUDIO & PRODUCCIÓN */}
      {module === 'studio_stems' && (
        <div className="bg-zinc-950 p-4 rounded-xl border border-zinc-800 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setStemMode('4_stems')}
              className={`p-2.5 rounded-lg border text-left cursor-pointer ${
                stemMode === '4_stems' ? 'border-violet-500 bg-violet-500/15' : 'border-zinc-800'
              }`}
            >
              <div className="text-xs font-medium text-white">4 Stems Ultra Limpios</div>
              <div className="text-[11px] text-zinc-400">Voz, Batería, Bajo y Otros</div>
            </button>
            <button
              type="button"
              onClick={() => setStemMode('6_stems')}
              className={`p-2.5 rounded-lg border text-left cursor-pointer ${
                stemMode === '6_stems' ? 'border-violet-500 bg-violet-500/15' : 'border-zinc-800'
              }`}
            >
              <div className="text-xs font-medium text-white">6 Stems (Experimental)</div>
              <div className="text-[11px] text-zinc-400">Agrega Guitarra y Piano</div>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="text-xs text-zinc-400 flex justify-between mb-1">
                <span>Tono</span>
                <span className="text-violet-400 font-mono">{semitones > 0 ? `+${semitones}` : semitones} st</span>
              </label>
              <input
                type="range"
                min={-6}
                max={6}
                step={1}
                value={semitones}
                onChange={(e) => setSemitones(Number(e.target.value))}
                className="w-full accent-violet-500"
              />
            </div>
            <div>
              <label className="text-xs text-zinc-400 flex justify-between mb-1">
                <span>Velocidad</span>
                <span className="text-violet-400 font-mono">{Math.round(tempoRate * 100)}%</span>
              </label>
              <input
                type="range"
                min={0.75}
                max={1.25}
                step={0.05}
                value={tempoRate}
                onChange={(e) => setTempoRate(Number(e.target.value))}
                className="w-full accent-violet-500"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-4">
            <label className="flex items-center gap-2 text-xs text-amber-300 cursor-pointer">
              <input
                type="checkbox"
                checked={splitDrums}
                onChange={(e) => setSplitDrums(e.target.checked)}
                className="accent-amber-500"
              />
              Separar Batería por piezas (Bombo/Caja/Platos)
            </label>
            <label className="flex items-center gap-2 text-xs text-emerald-300 cursor-pointer">
              <input
                type="checkbox"
                checked={exportMidi}
                onChange={(e) => setExportMidi(e.target.checked)}
                className="accent-emerald-500"
              />
              Convertir Melodía a MIDI (.mid)
            </label>
            <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={extendLoop}
                onChange={(e) => setExtendLoop(e.target.checked)}
                className="accent-violet-500"
              />
              Extender Loop x2 (crossfade)
            </label>
            <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={exportLrClick}
                onChange={(e) => setExportLrClick(e.target.checked)}
                className="accent-violet-500"
              />
              Pista Show (L/R Click)
            </label>
          </div>
        </div>
      )}

      {/* POSTPROD & VIDEO */}
      {module === 'post_prod' && (
        <div className="bg-zinc-950 p-4 rounded-xl border border-zinc-800 space-y-4">
          <div className="grid grid-cols-3 gap-2">
            {(['light', 'medium', 'strong'] as const).map((lvl) => (
              <button
                key={lvl}
                type="button"
                onClick={() => setDenoiseLevel(lvl)}
                className={`py-1.5 text-xs rounded-lg border cursor-pointer ${
                  denoiseLevel === lvl ? 'border-violet-500 bg-violet-500/15 text-violet-300' : 'border-zinc-800 text-zinc-400'
                }`}
              >
                Ruido: {lvl === 'light' ? 'Suave' : lvl === 'medium' ? 'Medio' : 'Fuerte'}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap gap-4">
            <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
              <input type="checkbox" checked={windFilter} onChange={(e) => setWindFilter(e.target.checked)} className="accent-violet-500" />
              Filtro viento
            </label>
            <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
              <input type="checkbox" checked={dereverb} onChange={(e) => setDereverb(e.target.checked)} className="accent-violet-500" />
              Quitar eco
            </label>
            <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
              <input type="checkbox" checked={vocalPresence} onChange={(e) => setVocalPresence(e.target.checked)} className="accent-violet-500" />
              Claridad diálogo
            </label>
            <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
              <input type="checkbox" checked={compress} onChange={(e) => setCompress(e.target.checked)} className="accent-violet-500" />
              Compresión
            </label>
            <label className="flex items-center gap-2 text-xs text-emerald-300 cursor-pointer">
              <input type="checkbox" checked={autoCutSilence} onChange={(e) => setAutoCutSilence(e.target.checked)} className="accent-emerald-500" />
              Auto-Cut silencios
            </label>
            <label className="flex items-center gap-2 text-xs text-cyan-300 cursor-pointer">
              <input type="checkbox" checked={transcribeLyrics} onChange={(e) => setTranscribeLyrics(e.target.checked)} className="accent-cyan-500" />
              Generar Subtítulos (.SRT)
            </label>
          </div>
        </div>
      )}

      {/* MASTER & BROADCAST */}
      {module === 'master_broadcast' && (
        <div className="bg-zinc-950 p-4 rounded-xl border border-zinc-800 space-y-4">
          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              onClick={() => setMasterMode('lufs')}
              className={`py-2 px-2 rounded-lg border text-xs font-medium cursor-pointer ${
                masterMode === 'lufs' ? 'border-violet-500 bg-violet-500/15 text-violet-300' : 'border-zinc-800 text-zinc-400'
              }`}
            >
              Master LUFS
            </button>
            <button
              type="button"
              onClick={() => setMasterMode('matchering')}
              className={`py-2 px-2 rounded-lg border text-xs font-medium cursor-pointer ${
                masterMode === 'matchering' ? 'border-violet-500 bg-violet-500/15 text-violet-300' : 'border-zinc-800 text-zinc-400'
              }`}
            >
              Match EQ (Referencia)
            </button>
            <button
              type="button"
              onClick={() => setMasterMode('setlist')}
              className={`py-2 px-2 rounded-lg border text-xs font-medium flex items-center justify-center gap-1 cursor-pointer ${
                masterMode === 'setlist' ? 'border-violet-500 bg-violet-500/15 text-violet-300' : 'border-zinc-800 text-zinc-400'
              }`}
            >
              <ListMusic className="w-3.5 h-3.5" /> Setlist Show
            </button>
          </div>

          {masterMode !== 'matchering' && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {MASTER_PRESETS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => { setTargetLufs(p.lufs); setTruePeak(p.tp) }}
                  className={`p-2 rounded-lg border text-left cursor-pointer ${
                    targetLufs === p.lufs && truePeak === p.tp ? 'border-violet-500 bg-violet-500/15' : 'border-zinc-800'
                  }`}
                >
                  <div className="text-xs font-medium text-white">{p.label}</div>
                  <div className="text-[11px] text-violet-400 font-mono">{p.lufs} LUFS</div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Selector Origen: Archivo Local vs Link de YouTube */}
      <div className="space-y-3 pt-1 border-t border-zinc-800/80">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setSourceMode('file')}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 border cursor-pointer ${
              sourceMode === 'file'
                ? 'border-violet-500 bg-violet-500/15 text-violet-300'
                : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Upload className="w-3.5 h-3.5" /> Subir Archivo
          </button>
          <button
            type="button"
            onClick={() => setSourceMode('youtube')}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 border cursor-pointer ${
              sourceMode === 'youtube'
                ? 'border-red-500/70 bg-red-500/10 text-red-300'
                : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Link2 className="w-3.5 h-3.5" /> Pegar Link de YouTube (Sin anuncios ni virus)
          </button>
        </div>

        {sourceMode === 'youtube' ? (
          <div className="bg-zinc-950 p-4 rounded-xl border border-zinc-800 space-y-3">
            <input
              type="url"
              value={youtubeUrl}
              onChange={(e) => setYoutubeUrl(e.target.value)}
              placeholder="https://www.youtube.com/watch?v=... o https://youtu.be/..."
              className="w-full bg-zinc-900 border border-zinc-700 focus:border-violet-500 rounded-xl px-4 py-2.5 text-sm text-white placeholder-zinc-500 outline-none"
            />

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {YT_QUALITIES.map((q) => (
                <button
                  key={q.id}
                  type="button"
                  onClick={() => setYtQuality(q.id)}
                  className={`p-2 rounded-lg border text-left cursor-pointer ${
                    ytQuality === q.id ? 'border-violet-500 bg-violet-500/15' : 'border-zinc-800 bg-zinc-900/50'
                  }`}
                >
                  <div className="text-xs font-medium text-white">{q.label}</div>
                  <div className="text-[10px] text-zinc-400 leading-tight mt-0.5">{q.desc}</div>
                </button>
              ))}
            </div>

            <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => handleSubmit(true)}
                disabled={!youtubeUrl.trim() || isBusy}
                className="flex-1 px-4 py-2.5 bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 rounded-xl text-xs font-medium text-white flex items-center justify-center gap-2 cursor-pointer"
              >
                {submittingUrl ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4 text-emerald-400" />}
                Solo Descargar Audio Limpio (~5 seg)
              </button>

              <button
                type="button"
                onClick={() => handleSubmit(false)}
                disabled={!youtubeUrl.trim() || isBusy}
                className="flex-1 px-4 py-2.5 bg-violet-600 hover:bg-violet-500 disabled:opacity-50 rounded-xl text-xs font-medium text-white flex items-center justify-center gap-2 cursor-pointer"
              >
                {submittingUrl ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sliders className="w-4 h-4" />}
                Descargar y Procesar en {MODULES.find((m) => m.id === module)?.label}
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-2.5">
            <div className="flex flex-col sm:flex-row items-center gap-3">
              <label className="flex-1 w-full flex items-center justify-center gap-2 px-4 py-3 border border-dashed border-zinc-700 hover:border-violet-500 rounded-xl cursor-pointer text-sm text-zinc-300 transition">
                <Upload className="w-4 h-4 text-violet-400 shrink-0" />
                <span className="truncate">
                  {file
                    ? isSetlist && extraFiles.length > 0
                      ? `${file.name} (+${extraFiles.length} temas más)`
                      : file.name
                    : isSetlist
                      ? 'Seleccionar múltiples canciones para el Setlist'
                      : module === 'vocal_lab' && vocalMode === 'vocal_align'
                        ? '1. Subir Voz Secundaria / Coro a alinear'
                        : module === 'post_prod'
                          ? 'Subir Audio o Video (.MP4 / .MOV / .WAV / .MP3)'
                          : 'Seleccionar Audio (.MP3 / .WAV / .M4A)'}
                </span>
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

              <button
                type="button"
                onClick={() => handleSubmit(false)}
                disabled={!file || isBusy}
                className="w-full sm:w-auto px-6 py-3 bg-violet-600 hover:bg-violet-500 disabled:opacity-50 rounded-xl text-sm font-medium flex items-center justify-center gap-2 transition cursor-pointer shrink-0"
              >
                {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sliders className="w-4 h-4" />}
                Procesar
              </button>
            </div>

            {needsReference && (
              <label className="w-full flex items-center justify-center gap-2 px-4 py-2.5 border border-dashed border-amber-500/50 hover:border-amber-400 bg-amber-500/5 rounded-xl cursor-pointer text-xs text-amber-200 transition">
                <Upload className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                <span className="truncate">
                  {referenceFile
                    ? `Referencia: ${referenceFile.name}`
                    : module === 'vocal_lab'
                      ? '2. Subir Voz Guía (la pista principal contra la que se alineará)'
                      : '2. Subir Canción Comercial de Referencia (para copiar su balance EQ/LUFS)'}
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
        )}
      </div>
    </section>
  )
}