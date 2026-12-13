import os
import re
import json
import subprocess
import tempfile
from pathlib import Path
from dotenv import load_dotenv
from fastapi import BackgroundTasks, FastAPI
import torch
from supabase import create_client

load_dotenv("backend/.env")

SUPABASE_URL = os.environ["SUPABASE_URL"]
SUPABASE_SERVICE_KEY = os.environ["SUPABASE_SERVICE_KEY"]
supabase = create_client(SUPABASE_URL, SUPABASE_SERVICE_KEY)

DEVICE = "cpu"
print("⚡ Auralis Local Worker (Modo Rápido M1 + YouTube + Progreso Real) iniciado")

app = FastAPI(title="Auralis Local M1 Worker")


def update_progress(job_id: str, params: dict, pct: int, msg: str, eta: int):
    params["progress"] = pct
    params["progress_msg"] = msg
    params["eta_seconds"] = max(0, eta)
    try:
        supabase.table("audio_jobs").update({"parameters": params}).eq("id", job_id).execute()
    except Exception:
        pass


def detect_key_major_minor(y_mono, sr):
    import librosa
    import numpy as np

    chroma = librosa.feature.chroma_cqt(y=y_mono, sr=sr)
    chroma_mean = np.mean(chroma, axis=1)

    major_profile = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
    minor_profile = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])
    notes = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]

    best_score = -1e9
    best_key = "C Major"
    for i in range(12):
        maj_score = float(np.corrcoef(chroma_mean, np.roll(major_profile, i))[0, 1])
        min_score = float(np.corrcoef(chroma_mean, np.roll(minor_profile, i))[0, 1])
        if maj_score > best_score:
            best_score = maj_score
            best_key = f"{notes[i]} Major"
        if min_score > best_score:
            best_score = min_score
            best_key = f"{notes[i]} minor"
    return best_key


def detect_chord_progression(y_mono, sr):
    import librosa
    import numpy as np

    notes = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
    templates = {}
    for i, n in enumerate(notes):
        maj = np.zeros(12)
        maj[[i, (i + 4) % 12, (i + 7) % 12]] = 1.0
        templates[n] = maj
        mn = np.zeros(12)
        mn[[i, (i + 3) % 12, (i + 7) % 12]] = 1.0
        templates[f"{n}m"] = mn

    hop = 4096
    chroma = librosa.feature.chroma_cqt(y=y_mono, sr=sr, hop_length=hop)
    frames_per_2s = max(1, int((2.0 * sr) / hop))

    chords = []
    last_chord = None
    for start in range(0, chroma.shape[1], frames_per_2s):
        seg = np.mean(chroma[:, start:start + frames_per_2s], axis=1)
        if np.sum(seg) < 1e-4:
            continue
        best_c = max(templates.items(), key=lambda kv: float(np.dot(seg, kv[1])))[0]
        sec = round((start * hop) / sr, 1)
        if best_c != last_chord:
            chords.append({"time": sec, "chord": best_c})
            last_chord = best_c
    return chords[:40]


def analyze_mix_diagnostics(wav_path: Path, y_mono, sr):
    import numpy as np

    result = {"lufs": None, "true_peak": None, "warnings": []}
    try:
        proc = subprocess.run(
            ["ffmpeg", "-i", str(wav_path), "-af", "loudnorm=print_format=json", "-f", "null", "-"],
            capture_output=True,
            text=True,
        )
        match = re.search(r"\{[\s\S]*\}", proc.stderr)
        if match:
            data = json.loads(match.group(0))
            lufs = float(data.get("input_i", -99))
            tp = float(data.get("input_tp", -99))
            if lufs > -90:
                result["lufs"] = round(lufs, 1)
            if tp > -90:
                result["true_peak"] = round(tp, 1)

            if tp > -0.5:
                result["warnings"].append(f"Picos cerca de saturación ({tp:.1f} dBTP). Conviene aplicar limitador.")
            if -90 < lufs < -19:
                result["warnings"].append(f"Nivel promedio bajo ({lufs:.1f} LUFS). Ideal pasar por Master -14 LUFS.")
            elif lufs > -8:
                result["warnings"].append(f"Audio muy comprimido ({lufs:.1f} LUFS). Poca dinámica.")

        fft = np.abs(np.fft.rfft(y_mono))
        freqs = np.fft.rfftfreq(len(y_mono), 1.0 / sr)
        mud_energy = np.mean(fft[(freqs >= 200) & (freqs <= 350)])
        mid_energy = np.mean(fft[(freqs >= 800) & (freqs <= 3000)]) + 1e-9
        if mud_energy / mid_energy > 2.8:
            result["warnings"].append("Exceso de resonancia en 200–350 Hz (sonido ligeramente encajonado).")

        if not result["warnings"]:
            result["warnings"].append("Balance tonal y picos saludables. Listo para trabajar.")
    except Exception:
        pass
    return result


