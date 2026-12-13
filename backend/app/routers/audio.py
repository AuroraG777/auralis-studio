from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
from typing import Dict, Any
from app.services.supabase_client import supabase

router = APIRouter(prefix="/api/audio", tags=["audio"])


class ProcessJobRequest(BaseModel):
    user_id: str
    title: str
    original_path: str
    module: str
    parameters: Dict[str, Any] = {}


@router.post("/jobs")
async def create_audio_job(req: ProcessJobRequest):
    res = supabase.table("audio_jobs").insert({
        "user_id": req.user_id,
        "title": req.title,
        "original_path": req.original_path,
        "module": req.module,
        "parameters": req.parameters,
        "status": "queued",
    }).execute()

    if not res.data:
        raise HTTPException(status_code=500, detail="No se pudo crear el job en Supabase")

    job = res.data[0]
    print(f"⏳ Job {job['id']} en cola de Supabase esperando worker GPU...")
    return {"job_id": job["id"], "status": "queued"}


@router.get("/jobs/{job_id}")
def get_job_status(job_id: str):
    res = supabase.table("audio_jobs").select("*").eq("id", job_id).single().execute()
    if not res.data:
        raise HTTPException(status_code=404, detail="Trabajo no encontrado")

    job = res.data
    signed_urls = {}
    out_files = job.get("output_files") or job.get("output_paths") or {}
    if job.get("status") == "completed" and out_files:
        for stem_name, storage_path in out_files.items():
            signed = supabase.storage.from_("audio-files").create_signed_url(storage_path, 3600)
            signed_urls[stem_name] = signed.get("signedURL") or signed.get("signedUrl")

    job["signed_urls"] = signed_urls
    return job


@router.get("/user/{user_id}/jobs")
def list_user_jobs(user_id: str):
    res = (
        supabase.table("audio_jobs")
        .select("*")
        .eq("user_id", user_id)
        .order("created_at", desc=True)
        .limit(20)
        .execute()
    )
    return res.data or []
