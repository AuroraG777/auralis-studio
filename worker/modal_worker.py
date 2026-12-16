import os
import shutil
import subprocess
import tempfile
import traceback
from pathlib import Path
import modal

app = modal.App("auralis-studio-worker")

image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ffmpeg", "curl", "unzip", "rubberband-cli")
    .run_commands("curl -fsSL https://deno.land/install.sh | DENO_INSTALL=/usr/local sh")
    .pip_install(
        "audio-separator[gpu]",
        "supabase",
        "yt-dlp[default]",
    )
)

volume = modal.Volume.from_name("auralis-models-cache", create_if_missing=True)



def _apply_pitch_and_tempo(src_path: Path, dst_path: Path, semitones: float, tempo_rate: float) -> Path:
    semitones = float(semitones or 0)
    tempo_rate = float(tempo_rate or 1.0)
    if abs(semitones) < 1e-6 and abs(tempo_rate - 1.0) < 1e-6:
        return src_path

    name_l = src_path.name.lower()
    is_drums = any(k in name_l for k in ("drum", "kick", "snare", "cymbal", "perc"))
    is_vocal = any(k in name_l for k in ("vocal", "lead", "backing", "coro", "voice"))

    # No cambiar pitch a la bateria (solo tempo si aplica)
    effective_semitones = 0.0 if is_drums else semitones
    if abs(effective_semitones) < 1e-6 and abs(tempo_rate - 1.0) < 1e-6:
        return src_path

    time_ratio = 1.0 / max(0.25, min(4.0, tempo_rate))
    in_wav = dst_path.with_suffix(".in.wav")
    out_wav = dst_path.with_suffix(".out.wav")

    def _build_rb_cmd(use_r3: bool) -> list[str]:
        c = ["rubberband", "-q"]
        if use_r3:
            c.append("-3")
        if is_vocal:
            c.append("--formant")
        if abs(effective_semitones) >= 1e-6:
            c += ["-p", str(effective_semitones)]
        if abs(time_ratio - 1.0) >= 1e-6:
            c += ["-t", str(time_ratio)]
        c += [str(in_wav), str(out_wav)]
        return c

    try:
        # 1. Convertir a WAV limpio para rubberband
        subprocess.run(
            ["ffmpeg", "-y", "-i", str(src_path), "-acodec", "pcm_s24le", str(in_wav)],
            check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE
        )
        # 2. Aplicar pitch/tempo con rubberband (R3 primero, fallback a R2)
        try:
            subprocess.run(_build_rb_cmd(True), check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
            engine = "R3"
        except subprocess.CalledProcessError:
            subprocess.run(_build_rb_cmd(False), check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
            engine = "R2"

        # 3. Convertir resultado WAV al formato destino (.flac)
        subprocess.run(
            ["ffmpeg", "-y", "-i", str(out_wav), str(dst_path)],
            check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE
        )
        print(f"🎵 rubberband ({engine}) OK en {src_path.name}: {effective_semitones}st, {tempo_rate}x")
        return dst_path if dst_path.exists() else src_path
    except Exception as exc:
        print(f"⚠️ rubberband falló en {src_path.name}: {exc}")
        return src_path
    finally:
        for tmp_f in (in_wav, out_wav):
            if tmp_f.exists():
                tmp_f.unlink(missing_ok=True)

def _process_single_job(job: dict, supabase):
    import yt_dlp
    from audio_separator.separator import Separator

    BUCKET = "audio-files"
    job_id = job["id"]
    user_id = job["user_id"]
    module = job.get("module", "studio_stems")
    params = job.get("parameters") or {}
    original_path = job.get("original_path", "")

    def update_job(fields: dict):
        supabase.table("audio_jobs").update(fields).eq("id", job_id).execute()

    def upload_file(local_path: Path, storage_path: str, content_type: str = "audio/flac"):
        semitones_val = float(params.get("semitones") or 0)
        tempo_val = float(params.get("tempo_rate") or 1.0)
        file_to_upload = local_path
        if abs(semitones_val) > 1e-6 or abs(tempo_val - 1.0) > 1e-6:
            shifted_dir = tmp / "shifted"
            shifted_dir.mkdir(exist_ok=True)
            stem_tag = Path(storage_path).stem
            dst_stem = shifted_dir / f"{stem_tag}_shifted{local_path.suffix}"
            file_to_upload = _apply_pitch_and_tempo(local_path, dst_stem, semitones_val, tempo_val)
        with open(file_to_upload, "rb") as f:
            supabase.storage.from_(BUCKET).upload(
                path=storage_path,
                file=f,
                file_options={"content-type": content_type, "upsert": "true"},
            )

    tmp = Path(tempfile.mkdtemp(prefix=f"auralis_{job_id}_"))
    try:
        update_job({"status": "processing"})

        yt_url = params.get("source_url") or params.get("youtube_url")
        if original_path == "youtube_pending" or yt_url:
            raw_q = str(params.get("yt_quality") or params.get("output_format") or "mp3").lower()
            if "wav" in raw_q:
                out_fmt, quality = "wav", "0"
            elif "flac" in raw_q:
                out_fmt, quality = "flac", "0"
            elif "m4a" in raw_q:
                out_fmt, quality = "m4a", "256"
            else:
                out_fmt = "mp3"
                quality = "192" if "192" in raw_q else ("128" if "128" in raw_q else "320")

            ydl_opts = {
                "format": "bestaudio/best",
                "outtmpl": str(tmp / "yt_download.%(ext)s"),
                "noplaylist": True,
                "concurrent_fragment_downloads": 4,
                "remote_components": ["ejs:github"],
                "quiet": True,
                "postprocessors": [{
                    "key": "FFmpegExtractAudio",
                    "preferredcodec": out_fmt,
                    "preferredquality": quality,
                }],
            }
            try:
                c_data = supabase.storage.from_(BUCKET).download("system/youtube_cookies.txt")
                if c_data:
                    c_path = tmp / "cookies.txt"
                    c_path.write_bytes(c_data)
                    ydl_opts["cookiefile"] = str(c_path)
            except Exception:
                pass

            with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                info = ydl.extract_info(yt_url, download=True)
                yt_title = info.get("title", "youtube_audio")

            downloaded = [p for p in tmp.iterdir() if p.is_file() and p.name != "cookies.txt"]
            if not downloaded:
                raise RuntimeError("yt-dlp no generó ningún archivo de audio.")
            input_file = downloaded[0]

            orig_storage = f"{user_id}/{job_id}/original_{input_file.name}"
            upload_file(input_file, orig_storage, f"audio/{input_file.suffix.lstrip('.')}")
            update_job({"original_path": orig_storage, "title": yt_title})

            if params.get("download_only") or module in ("youtube_download", "youtube", "yt_downloader"):
                out_storage = f"{user_id}/{job_id}/{input_file.name}"
                upload_file(input_file, out_storage, f"audio/{input_file.suffix.lstrip('.')}")
                update_job({"status": "completed", "output_files": {"audio": out_storage}})
                print(f"✅ YouTube {job_id} listo (solo descarga): {yt_title}")
                return
        else:
            input_file = tmp / Path(original_path).name
            data = supabase.storage.from_(BUCKET).download(original_path)
            input_file.write_bytes(data)

        out_dir = tmp / "separated"
        out_dir.mkdir(exist_ok=True)
        sep = Separator(
            output_dir=str(out_dir),
            output_format="FLAC",
            model_file_dir="/models",
            normalization_threshold=0.9,
            use_autocast=True,
            mdxc_params={"overlap": 4, "batch_size": 4},
        )
        output_files = {}

        if module in ("vocal_lab", "lead_backing"):
            sep.load_model(model_filename="model_bs_roformer_ep_317_sdr_12.9755.ckpt")
            vocal_files = sep.separate(str(input_file))

            vocals_path, inst_path = None, None
            for f in vocal_files:
                fp = Path(f) if Path(f).is_absolute() else out_dir / f
                if "(Vocals)" in fp.name:
                    vocals_path = fp
                elif "(Instrumental)" in fp.name:
                    inst_path = fp

            if not vocals_path:
                raise RuntimeError("No se pudo extraer la pista vocal base.")

            sep.load_model(model_filename="mel_band_roformer_karaoke_aufr33_viperx_sdr_10.1956.ckpt")
            lb_files = sep.separate(str(vocals_path))

            for f in lb_files:
                fp = Path(f) if Path(f).is_absolute() else out_dir / f
                low = fp.name.lower()
                if "(instrumental)" in low:
                    st = f"{user_id}/{job_id}/backing_vocals.flac"
                    upload_file(fp, st)
                    output_files["backing_vocals"] = st
                elif "(vocals)" in low:
                    st = f"{user_id}/{job_id}/lead_vocals.flac"
                    upload_file(fp, st)
                    output_files["lead_vocals"] = st

            if inst_path and inst_path.exists():
                st = f"{user_id}/{job_id}/instrumental.flac"
                upload_file(inst_path, st)
                output_files["instrumental"] = st
        else:
            stem_mode = str(params.get("stem_mode") or "").lower()
            split_brass = bool(params.get("split_brass"))
            split_strings = bool(params.get("split_strings"))
            is_six = (stem_mode == "6_stems" or "6" in stem_mode) and not (split_brass or split_strings)

            # Etapa 1 (4 y 6 stems): Aislar voz e instrumental con BS-Roformer (máxima pureza vocal)
            sep_vocal = Separator(
                output_dir=str(out_dir),
                output_format="FLAC",
                model_file_dir="/models",
                normalization_threshold=0.9,
                use_autocast=True,
                mdxc_params={"overlap": 4, "batch_size": 4},
            )
            sep_vocal.load_model(model_filename="model_bs_roformer_ep_317_sdr_12.9755.ckpt")
            stage1_files = sep_vocal.separate(str(input_file))

            clean_vocals, clean_inst = None, None
            for f in stage1_files:
                fp = Path(f) if Path(f).is_absolute() else out_dir / f
                if "(Vocals)" in fp.name:
                    clean_vocals = fp
                elif "(Instrumental)" in fp.name:
                    clean_inst = fp

            if clean_vocals and clean_vocals.exists():
                st = f"{user_id}/{job_id}/vocals.flac"
                upload_file(clean_vocals, st)
                output_files["vocals"] = st

            # Etapa 2: Separar instrumentos sobre el instrumental sin voz (shifts=4, overlap=0.5)
            target_audio = str(clean_inst) if (clean_inst and clean_inst.exists()) else str(input_file)
            sep_inst = Separator(
                output_dir=str(out_dir),
                output_format="FLAC",
                model_file_dir="/models",
                normalization_threshold=0.9,
                demucs_params={"shifts": 2, "overlap": 0.25},
            )
            if is_six:
                sep_inst.load_model(model_filename="htdemucs_6s.yaml")
                stem_keys = ("drums", "bass", "guitar", "piano", "other")
            else:
                sep_inst.load_model(model_filename="htdemucs_ft.yaml")
                stem_keys = ("drums", "bass", "other")

            files = sep_inst.separate(target_audio)
            other_fp = None
            for f in files:
                fp = Path(f) if Path(f).is_absolute() else out_dir / f
                low = fp.name.lower()
                for key in stem_keys:
                    if f"({key})" in low:
                        if key == "other":
                            other_fp = fp
                        st = f"{user_id}/{job_id}/{key}.flac"
                        upload_file(fp, st)
                        output_files[key] = st

            if (split_brass or split_strings) and other_fp and other_fp.exists():
                try:
                    if split_brass and split_strings:
                        brass_out = out_dir / "extracted_brass.flac"
                        strings_out = out_dir / "extracted_strings.flac"
                        rem_out = out_dir / "extracted_other.flac"
                        subprocess.run([
                            "ffmpeg", "-y", "-i", str(other_fp),
                            "-af", "highpass=f=650,lowpass=f=5600,pan=stereo|c0=0.72*c0+0.28*c1|c1=0.72*c1+0.28*c0,equalizer=f=2000:t=q:w=1.1:g=2.5,acompressor=threshold=-22dB:ratio=2.2:attack=8:release=90",
                            str(brass_out)
                        ], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
                        subprocess.run([
                            "ffmpeg", "-y", "-i", str(other_fp),
                            "-af", "highpass=f=240,lowpass=f=11500,stereotools=mlev=0.55:slev=1.45,equalizer=f=520:t=q:w=1.0:g=2.0,equalizer=f=4200:t=q:w=1.2:g=2.0",
                            str(strings_out)
                        ], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
                        subprocess.run([
                            "ffmpeg", "-y", "-i", str(other_fp),
                            "-af", "lowpass=f=320",
                            str(rem_out)
                        ], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
                    elif split_brass:
                        brass_out = out_dir / "extracted_brass.flac"
                        strings_out = None
                        rem_out = out_dir / "extracted_other.flac"
                        subprocess.run([
                            "ffmpeg", "-y", "-i", str(other_fp),
                            "-af", "highpass=f=420,lowpass=f=6800,pan=stereo|c0=0.68*c0+0.32*c1|c1=0.68*c1+0.32*c0,equalizer=f=1800:t=q:w=1.1:g=2.5,acompressor=threshold=-22dB:ratio=2.2:attack=8:release=90",
                            str(brass_out)
                        ], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
                        subprocess.run([
                            "ffmpeg", "-y", "-i", str(other_fp),
                            "-filter_complex", "[0:a]lowpass=f=440[low];[0:a]highpass=f=6500[hi];[low][hi]amix=inputs=2:normalize=0",
                            str(rem_out)
                        ], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
                    else:
                        brass_out = None
                        strings_out = out_dir / "extracted_strings.flac"
                        rem_out = out_dir / "extracted_other.flac"
                        subprocess.run([
                            "ffmpeg", "-y", "-i", str(other_fp),
                            "-af", "highpass=f=240,lowpass=f=11000,stereotools=mlev=0.80:slev=1.30,equalizer=f=520:t=q:w=1.0:g=2.0,equalizer=f=4200:t=q:w=1.2:g=2.0",
                            str(strings_out)
                        ], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
                        subprocess.run([
                            "ffmpeg", "-y", "-i", str(other_fp),
                            "-af", "lowpass=f=280",
                            str(rem_out)
                        ], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)

                    if brass_out and brass_out.exists():
                        st_b = f"{user_id}/{job_id}/brass.flac"
                        upload_file(brass_out, st_b)
                        output_files["brass"] = st_b
                    if strings_out and strings_out.exists():
                        st_s = f"{user_id}/{job_id}/strings.flac"
                        upload_file(strings_out, st_s)
                        output_files["strings"] = st_s
                    if rem_out and rem_out.exists():
                        st_o = f"{user_id}/{job_id}/other.flac"
                        upload_file(rem_out, st_o)
                        output_files["other"] = st_o
                except Exception as ex_orch:
                    print(f"⚠️ Error extrayendo bronces/cuerdas: {ex_orch}")

        if params.get("split_drums") and "drums" in output_files:
            drums_candidates = [
                f for f in out_dir.iterdir()
                if f.is_file() and "(drums)" in f.name.lower()
            ]
            if drums_candidates:
                sep_drums = Separator(
                    output_dir=str(out_dir),
                    output_format="FLAC",
                    model_file_dir="/models",
                    normalization_threshold=0.9,
                )
                sep_drums.load_model(model_filename="MDX23C-DrumSep-aufr33-jarredou.ckpt")
                drum_parts = sep_drums.separate(str(drums_candidates[0]))
                part_map = {
                    "kick": "kick",
                    "snare": "snare",
                    "toms": "toms",
                    "tom": "toms",
                    "hh": "hihat",
                    "hihat": "hihat",
                    "hi-hat": "hihat",
                    "cymbals": "cymbals",
                    "ride": "cymbals",
                    "crash": "cymbals",
                }
                for df in drum_parts:
                    dfp = Path(df) if Path(df).is_absolute() else out_dir / df
                    dlow = dfp.name.lower()
                    for token, norm_key in part_map.items():
                        if f"({token})" in dlow and norm_key not in output_files:
                            st = f"{user_id}/{job_id}/{norm_key}.flac"
                            upload_file(dfp, st)
                            output_files[norm_key] = st


        volume.commit()
        update_job({"status": "completed", "output_files": output_files})
        print(f"✅ Job {job_id} completado en Modal GPU: {list(output_files.keys())}")

    except Exception as e:
        err_msg = f"{type(e).__name__}: {e}"
        print(f"❌ Error en job {job_id}: {err_msg}")
        traceback.print_exc()
        update_job({"status": "failed", "error_message": err_msg})
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


@app.function(
    image=image,
    gpu="L4",
    timeout=900,
    volumes={"/models": volume},
    secrets=[modal.Secret.from_name("auralis-secrets")],
)
def run_gpu_worker():
    from supabase import create_client

    supabase = create_client(
        os.environ["SUPABASE_URL"],
        os.environ["SUPABASE_SERVICE_KEY"],
    )
    res = (
        supabase.table("audio_jobs")
        .select("*")
        .in_("status", ["queued", "pending"])
        .order("created_at", desc=False)
        .limit(5)
        .execute()
    )
    for job in (res.data or []):
        _process_single_job(job, supabase)


@app.function(
    image=modal.Image.debian_slim().pip_install("supabase"),
    schedule=modal.Period(seconds=10),
    secrets=[modal.Secret.from_name("auralis-secrets")],
)
def poll_supabase_queue():
    from supabase import create_client

    supabase = create_client(
        os.environ["SUPABASE_URL"],
        os.environ["SUPABASE_SERVICE_KEY"],
    )
    res = (
        supabase.table("audio_jobs")
        .select("id")
        .in_("status", ["queued", "pending"])
        .limit(1)
        .execute()
    )
    if res.data:
        run_gpu_worker.spawn()