def detect_vocal_range(wav_path: Path):
    import librosa
    import numpy as np

    y, sr = librosa.load(str(wav_path), sr=22050, duration=60)
    f0, _, _ = librosa.pyin(y, fmin=librosa.note_to_hz("C2"), fmax=librosa.note_to_hz("C6"), sr=sr)
    valid_f0 = f0[~np.isnan(f0)]
    if len(valid_f0) < 10:
        return None
    low_hz = float(np.percentile(valid_f0, 5))
    high_hz = float(np.percentile(valid_f0, 95))
    low_note = librosa.hz_to_note(low_hz)
    high_note = librosa.hz_to_note(high_hz)

    suggestion = "Rango cómodo para la mayoría de voces."
    if high_hz > librosa.note_to_hz("G5"):
        suggestion = "Notas muy agudas detectadas: prueba bajar -2 o -3 semitonos."
    elif low_hz < librosa.note_to_hz("F2"):
        suggestion = "Notas muy graves detectadas: prueba subir +2 semitonos."

    return {"min_note": low_note, "max_note": high_note, "suggestion": suggestion}


def audio_to_midi(wav_path: Path, midi_out: Path):
    import librosa
    import numpy as np
    import pretty_midi

    y, sr = librosa.load(str(wav_path), sr=22050, duration=120)
    hop = 512
    f0, _, _ = librosa.pyin(y, fmin=librosa.note_to_hz("C2"), fmax=librosa.note_to_hz("C6"), sr=sr, hop_length=hop)

    pm = pretty_midi.PrettyMIDI()
    inst = pretty_midi.Instrument(program=0)

    current_pitch = None
    start_time = 0.0
    frame_sec = hop / sr

    for i, freq in enumerate(f0):
        t = i * frame_sec
        pitch = int(round(librosa.hz_to_midi(freq))) if not np.isnan(freq) else None
        if pitch != current_pitch:
            if current_pitch is not None and (t - start_time) >= 0.08:
                inst.notes.append(pretty_midi.Note(velocity=95, pitch=current_pitch, start=start_time, end=t))
            current_pitch = pitch
            start_time = t

    if current_pitch is not None:
        end_t = len(f0) * frame_sec
        if (end_t - start_time) >= 0.08:
            inst.notes.append(pretty_midi.Note(velocity=95, pitch=current_pitch, start=start_time, end=end_t))

    pm.instruments.append(inst)
    pm.write(str(midi_out))


