import os
from typing import Any, Dict
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from supabase import Client, create_client

load_dotenv()

SUPABASE_URL = os.getenv("SUPABASE_URL")
SUPABASE_SERVICE_KEY = os.getenv("SUPABASE_SERVICE_KEY")
FRONTEND_URL = os.getenv("FRONTEND_URL", "http://localhost:5173")

supabase: Client = create_client(SUPABASE_URL, SUPABASE_SERVICE_KEY)

app = FastAPI(title="Auralis Studio API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        FRONTEND_URL,
        "http://localhost:5173",
        "http://localhost:5174",
    ],
    allow_origin_regex=r"https://.*\.vercel\.app",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class UrlJobRequest(BaseModel):
    user_id: str
    url: str
    module: str
    parameters: dict = {}


class CreateJobRequest(BaseModel):
    user_id: str
    title: str
    original_path: str
    module: str
    parameters: Dict[str, Any] = {}


class UpdateNotesRequest(BaseModel):
    notes: str


def build_signed_urls(output_files: dict) -> dict:
    signed_urls = {}
    if not output_files:
        return signed_urls
    for stem_name, path in output_files.items():
        res = supabase.storage.from_("audio-files").create_signed_url(path, 3600)
        url = res.get("signedURL") or res.get("signedUrl")
        if url:
            signed_urls[stem_name] = url
    return signed_urls


@app.get("/health")
def health():
    return {"status": "ok", "service": "Auralis Studio API"}


@app.get("/api/users/{user_id}/profile")
def get_user_profile(user_id: str):
    res = supabase.table("profiles").select("*").eq("id", user_id).execute()
    if not res.data:
        return {"id": user_id, "role": "free", "credits_minutes": 15}
    return res.data[0]


@app.post("/api/jobs/from-url")
async def create_job_from_url(req: UrlJobRequest):
    is_download_only = req.module in ("youtube_download", "youtube", "yt_downloader")
    db_module = "studio_stems" if is_download_only else req.module
    params = {
        **req.parameters,
        "source_url": req.url.strip(),
        "download_only": is_download_only,
    }
    try:
        inserted = (
            supabase.table("audio_jobs")
            .insert({
                "user_id": req.user_id,
                "title": "Descargando de YouTube...",
                "original_path": "youtube_pending",
                "module": db_module,
                "status": "queued",
                "parameters": params,
            })
            .execute()
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Error insertando job YouTube: {str(e)}")

    if not inserted.data:
        raise HTTPException(status_code=500, detail="No se pudo crear el job de YouTube")

    job = inserted.data[0]
    print(f"⏳ Job YouTube {job['id']} en cola de Supabase esperando worker GPU...")
    return job


@app.post("/api/audio/jobs")
async def create_audio_job(req: CreateJobRequest):
    print(f"📥 Nuevo job recibido: {req.title} | módulo: {req.module}")

    prof_res = supabase.table("profiles").select("role, credits_minutes").eq("id", req.user_id).execute()
    if prof_res.data:
        role = (prof_res.data[0].get("role") or "free").lower()
        credits = prof_res.data[0].get("credits_minutes")
        if role not in ("founder", "admin", "studio") and credits is not None and credits <= 0:
            raise HTTPException(
                status_code=402,
                detail="Te quedaste sin minutos disponibles. Actualiza a Auralis Pro.",
            )

    insert_res = supabase.table("audio_jobs").insert({
        "user_id": req.user_id,
        "title": req.title,
        "original_path": req.original_path,
        "module": req.module,
        "parameters": req.parameters,
        "status": "queued",
    }).execute()

    if not insert_res.data:
        raise HTTPException(status_code=500, detail="No se pudo crear el trabajo")

    job = insert_res.data[0]
    print(f"⏳ Job {job['id']} en cola de Supabase esperando worker GPU...")
    return {"job_id": job["id"], "status": "queued"}


@app.get("/api/audio/jobs/{job_id}")
def get_audio_job(job_id: str):
    res = supabase.table("audio_jobs").select("*").eq("id", job_id).execute()
    if not res.data:
        raise HTTPException(status_code=404, detail="Trabajo no encontrado")

    job = res.data[0]
    out_files = job.get("output_files") or job.get("output_paths")
    if job.get("status") == "completed" and out_files:
        job["signed_urls"] = build_signed_urls(out_files)
    return job


@app.patch("/api/audio/jobs/{job_id}/notes")
def update_job_notes(job_id: str, req: UpdateNotesRequest):
    res = supabase.table("audio_jobs").select("parameters").eq("id", job_id).execute()
    if not res.data:
        raise HTTPException(status_code=404, detail="Trabajo no encontrado")

    params = res.data[0].get("parameters") or {}
    params["notes"] = req.notes

    supabase.table("audio_jobs").update({"parameters": params}).eq("id", job_id).execute()
    return {"saved": True, "notes": req.notes}


@app.get("/api/audio/users/{user_id}/jobs")
def list_user_jobs(user_id: str):
    res = (
        supabase.table("audio_jobs")
        .select("*")
        .eq("user_id", user_id)
        .order("created_at", desc=True)
        .limit(30)
        .execute()
    )
    return res.data or []


@app.delete("/api/audio/jobs/{job_id}")
def delete_audio_job(job_id: str):
    res = supabase.table("audio_jobs").select("*").eq("id", job_id).execute()
    if not res.data:
        raise HTTPException(status_code=404, detail="Trabajo no encontrado")

    job = res.data[0]
    paths_to_remove = []
    if job.get("original_path"):
        paths_to_remove.append(job["original_path"])
    out_files = job.get("output_files") or job.get("output_paths")
    if out_files:
        paths_to_remove.extend(out_files.values())

    if paths_to_remove:
        try:
            supabase.storage.from_("audio-files").remove(paths_to_remove)
        except Exception:
            pass

    supabase.table("audio_jobs").delete().eq("id", job_id).execute()
    return {"deleted": True, "job_id": job_id}
