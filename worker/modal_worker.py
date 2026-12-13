import modal
import subprocess
import os
import re
import json
import tempfile
from pathlib import Path

audio_image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ffmpeg", "libsndfile1", "rubberband-cli", "git")
    .pip_install(
        "torch",
        "torchaudio",
        "demucs",
        "librosa",
        "pyrubberband",
        "soundfile",
        "numpy",
        "faster-whisper",
        "matchering",
        "pretty_midi",
        "fastapi[standard]",
        "supabase",
    )
)

app = modal.App("auralis-studio-worker", image=audio_image)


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
    """Detecta nota más grave y más aguda de una pista vocal y sugiere transporte."""
    import librosa
    import numpy as np

    y, sr = librosa.load(str(wav_path), sr=22050, duration=60)
    f0, voiced_flag, _ = librosa.pyin(y, fmin=librosa.note_to_hz("C2"), fmax=librosa.note_to_hz("C6"), sr=sr)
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
    """Convierte melodía / bajo / voz a archivo .mid usando librosa.pyin + pretty_midi."""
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
    """Transcribe letra/diálogo con Faster-Whisper (CPU int8) y genera .srt + timestamps."""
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
    """Alinea temporalmente una toma vocal secundaria contra la voz guía usando DTW."""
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

    # Mapear cada muestra de la guía al índice correspondiente del target
    target_full, sr_full = sf.read(str(target_wav))
    guide_full, _ = sf.read(str(guide_wav))
    if target_full.ndim == 1:
        target_full = np.column_stack([target_full, target_full])

    guide_len = len(guide_full)
    t_frames = wp[:, 1] * (hop / sr) * sr_full
    g_frames = wp[:, 0] * (hop / sr) * sr_full

    g_grid = np.arange(guide_len)
    mapped_idx = np.interp(g_grid, g_frames, t_frames)
    mapped_idx = np.clip(mapped_idx, 0, len(target_full) - 1)

    aligned = np.zeros((guide_len, 2), dtype=np.float32)
    for ch in range(2):
        aligned[:, ch] = np.interp(mapped_idx, np.arange(len(target_full)), target_full[:, ch])

    sf.write(str(out_wav), aligned, sr_full, subtype="PCM_24")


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


def upload_as_flac(supabase, wav_path: Path, storage_dest: str, tmp: Path) -> str:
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


def upload_raw_file(supabase, file_path: Path, storage_dest: str, content_type: str) -> str:
    supabase.storage.from_("audio-files").upload(
        storage_dest,
        file_path.read_bytes(),
        {"content-type": content_type, "x-upsert": "true"},
    )
    return storage_dest