def format_srt_time(seconds: float) -> str:
    hrs = int(seconds // 3600)
    mins = int((seconds % 3600) // 60)
    secs = int(seconds % 60)
    ms = int((seconds - int(seconds)) * 1000)
    return f"{hrs:02d}:{mins:02d}:{secs:02d},{ms:03d}"


def transcribe_lyrics_whisper(wav_path: Path, srt_out: Path):
    from faster_whisper import WhisperModel

    model = WhisperModel("base", device="cpu", compute_type="int8")
    segments, _ = model.transcribe(str(wav_path), vad_filter=True)

    lyrics = []
    srt_lines = []
    for idx, seg in enumerate(segments, start=1):
        text = seg.text.strip()
        if not text:
            continue
        lyrics.append({"start": round(seg.start, 2), "end": round(seg.end, 2), "text": text})
        srt_lines.append(f"{idx}\n{format_srt_time(seg.start)} --> {format_srt_time(seg.end)}\n{text}\n")

    srt_out.write_text("\n".join(srt_lines), encoding="utf-8")
    return lyrics


def vocal_align_dtw(guide_wav: Path, target_wav: Path, out_wav: Path):
    import librosa
    import numpy as np
    import soundfile as sf

    y_guide, sr = librosa.load(str(guide_wav), sr=22050)
    y_target, _ = librosa.load(str(target_wav), sr=22050)

    hop = 512
    mfcc_g = librosa.feature.mfcc(y=y_guide, sr=sr, n_mfcc=13, hop_length=hop)
    mfcc_t = librosa.feature.mfcc(y=y_target, sr=sr, n_mfcc=13, hop_length=hop)

    _, wp = librosa.sequence.dtw(X=mfcc_g, Y=mfcc_t, subseq=False)
    wp = wp[::-1]

    target_full, sr_full = sf.read(str(target_wav))
    guide_full, _ = sf.read(str(guide_wav))
    if target_full.ndim == 1:
        target_full = np.column_stack([target_full, target_full])

    guide_len = len(guide_full)
    t_frames = wp[:, 1] * (hop / sr) * sr_full
    g_frames = wp[:, 0] * (hop / sr) * sr_full

    g_grid = np.arange(guide_len)
    mapped_idx = np.clip(np.interp(g_grid, g_frames, t_frames), 0, len(target_full) - 1)

    aligned = np.zeros((guide_len, 2), dtype=np.float32)
    for ch in range(2):
        aligned[:, ch] = np.interp(mapped_idx, np.arange(len(target_full)), target_full[:, ch])

    sf.write(str(out_wav), aligned, sr_full, subtype="PCM_24")


def run_audio_separator_model(input_wav: Path, out_dir: Path, model_filename: str) -> list[Path]:
    from audio_separator.separator import Separator

    sep = Separator(output_dir=str(out_dir), output_format="WAV")
    sep.load_model(model_filename=model_filename)
    output_files = sep.separate(str(input_wav))
    return [out_dir / Path(f).name for f in output_files]


def generate_lr_click_track(inst_wav: Path, out_wav: Path, bpm: float):
    import numpy as np
    import soundfile as sf

    data, sr = sf.read(str(inst_wav))
    mono_inst = np.mean(data, axis=1) if data.ndim > 1 else data
    n_samples = len(mono_inst)

    click_track = np.zeros(n_samples, dtype=np.float32)
    step = int((60.0 / max(40.0, bpm)) * sr)
    click_len = int(0.035 * sr)
    t = np.arange(click_len) / sr

    hi_click = (0.7 * np.sin(2 * np.pi * 1400 * t) * np.exp(-t * 60)).astype(np.float32)
    lo_click = (0.5 * np.sin(2 * np.pi * 900 * t) * np.exp(-t * 60)).astype(np.float32)

    beat = 0
    for pos in range(0, n_samples - click_len, step):
        click_track[pos:pos + click_len] += hi_click if beat % 4 == 0 else lo_click
        beat += 1

    stereo = np.column_stack([mono_inst, click_track])
    sf.write(str(out_wav), stereo, sr, subtype="PCM_24")


def upload_as_flac(wav_path: Path, storage_dest: str, tmp: Path) -> str:
    flac_path = tmp / f"{wav_path.stem}_{os.urandom(3).hex()}.flac"
    subprocess.run(
        [
            "ffmpeg", "-y", "-i", str(wav_path),
            "-af", "alimiter=limit=0.95:attack=5:release=50",
            "-ar", "44100", "-sample_fmt", "s16", "-c:a", "flac",
            str(flac_path),
        ],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    supabase.storage.from_("audio-files").upload(
        storage_dest,
        flac_path.read_bytes(),
        {"content-type": "audio/flac", "x-upsert": "true"},
    )
    return storage_dest


def upload_raw_file(file_path: Path, storage_dest: str, content_type: str) -> str:
    supabase.storage.from_("audio-files").upload(
        storage_dest,
        file_path.read_bytes(),
        {"content-type": content_type, "x-upsert": "true"},
    )
    return storage_dest


def execute_job(payload: dict):
    import librosa
    import numpy as np
    import soundfile as sf
    import pyrubberband as pyrb
    import matchering as mg

    job_id = payload["job_id"]
    user_id = payload["user_id"]
    original_path = payload["original_path"]
    module = payload["module"]
    params = dict(payload.get("parameters", {}))

    print(f"🎛️ Procesando job {job_id} ({module})...")
    supabase.table("audio_jobs").update({"status": "processing"}).eq("id", job_id).execute()
    update_progress(job_id, params, 5, "Iniciando motor de audio...", 45)

    try:
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            raw_input = tmp / Path(original_path).name
            wav_input = tmp / "input_44k.wav"

            source_url = params.get("source_url")
            if source_url:
                import yt_dlp
                yt_quality = params.get("yt_quality", "wav")
                update_progress(job_id, params, 10, f"Descargando audio desde YouTube ({yt_quality.upper()})...", 40)

                if yt_quality == "wav":
                    ext_final = ".wav"
                    postprocessors = [{"key": "FFmpegExtractAudio", "preferredcodec": "wav"}]
                elif yt_quality == "m4a":
                    ext_final = ".m4a"
                    postprocessors = [{"key": "FFmpegExtractAudio", "preferredcodec": "m4a", "preferredquality": "256"}]
                elif yt_quality == "mp3_128":
                    ext_final = ".mp3"
                    postprocessors = [{"key": "FFmpegExtractAudio", "preferredcodec": "mp3", "preferredquality": "128"}]
                else:
                    ext_final = ".mp3"
                    postprocessors = [{"key": "FFmpegExtractAudio", "preferredcodec": "mp3", "preferredquality": "320"}]

                ydl_opts = {
                    "format": "bestaudio/best",
                    "outtmpl": str(tmp / "yt_download.%(ext)s"),
                    "noplaylist": True,
                    "quiet": True,
                    "postprocessors": postprocessors,
                }
                with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                    info = ydl.extract_info(source_url, download=True)
                    title_clean = re.sub(r"[^\w\s-]", "", info.get("title", "youtube_track")).strip()[:60] or "youtube_track"

                raw_input = tmp / f"yt_download{ext_final}"
                storage_orig = f"{user_id}/{job_id}/{title_clean}{ext_final}"
                upload_raw_file(raw_input, storage_orig, "audio/mpeg")
                supabase.table("audio_jobs").update({
                    "original_filename": f"{title_clean}{ext_final}",
                    "original_path": storage_orig,
                }).eq("id", job_id).execute()

                # Si eligió "Solo descargar audio de YouTube", terminamos al tiro en ~5 segundos
                if module == "youtube_download":
                    duration_seconds = round(float(sf.info(str(raw_input)).duration), 2) if ext_final == ".wav" else None
                    update_progress(job_id, params, 100, "Descarga completada", 0)
                    supabase.table("audio_jobs").update({
                        "status": "completed",
                        "duration_seconds": duration_seconds,
                        "output_files": {f"youtube_{yt_quality}": storage_orig},
                        "parameters": params,
                    }).eq("id", job_id).execute()
                    print(f"✅ Descarga YouTube {job_id} lista!")
                    return
            else:
                update_progress(job_id, params, 12, "Descargando pista desde estudio...", 40)
                file_bytes = supabase.storage.from_("audio-files").download(original_path)
                raw_input.write_bytes(file_bytes)

            update_progress(job_id, params, 20, "Analizando BPM, tonalidad y acordes...", 35)
            subprocess.run(
                [
                    "ffmpeg", "-y", "-i", str(raw_input),
                    "-vn", "-af", "volume=-1.5dB",
                    "-ar", "44100", "-ac", "2", "-c:a", "pcm_s24le",
                    str(wav_input),
                ],
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )

            duration_seconds = round(float(sf.info(str(wav_input)).duration), 2)
            y_mono, sr = librosa.load(str(wav_input), sr=22050, duration=90)
            tempo, _ = librosa.beat.beat_track(y=y_mono, sr=sr)
            bpm = round(float(np.atleast_1d(tempo)[0]), 1)
            detected_key = detect_key_major_minor(y_mono, sr)
            is_minor = "minor" in detected_key.lower()

            params["analysis"] = analyze_mix_diagnostics(wav_input, y_mono, sr)
            params["chords"] = detect_chord_progression(y_mono, sr)

            outputs = {}
            vocal_track_for_extras = wav_input

            if module == "vocal_lab" and params.get("vocal_mode") == "vocal_align":
                update_progress(job_id, params, 45, "Alineando tiempo vocal contra pista guía...", 15)
                ref_path = params.get("reference_path")
                if not ref_path:
                    raise ValueError("Debes subir una pista de Voz Guía para alinear.")
                ref_raw = tmp / "guide_raw"
                ref_wav = tmp / "guide_44k.wav"
                ref_raw.write_bytes(supabase.storage.from_("audio-files").download(ref_path))
                subprocess.run(
                    ["ffmpeg", "-y", "-i", str(ref_raw), "-vn", "-ar", "44100", "-ac", "2", "-c:a", "pcm_s24le", str(ref_wav)],
                    check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                )
                aligned_out = tmp / "vocal_aligned.wav"
                vocal_align_dtw(ref_wav, wav_input, aligned_out)
                update_progress(job_id, params, 80, "Subiendo voces alineadas...", 5)
                outputs["voz_guia"] = upload_as_flac(ref_wav, f"{user_id}/{job_id}/voz_guia.flac", tmp)
                outputs["voz_alineada"] = upload_as_flac(aligned_out, f"{user_id}/{job_id}/voz_alineada.flac", tmp)
                vocal_track_for_extras = aligned_out

            elif module == "vocal_lab" and params.get("vocal_mode") == "demo_clean":
                update_progress(job_id, params, 50, "Limpiando eco, ruido y aplicando cadena vocal...", 10)
                demo_out = tmp / "demo_vocal_pro.wav"
                filter_chain = ",".join([
                    "highpass=f=85",
                    "afftdn=nf=-26",
                    "deesser=i=0.45:m=0.5:f=0.5:s=o",
                    "equalizer=f=320:t=q:w=1.5:g=-2.5",
                    "equalizer=f=3800:t=q:w=1.2:g=3.0",
                    "equalizer=f=10000:t=q:w=1.0:g=2.0",
                    "acompressor=threshold=-18dB:ratio=3.5:attack=8:release=90",
                    "loudnorm=I=-14:TP=-1.0:LRA=11",
                ])
                subprocess.run(
                    ["ffmpeg", "-y", "-i", str(wav_input), "-af", filter_chain, "-c:a", "pcm_s24le", str(demo_out)],
                    check=True,
                )
                update_progress(job_id, params, 82, "Exportando toma limpia...", 5)
                outputs["original_dry"] = upload_as_flac(wav_input, f"{user_id}/{job_id}/original_dry.flac", tmp)
                outputs["demo_vocal_pro"] = upload_as_flac(demo_out, f"{user_id}/{job_id}/demo_vocal_pro.flac", tmp)
                vocal_track_for_extras = demo_out

            elif module == "vocal_lab" and params.get("vocal_mode") == "lead_backing":
                update_progress(job_id, params, 35, "Aislando voces de la instrumental...", 35)
                sep_dir = tmp / "lead_backing"
                sep_dir.mkdir(exist_ok=True)
                subprocess.run(
                    ["demucs", "-d", DEVICE, "-n", "htdemucs", "--overlap", "0.1", "--shifts", "0", "-j", "4", "--two-stems=vocals", "-o", str(sep_dir), str(wav_input)],
                    check=True,
                )
                vocals_wav = sep_dir / "htdemucs" / "input_44k" / "vocals.wav"
                inst_wav = sep_dir / "htdemucs" / "input_44k" / "no_vocals.wav"

                update_progress(job_id, params, 65, "Separando Voz Principal (Lead) vs Coros (Backing)...", 20)
                kara_files = run_audio_separator_model(vocals_wav, sep_dir, "UVR_MDXNET_KARA_2.onnx")
                for kf in kara_files:
                    label = "coros_backing" if "Instrumental" in kf.name else "voz_principal_lead"
                    outputs[label] = upload_as_flac(kf, f"{user_id}/{job_id}/{label}.flac", tmp)
                outputs["no_vocals"] = upload_as_flac(inst_wav, f"{user_id}/{job_id}/no_vocals.flac", tmp)
                vocal_track_for_extras = vocals_wav

            elif module in ["studio_stems", "vocal_lab"]:
                out_dir = tmp / "separated"
                out_dir.mkdir(exist_ok=True)

                semitones = float(params.get("semitones", 0))
                tempo_rate = float(params.get("tempo_rate", 1.0))

                if module == "vocal_lab" and params.get("use_bs_roformer", False):
                    update_progress(job_id, params, 35, "Separando voz con BS-Roformer Ultra Pro...", 40)
                    roformer_files = run_audio_separator_model(
                        wav_input, out_dir, "model_bs_roformer_ep_317_sdr_12.9755.ckpt"
                    )
                    stem_paths = {}
                    for rf in roformer_files:
                        sname = "vocals" if "Vocals" in rf.name else "no_vocals"
                        stem_paths[sname] = rf
                else:
                    if module == "vocal_lab":
                        model_name = "htdemucs"
                        update_progress(job_id, params, 35, "Separando voz e instrumental (modo rápido M1)...", 30)
                    else:
                        stem_mode = params.get("stem_mode", "4_stems")
                        model_name = "htdemucs" if stem_mode == "4_stems" else "htdemucs_6s"
                        update_progress(job_id, params, 35, f"Separando pistas ({'4 Stems' if stem_mode == '4_stems' else '6 Stems'})...", 35)

                    demucs_cmd = [
                        "demucs", "-d", DEVICE, "-n", model_name,
                        "--overlap", "0.1", "--shifts", "0", "-j", "4", "--clip-mode", "rescale",
                        "-o", str(out_dir),
                    ]
                    if module == "vocal_lab":
                        demucs_cmd.append("--two-stems=vocals")
                    demucs_cmd.append(str(wav_input))
                    subprocess.run(demucs_cmd, check=True)

                    model_folder = out_dir / model_name / "input_44k"
                    stem_paths = {sf_path.stem: sf_path for sf_path in model_folder.glob("*.wav")}

                update_progress(job_id, params, 68, "Aplicando tono/tempo y exportando pistas FLAC...", 15)
                vocals_path_for_harmonies = None
                inst_path_for_click = None
                drums_path_for_split = None

                for stem_name, stem_file in stem_paths.items():
                    final_stem = stem_file

                    if semitones != 0 or tempo_rate != 1.0:
                        data, file_sr = sf.read(str(stem_file))
                        if tempo_rate != 1.0:
                            data = pyrb.time_stretch(data, file_sr, tempo_rate)
                        if semitones != 0:
                            data = pyrb.pitch_shift(data, file_sr, semitones)
                        shifted_path = tmp / f"{stem_name}_shifted.wav"
                        sf.write(str(shifted_path), data, file_sr, subtype="PCM_24")
                        final_stem = shifted_path

                    if stem_name == "vocals":
                        vocals_path_for_harmonies = final_stem
                        vocal_track_for_extras = final_stem
                    if stem_name == "drums":
                        drums_path_for_split = final_stem

                    if (
                        stem_name == "no_vocals"
                        and params.get("protect_sub_bass", True)
                        and semitones == 0
                        and tempo_rate == 1.0
                    ):
                        bass_safe_path = tmp / "karaoke_bass_safe.wav"
                        filter_complex = (
                            "[0:a]lowpass=f=120[sub];"
                            "[1:a]highpass=f=120[highs];"
                            "[sub][highs]amix=inputs=2:normalize=0[out]"
                        )
                        subprocess.run(
                            [
                                "ffmpeg", "-y", "-i", str(wav_input), "-i", str(final_stem),
                                "-filter_complex", filter_complex, "-map", "[out]",
                                "-c:a", "pcm_s24le", str(bass_safe_path),
                            ],
                            check=True,
                        )
                        final_stem = bass_safe_path

                    if stem_name == "no_vocals":
                        inst_path_for_click = final_stem

                    outputs[stem_name] = upload_as_flac(
                        final_stem, f"{user_id}/{job_id}/{stem_name}.flac", tmp
                    )

                if module == "studio_stems" and params.get("split_drums", False) and drums_path_for_split:
                    update_progress(job_id, params, 78, "Dividiendo batería en Bombo, Caja y Platillos...", 15)
                    drum_dir = tmp / "drum_parts"
                    drum_dir.mkdir(exist_ok=True)
                    drum_files = run_audio_separator_model(drums_path_for_split, drum_dir, "MDX23C-DrumSep-aufr33-jarredou.ckpt")
                    for df in drum_files:
                        part_name = f"drum_{df.stem.split('_')[-1].lower()}"
                        outputs[part_name] = upload_as_flac(df, f"{user_id}/{job_id}/{part_name}.flac", tmp)

                if (
                    module == "vocal_lab"
                    and params.get("vocal_mode") == "harmonies"
                    and vocals_path_for_harmonies is not None
                ):
                    update_progress(job_id, params, 80, "Generando armonías y coros...", 10)
                    selected_harmonies = params.get("harmonies", ["3ra_arriba", "5ta_arriba"])
                    interval_map = {
                        "2da_arriba": 2,
                        "3ra_arriba": 3 if is_minor else 4,
                        "3ra_abajo": -4 if is_minor else -3,
                        "5ta_arriba": 7,
                        "5ta_abajo": -5,
                        "octava_arriba": 12,
                        "octava_abajo": -12,
                    }
                    vox_data, vox_sr = sf.read(str(vocals_path_for_harmonies))
                    for h_name in selected_harmonies:
                        shift = interval_map.get(h_name)
                        if shift is None:
                            continue
                        h_data = pyrb.pitch_shift(vox_data, vox_sr, shift)
                        h_wav = tmp / f"armonia_{h_name}.wav"
                        sf.write(str(h_wav), h_data, vox_sr, subtype="PCM_24")
                        outputs[f"armonia_{h_name}"] = upload_as_flac(
                            h_wav, f"{user_id}/{job_id}/armonia_{h_name}.flac", tmp
                        )

                if params.get("export_lr_click", False):
                    lr_wav = tmp / "show_live_LR_click.wav"
                    generate_lr_click_track(inst_path_for_click or wav_input, lr_wav, bpm * tempo_rate)
                    outputs["show_live_LR_click"] = upload_as_flac(
                        lr_wav, f"{user_id}/{job_id}/show_live_LR_click.flac", tmp
                    )

                if params.get("extend_loop", False):
                    loop_src = inst_path_for_click or wav_input
                    loop_out = tmp / "loop_extended_x2.wav"
                    subprocess.run(
                        [
                            "ffmpeg", "-y", "-i", str(loop_src), "-i", str(loop_src),
                            "-filter_complex", "acrossfade=d=0.15:c1=tri:c2=tri",
                            "-c:a", "pcm_s24le", str(loop_out),
                        ],
                        check=True,
                    )
                    outputs["loop_extended_x2"] = upload_as_flac(
                        loop_out, f"{user_id}/{job_id}/loop_extended_x2.flac", tmp
                    )

            elif module == "post_prod":
                update_progress(job_id, params, 55, "Limpiando ruido, eco y nivelando diálogo...", 10)
                denoise_level = params.get("denoise_level", "medium")
                nf_map = {"light": -20, "medium": -26, "strong": -34}
                nf_val = nf_map.get(denoise_level, -26)

                filters = [
                    "highpass=f=100" if params.get("wind_filter", True) else "highpass=f=70",
                    f"afftdn=nf={nf_val}",
                ]
                if params.get("dereverb", True):
                    filters.append("equalizer=f=350:t=q:w=1.4:g=-2.5")
                if params.get("vocal_presence", True):
                    filters.append("equalizer=f=3500:t=q:w=1.2:g=2.5")
                if params.get("compress", True):
                    filters.append("acompressor=threshold=-18dB:ratio=3:attack=10:release=100")
                if params.get("auto_cut_silence", False):
                    filters.append("silenceremove=stop_periods=-1:stop_duration=0.6:stop_threshold=-38dB")

                filters.append("loudnorm=I=-16:TP=-1.5:LRA=11")
                clean_out = tmp / "clean_wet.wav"

                subprocess.run(
                    ["ffmpeg", "-y", "-i", str(wav_input), "-af", ",".join(filters), "-c:a", "pcm_s24le", str(clean_out)],
                    check=True,
                )

                outputs["original_dry"] = upload_as_flac(wav_input, f"{user_id}/{job_id}/original_dry.flac", tmp)
                outputs["clean_wet"] = upload_as_flac(clean_out, f"{user_id}/{job_id}/clean_wet.flac", tmp)
                vocal_track_for_extras = clean_out

            elif module == "master_broadcast":
                master_mode = params.get("master_mode", "lufs")
                update_progress(job_id, params, 55, "Masterizando y nivelando sonoridad...", 10)

                if master_mode == "matchering":
                    ref_path = params.get("reference_path")
                    if not ref_path:
                        raise ValueError("Debes subir una canción comercial de referencia.")
                    ref_raw = tmp / "ref_raw"
                    ref_wav = tmp / "ref_44k.wav"
                    ref_raw.write_bytes(supabase.storage.from_("audio-files").download(ref_path))
                    subprocess.run(
                        ["ffmpeg", "-y", "-i", str(ref_raw), "-vn", "-ar", "44100", "-ac", "2", "-c:a", "pcm_s24le", str(ref_wav)],
                        check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                    )
                    matched_out = tmp / "master_match_eq.wav"
                    mg.process(
                        target=str(wav_input),
                        reference=str(ref_wav),
                        results=[mg.pcm24(str(matched_out))],
                    )
                    outputs["original_dry"] = upload_as_flac(wav_input, f"{user_id}/{job_id}/original_dry.flac", tmp)
                    outputs["clean_wet"] = upload_as_flac(matched_out, f"{user_id}/{job_id}/master_match_eq.flac", tmp)

                elif master_mode == "setlist":
                    target_lufs = float(params.get("target_lufs", -14))
                    all_paths = [original_path] + list(params.get("extra_paths", []))
                    for idx, spath in enumerate(all_paths, start=1):
                        raw_p = tmp / f"setlist_raw_{idx}"
                        out_p = tmp / f"setlist_{idx:02d}.wav"
                        raw_p.write_bytes(supabase.storage.from_("audio-files").download(spath))
                        af_setlist = (
                            "silenceremove=start_periods=1:start_threshold=-45dB,"
                            "areverse,silenceremove=start_periods=1:start_threshold=-45dB,areverse,"
                            f"loudnorm=I={target_lufs}:TP=-1.0:LRA=11"
                        )
                        subprocess.run(
                            ["ffmpeg", "-y", "-i", str(raw_p), "-vn", "-af", af_setlist, "-ar", "44100", "-ac", "2", "-c:a", "pcm_s24le", str(out_p)],
                            check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                        )
                        outputs[f"setlist_{idx:02d}"] = upload_as_flac(
                            out_p, f"{user_id}/{job_id}/setlist_{idx:02d}.flac", tmp
                        )

                else:
                    target_lufs = float(params.get("target_lufs", -14))
                    true_peak = float(params.get("true_peak", -1.0))
                    master_out = tmp / "master_lufs.wav"
                    subprocess.run(
                        [
                            "ffmpeg", "-y", "-i", str(wav_input),
                            "-af", f"loudnorm=I={target_lufs}:TP={true_peak}:LRA=11",
                            "-c:a", "pcm_s24le", str(master_out),
                        ],
                        check=True,
                    )
                    outputs["master"] = upload_as_flac(
                        master_out, f"{user_id}/{job_id}/master_{int(target_lufs)}LUFS.flac", tmp
                    )

            if params.get("detect_vocal_range", False):
                update_progress(job_id, params, 86, "Calculando rango vocal...", 8)
                v_range = detect_vocal_range(vocal_track_for_extras)
                if v_range:
                    params["vocal_range"] = v_range

            if params.get("export_midi", False):
                update_progress(job_id, params, 90, "Extrayendo notas MIDI...", 6)
                midi_path = tmp / "melodia.mid"
                audio_to_midi(vocal_track_for_extras, midi_path)
                outputs["archivo_midi"] = upload_raw_file(
                    midi_path, f"{user_id}/{job_id}/melodia.mid", "audio/midi"
                )

            if params.get("transcribe_lyrics", False):
                update_progress(job_id, params, 94, "Transcribiendo letra con Whisper...", 5)
                srt_path = tmp / "subtitulos.srt"
                lyrics_data = transcribe_lyrics_whisper(vocal_track_for_extras, srt_path)
                params["lyrics"] = lyrics_data
                outputs["subtitulos_srt"] = upload_raw_file(
                    srt_path, f"{user_id}/{job_id}/subtitulos.srt", "text/plain"
                )

            update_progress(job_id, params, 100, "Finalizado", 0)
            supabase.table("audio_jobs").update({
                "status": "completed",
                "duration_seconds": duration_seconds,
                "detected_bpm": bpm,
                "detected_key": detected_key,
                "output_files": outputs,
                "parameters": params,
            }).eq("id", job_id).execute()

            print(f"✅ Job {job_id} completado!")

    except Exception as e:
        print(f"❌ Error en job {job_id}: {e}")
        supabase.table("audio_jobs").update({
            "status": "failed",
            "error_message": str(e),
        }).eq("id", job_id).execute()


@app.post("/process")
async def receive_job(payload: dict, background_tasks: BackgroundTasks):
    background_tasks.add_task(execute_job, payload)
    return {"accepted": True, "device": DEVICE}


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=8001)