@app.function(
    cpu=4.0,  # Cambiar a gpu="T4" en Sprint 3
    timeout=600,
    secrets=[modal.Secret.from_name("supabase-secrets")],
)
@modal.fastapi_endpoint(method="POST")
def process_audio_job(payload: dict):
    from supabase import create_client
    import librosa
    import numpy as np
    import soundfile as sf
    import pyrubberband as pyrb
    import matchering as mg

    supabase = create_client(
        os.environ["SUPABASE_URL"],
        os.environ["SUPABASE_SERVICE_KEY"],
    )

    job_id = payload["job_id"]
    user_id = payload["user_id"]
    original_path = payload["original_path"]
    module = payload["module"]
    params = dict(payload.get("parameters", {}))

    supabase.table("audio_jobs").update({"status": "processing"}).eq("id", job_id).execute()

    try:
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            raw_input = tmp / Path(original_path).name
            wav_input = tmp / "input_44k.wav"

            # 1. Descargar audio o video principal
            file_bytes = supabase.storage.from_("audio-files").download(original_path)
            raw_input.write_bytes(file_bytes)

            # 2. Normalizar a 44.1kHz / 24-bit con -1.5 dB de headroom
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

            # 3. Duración, BPM, Key, Acordes y Diagnóstico Técnico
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

            # 4A. VOCAL LAB: Modo Vocal Align (DTW entre toma secundaria y voz guía)
            if module == "vocal_lab" and params.get("vocal_mode") == "vocal_align":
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
                outputs["voz_guia"] = upload_as_flac(supabase, ref_wav, f"{user_id}/{job_id}/voz_guia.flac", tmp)
                outputs["voz_alineada"] = upload_as_flac(supabase, aligned_out, f"{user_id}/{job_id}/voz_alineada.flac", tmp)
                vocal_track_for_extras = aligned_out

            # 4B. VOCAL LAB: Modo Demo Vocal (Toma de Celular)
            elif module == "vocal_lab" and params.get("vocal_mode") == "demo_clean":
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
                outputs["original_dry"] = upload_as_flac(supabase, wav_input, f"{user_id}/{job_id}/original_dry.flac", tmp)
                outputs["demo_vocal_pro"] = upload_as_flac(supabase, demo_out, f"{user_id}/{job_id}/demo_vocal_pro.flac", tmp)
                vocal_track_for_extras = demo_out

            # 4C. VOCAL LAB (Acapella/Karaoke + Armonías) y ESTUDIO & PROD (4/6 Stems)
            elif module in ["studio_stems", "vocal_lab"]:
                out_dir = tmp / "separated"
                if module == "vocal_lab":
                    model_name = "htdemucs_ft"
                else:
                    stem_mode = params.get("stem_mode", "4_stems")
                    model_name = "htdemucs_ft" if stem_mode == "4_stems" else "htdemucs_6s"

                demucs_cmd = [
                    "demucs", "-n", model_name,
                    "--overlap", "0.5", "--clip-mode", "rescale", "--float32",
                    "-o", str(out_dir),
                ]
                if module == "vocal_lab":
                    demucs_cmd.append("--two-stems=vocals")
                demucs_cmd.append(str(wav_input))

                subprocess.run(demucs_cmd, check=True)
                model_folder = out_dir / model_name / "input_44k"

                semitones = float(params.get("semitones", 0))
                tempo_rate = float(params.get("tempo_rate", 1.0))

                vocals_path_for_harmonies = None
                inst_path_for_click = None

                for stem_file in model_folder.glob("*.wav"):
                    stem_name = stem_file.stem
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
                        supabase, final_stem, f"{user_id}/{job_id}/{stem_name}.flac", tmp
                    )

                # ARMONÍAS Y COROS (2da, 3ra, 5ta, Octava)
                if (
                    module == "vocal_lab"
                    and params.get("vocal_mode") == "harmonies"
                    and vocals_path_for_harmonies is not None
                ):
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
                            supabase, h_wav, f"{user_id}/{job_id}/armonia_{h_name}.flac", tmp
                        )

                # SHOW EN VIVO: Pista L/R Split
                if params.get("export_lr_click", False):
                    lr_wav = tmp / "show_live_LR_click.wav"
                    generate_lr_click_track(inst_path_for_click or wav_input, lr_wav, bpm * tempo_rate)
                    outputs["show_live_LR_click"] = upload_as_flac(
                        supabase, lr_wav, f"{user_id}/{job_id}/show_live_LR_click.flac", tmp
                    )

                # EXTENSIÓN DE LOOP (x2 con crossfade suave de 0.15s)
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
                        supabase, loop_out, f"{user_id}/{job_id}/loop_extended_x2.flac", tmp
                    )

            # 4D. POSTPRODUCCIÓN & RODAJES (Viento, Calle, Eco + Auto-Cut + Dry/Wet)
            elif module == "post_prod":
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

                outputs["original_dry"] = upload_as_flac(supabase, wav_input, f"{user_id}/{job_id}/original_dry.flac", tmp)
                outputs["clean_wet"] = upload_as_flac(supabase, clean_out, f"{user_id}/{job_id}/clean_wet.flac", tmp)
                vocal_track_for_extras = clean_out

            # 4E. MASTER & BROADCAST (LUFS, Match EQ por Referencia, o Preparador de Setlist)
            elif module == "master_broadcast":
                master_mode = params.get("master_mode", "lufs")

                if master_mode == "matchering":
                    ref_path = params.get("reference_path")
                    if not ref_path:
                        raise ValueError("Debes subir una canción comercial de referencia para Match EQ.")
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
                    outputs["original_dry"] = upload_as_flac(supabase, wav_input, f"{user_id}/{job_id}/original_dry.flac", tmp)
                    outputs["clean_wet"] = upload_as_flac(supabase, matched_out, f"{user_id}/{job_id}/master_match_eq.flac", tmp)

                elif master_mode == "setlist":
                    target_lufs = float(params.get("target_lufs", -14))
                    all_paths = [original_path] + list(params.get("extra_paths", []))
                    for idx, spath in enumerate(all_paths, start=1):
                        raw_p = tmp / f"setlist_raw_{idx}"
                        out_p = tmp / f"setlist_{idx:02d}.wav"
                        raw_p.write_bytes(supabase.storage.from_("audio-files").download(spath))
                        # Recorta silencios al inicio/fin y nivela a LUFS uniforme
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
                            supabase, out_p, f"{user_id}/{job_id}/setlist_{idx:02d}.flac", tmp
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
                        supabase, master_out, f"{user_id}/{job_id}/master_{int(target_lufs)}LUFS.flac", tmp
                    )

            # 5. EXTRAS SPRINT 2 (Opcionales según checkboxes)
            if params.get("detect_vocal_range", False):
                v_range = detect_vocal_range(vocal_track_for_extras)
                if v_range:
                    params["vocal_range"] = v_range

            if params.get("export_midi", False):
                midi_path = tmp / "melodia.mid"
                audio_to_midi(vocal_track_for_extras, midi_path)
                outputs["archivo_midi"] = upload_raw_file(
                    supabase, midi_path, f"{user_id}/{job_id}/melodia.mid", "audio/midi"
                )

            if params.get("transcribe_lyrics", False):
                srt_path = tmp / "subtitulos.srt"
                lyrics_data = transcribe_lyrics_whisper(vocal_track_for_extras, srt_path)
                params["lyrics"] = lyrics_data
                outputs["subtitulos_srt"] = upload_raw_file(
                    supabase, srt_path, f"{user_id}/{job_id}/subtitulos.srt", "text/plain"
                )

            # 6. Guardar resultados en Supabase
            supabase.table("audio_jobs").update({
                "status": "completed",
                "duration_seconds": duration_seconds,
                "detected_bpm": bpm,
                "detected_key": detected_key,
                "output_files": outputs,
                "parameters": params,
            }).eq("id", job_id).execute()

            # 7. Descontar minutos usados (si no es founder/admin/studio)
            prof_res = supabase.table("profiles").select("role, credits_minutes").eq("id", user_id).execute()
            if prof_res.data:
                role = (prof_res.data[0].get("role") or "free").lower()
                current_credits = prof_res.data[0].get("credits_minutes")
                if role not in ("founder", "admin", "studio") and current_credits is not None:
                    used_minutes = max(1, round(duration_seconds / 60))
                    new_credits = max(0, current_credits - used_minutes)
                    supabase.table("profiles").update({"credits_minutes": new_credits}).eq("id", user_id).execute()

            return {
                "status": "completed",
                "duration_seconds": duration_seconds,
                "bpm": bpm,
                "key": detected_key,
                "outputs": outputs,
            }

    except Exception as e:
        supabase.table("audio_jobs").update({
            "status": "failed",
            "error_message": str(e),
        }).eq("id", job_id).execute()
        return {"status": "failed", "error": str(e)}