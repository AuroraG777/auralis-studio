import os
from typing import Any, Dict, List, Optional
from dotenv import load_dotenv
from fastapi import FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
import httpx
from pydantic import BaseModel
from supabase import Client, create_client

load_dotenv()

SUPABASE_URL = (os.getenv("SUPABASE_URL") or "").rstrip("/")
SUPABASE_SERVICE_KEY = os.getenv("SUPABASE_SERVICE_KEY") or ""
FRONTEND_URL = os.getenv("FRONTEND_URL", "http://localhost:5173")
ADMIN_EMAIL = os.getenv("ADMIN_EMAIL", "auroragc21@gmail.com").strip().lower()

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
    user_id: Optional[str] = None
    url: str
    module: str
    parameters: dict = {}


class CreateJobRequest(BaseModel):
    user_id: Optional[str] = None
    title: str
    original_path: str
    module: str
    parameters: Dict[str, Any] = {}


class UpdateNotesRequest(BaseModel):
    notes: str


class AdminCreditAdjustRequest(BaseModel):
    delta: int
    reason: str = "purchase"
    note: str = ""
    plan_tier: Optional[str] = None


def _extract_bearer(authorization: Optional[str]) -> str:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="Sesión requerida.")
    token = authorization.split(" ", 1)[1].strip()
    if not token:
        raise HTTPException(status_code=401, detail="Token de sesión vacío.")
    return token


def get_authenticated_user(authorization: Optional[str]) -> Dict[str, Any]:
    token = _extract_bearer(authorization)
    try:
        resp = httpx.get(
            f"{SUPABASE_URL}/auth/v1/user",
            headers={
                "apikey": SUPABASE_SERVICE_KEY,
                "Authorization": f"Bearer {token}",
            },
            timeout=10.0,
        )
    except Exception:
        raise HTTPException(status_code=503, detail="No se pudo verificar la sesión.")
    if resp.status_code != 200:
        raise HTTPException(status_code=401, detail="Sesión inválida o expirada.")
    data = resp.json()
    if not data.get("id"):
        raise HTTPException(status_code=401, detail="Usuario no válido.")
    return data


def _is_admin_user(user: Dict[str, Any]) -> bool:
    email = str(user.get("email") or "").strip().lower()
    if ADMIN_EMAIL and email == ADMIN_EMAIL:
        return True
    prof = (
        supabase.table("profiles")
        .select("is_admin, role")
        .eq("id", user["id"])
        .execute()
    )
    if prof.data:
        row = prof.data[0]
        return bool(row.get("is_admin")) or str(row.get("role") or "").lower() == "founder"
    return False


def require_admin(authorization: Optional[str]) -> Dict[str, Any]:
    user = get_authenticated_user(authorization)
    if not _is_admin_user(user):
        raise HTTPException(status_code=403, detail="Acceso solo para administrador.")
    return user


def _collect_job_storage_paths(job: Dict[str, Any], include_original: bool = True) -> List[str]:
    paths: List[str] = []
    orig = job.get("original_path")
    if include_original and orig and orig != "youtube_pending" and "/" in orig:
        paths.append(orig)
    out_files = job.get("output_files") or job.get("output_paths") or {}
    if isinstance(out_files, dict):
        for p in out_files.values():
            if isinstance(p, str) and p and "/" in p:
                paths.append(p)
    params = job.get("parameters") or {}
    if include_original and isinstance(params, dict):
        ref_path = params.get("reference_path")
        if isinstance(ref_path, str) and ref_path and "/" in ref_path:
            paths.append(ref_path)
        for extra in params.get("extra_paths") or []:
            if isinstance(extra, str) and extra and "/" in extra:
                paths.append(extra)
    return list(dict.fromkeys(paths))


def build_signed_urls(output_files: dict) -> dict:
    signed_urls = {}
    if not output_files:
        return signed_urls
    for stem_name, path in output_files.items():
        res = supabase.storage.from_("audio-files").create_signed_url(path, 14400)
        url = res.get("signedURL") or res.get("signedUrl")
        if url:
            signed_urls[stem_name] = url
    return signed_urls


@app.get("/health")
def health():
    return {"status": "ok", "service": "Auralis Studio API"}


@app.get("/api/users/{user_id}/profile")
def get_user_profile(user_id: str, authorization: Optional[str] = Header(default=None)):
    user = get_authenticated_user(authorization)
    is_admin = _is_admin_user(user)
    if user["id"] != user_id and not is_admin:
        raise HTTPException(status_code=403, detail="No autorizado para ver este perfil.")

    res = supabase.table("profiles").select("*").eq("id", user_id).execute()
    if not res.data:
        return {
            "id": user_id,
            "email": user.get("email"),
            "role": "founder" if is_admin else "free",
            "is_admin": is_admin,
            "credits_songs": 0,
            "credits_minutes": 0,
            "total_purchased": 0,
            "total_used": 0,
        }
    row = res.data[0]
    row["is_admin"] = bool(row.get("is_admin")) or str(row.get("role") or "").lower() == "founder"
    if row.get("credits_songs") is None:
        row["credits_songs"] = 0
    return row


@app.post("/api/jobs/from-url")
def create_job_from_url(req: UrlJobRequest, authorization: Optional[str] = Header(default=None)):
    user = require_admin(authorization)
    is_download_only = req.module in ("youtube_download", "youtube", "yt_downloader")
    db_module = "studio_stems" if is_download_only else req.module
    params = {
        **req.parameters,
        "source_url": req.url.strip(),
        "download_only": is_download_only,
        "credit_charged": False,
    }
    try:
        inserted = (
            supabase.table("audio_jobs")
            .insert({
                "user_id": user["id"],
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
def create_audio_job(req: CreateJobRequest, authorization: Optional[str] = Header(default=None)):
    user = get_authenticated_user(authorization)
    user_id = user["id"]
    if req.user_id and req.user_id != user_id:
        raise HTTPException(status_code=403, detail="Usuario no coincide con la sesión.")

    print(f"📥 Nuevo job recibido: {req.title} | módulo: {req.module} | usuario: {user.get('email')}")

    try:
        rpc_res = supabase.rpc(
            "create_audio_job_with_credit",
            {
                "p_user_id": user_id,
                "p_title": req.title,
                "p_original_path": req.original_path,
                "p_module": req.module,
                "p_parameters": req.parameters,
                "p_cost": 1,
            },
        ).execute()
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Error al crear el trabajo: {str(e)}")

    result = rpc_res.data or {}
    if not result.get("ok"):
        err = result.get("error")
        if err == "insufficient_credits":
            raise HTTPException(
                status_code=402,
                detail="No te quedan créditos disponibles. Recarga un pack para seguir procesando canciones.",
            )
        raise HTTPException(status_code=400, detail="No se encontró tu perfil de créditos. Vuelve a iniciar sesión.")

    print(f"⏳ Job {result['job_id']} en cola | cobrado={result.get('charged')} | saldo={result.get('balance')}")
    return {
        "job_id": result["job_id"],
        "status": "queued",
        "balance": result.get("balance"),
        "charged": result.get("charged"),
    }


@app.get("/api/audio/jobs/{job_id}")
def get_audio_job(job_id: str, authorization: Optional[str] = Header(default=None)):
    user = get_authenticated_user(authorization)
    res = supabase.table("audio_jobs").select("*").eq("id", job_id).execute()
    if not res.data:
        raise HTTPException(status_code=404, detail="Trabajo no encontrado")

    job = res.data[0]
    if job.get("user_id") != user["id"] and not _is_admin_user(user):
        raise HTTPException(status_code=403, detail="No autorizado para ver este proyecto.")

    out_files = job.get("output_files") or job.get("output_paths")
    if job.get("status") == "completed" and out_files:
        job["signed_urls"] = build_signed_urls(out_files)
    return job


@app.patch("/api/audio/jobs/{job_id}/notes")
def update_job_notes(job_id: str, req: UpdateNotesRequest, authorization: Optional[str] = Header(default=None)):
    user = get_authenticated_user(authorization)
    res = supabase.table("audio_jobs").select("user_id, parameters").eq("id", job_id).execute()
    if not res.data:
        raise HTTPException(status_code=404, detail="Trabajo no encontrado")

    if res.data[0].get("user_id") != user["id"] and not _is_admin_user(user):
        raise HTTPException(status_code=403, detail="No autorizado para editar este proyecto.")

    params = res.data[0].get("parameters") or {}
    params["notes"] = req.notes

    supabase.table("audio_jobs").update({"parameters": params}).eq("id", job_id).execute()
    return {"saved": True, "notes": req.notes}

@app.get("/api/audio/users/{user_id}/jobs")
def list_user_jobs(user_id: str, authorization: Optional[str] = Header(default=None)):
    user = get_authenticated_user(authorization)
    if user["id"] != user_id and not _is_admin_user(user):
        raise HTTPException(status_code=403, detail="No autorizado para ver estos proyectos.")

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
def delete_audio_job(job_id: str, authorization: Optional[str] = Header(default=None)):
    user = get_authenticated_user(authorization)
    res = supabase.table("audio_jobs").select("*").eq("id", job_id).execute()
    if not res.data:
        raise HTTPException(status_code=404, detail="Trabajo no encontrado")

    job = res.data[0]
    if job.get("user_id") != user["id"] and not _is_admin_user(user):
        raise HTTPException(status_code=403, detail="No autorizado para eliminar este proyecto.")

    paths_to_remove = _collect_job_storage_paths(job, include_original=True)
    if paths_to_remove:
        try:
            supabase.storage.from_("audio-files").remove(paths_to_remove)
        except Exception:
            pass

    supabase.table("audio_jobs").delete().eq("id", job_id).execute()
    return {"deleted": True, "job_id": job_id}


@app.post("/api/audio/jobs/{job_id}/release-original")
def release_job_original(job_id: str, authorization: Optional[str] = Header(default=None)):
    from datetime import datetime, timezone

    user = get_authenticated_user(authorization)
    res = supabase.table("audio_jobs").select("*").eq("id", job_id).execute()
    if not res.data:
        raise HTTPException(status_code=404, detail="Trabajo no encontrado")

    job = res.data[0]
    if job.get("user_id") != user["id"] and not _is_admin_user(user):
        raise HTTPException(status_code=403, detail="No autorizado para modificar este proyecto.")

    if job.get("status") != "completed":
        raise HTTPException(
            status_code=400,
            detail="Solo puedes liberar el audio original cuando el proyecto ya terminó de procesarse.",
        )

    out_files = job.get("output_files") or job.get("output_paths") or {}
    params = dict(job.get("parameters") or {})
    if not out_files and not params.get("storage_cleaned"):
        raise HTTPException(
            status_code=400,
            detail="Este proyecto no tiene stems guardados; no se eliminó el audio original.",
        )

    protected_paths = {v for v in out_files.values() if isinstance(v, str) and v}
    skip_markers = {"cleaned", "released", "youtube_pending", ""}
    candidates: List[str] = []

    orig = job.get("original_path")
    if isinstance(orig, str) and orig.strip() not in skip_markers and "/" in orig:
        candidates.append(orig.strip())

    ref_path = params.get("reference_path")
    if isinstance(ref_path, str) and ref_path.strip() not in skip_markers and "/" in ref_path:
        candidates.append(ref_path.strip())

    extra_paths = params.get("extra_paths")
    if isinstance(extra_paths, list):
        for ep in extra_paths:
            if isinstance(ep, str) and ep.strip() not in skip_markers and "/" in ep:
                candidates.append(ep.strip())

    paths_to_remove = list(dict.fromkeys([p for p in candidates if p not in protected_paths]))

    if not paths_to_remove:
        if not params.get("original_released"):
            params["original_released"] = True
            params["original_released_at"] = datetime.now(timezone.utc).isoformat()
            supabase.table("audio_jobs").update({
                "original_path": "cleaned",
                "parameters": params,
            }).eq("id", job_id).execute()
        return {"released": True, "already_released": True, "removed_count": 0, "job_id": job_id}

    removed_count = 0
    try:
        for i in range(0, len(paths_to_remove), 50):
            chunk = paths_to_remove[i:i + 50]
            supabase.storage.from_("audio-files").remove(chunk)
            removed_count += len(chunk)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"No se pudo borrar el audio original de Storage: {e}")

    params["original_released"] = True
    params["original_released_at"] = datetime.now(timezone.utc).isoformat()
    params.pop("reference_path", None)
    params.pop("extra_paths", None)

    supabase.table("audio_jobs").update({
        "original_path": "cleaned",
        "parameters": params,
    }).eq("id", job_id).execute()

    return {
        "released": True,
        "already_released": False,
        "removed_count": removed_count,
        "job_id": job_id,
    }


# ==============================
# Endpoints de Administración
# ==============================

@app.get("/api/admin/overview")
def admin_overview(authorization: Optional[str] = Header(default=None)):
    require_admin(authorization)

    profiles = (
        supabase.table("profiles")
        .select("*")
        .order("created_at", desc=False)
        .limit(500)
        .execute()
        .data
        or []
    )
    jobs = (
        supabase.table("audio_jobs")
        .select("id, user_id, title, original_path, module, status, error_message, duration_seconds, parameters, output_files, created_at")
        .order("created_at", desc=True)
        .limit(500)
        .execute()
        .data
        or []
    )
    txs = (
        supabase.table("credit_transactions")
        .select("*")
        .order("created_at", desc=True)
        .limit(80)
        .execute()
        .data
        or []
    )

    email_by_id = {p["id"]: (p.get("email") or p["id"][:8]) for p in profiles}
    job_stats: Dict[str, Dict[str, Any]] = {}

    completed_jobs = 0
    failed_jobs = 0
    jobs_with_storage = 0

    recent_jobs: List[Dict[str, Any]] = []
    for idx, j in enumerate(jobs):
        uid = j.get("user_id")
        st = j.get("status")
        params = j.get("parameters") or {}
        out_files = j.get("output_files") or {}
        storage_paths = _collect_job_storage_paths(j, include_original=True)
        has_storage = len(storage_paths) > 0

        if st == "completed":
            completed_jobs += 1
        elif st == "failed":
            failed_jobs += 1
        if has_storage:
            jobs_with_storage += 1

        if uid:
            s = job_stats.setdefault(
                uid,
                {
                    "total_jobs": 0,
                    "completed_jobs": 0,
                    "failed_jobs": 0,
                    "active_storage_jobs": 0,
                    "last_job_at": None,
                },
            )
            s["total_jobs"] += 1
            if st == "completed":
                s["completed_jobs"] += 1
            elif st == "failed":
                s["failed_jobs"] += 1
            if has_storage:
                s["active_storage_jobs"] += 1
            if not s["last_job_at"]:
                s["last_job_at"] = j.get("created_at")

        if idx < 40:
            recent_jobs.append({
                "id": j["id"],
                "user_id": uid,
                "user_email": email_by_id.get(uid, uid or "—"),
                "title": j.get("title") or "Sin título",
                "module": j.get("module"),
                "status": st,
                "error_message": j.get("error_message"),
                "duration_seconds": j.get("duration_seconds"),
                "created_at": j.get("created_at"),
                "credit_charged": bool(params.get("credit_charged")),
                "storage_cleaned": bool(params.get("storage_cleaned")),
                "has_storage_files": has_storage,
                "storage_file_count": len(storage_paths),
                "output_keys": list(out_files.keys()) if isinstance(out_files, dict) else [],
            })

    users_out: List[Dict[str, Any]] = []
    total_credits = 0
    total_purchased = 0
    total_used = 0
    for p in profiles:
        uid = p["id"]
        role = str(p.get("role") or "free").lower()
        is_adm = bool(p.get("is_admin")) or role == "founder"
        bal = int(p.get("credits_songs") or 0)
        purch = int(p.get("total_purchased") or 0)
        used = int(p.get("total_used") or 0)
        if not is_adm:
            total_credits += bal
        total_purchased += purch
        total_used += used
        s = job_stats.get(uid, {})
        users_out.append({
            "id": uid,
            "email": p.get("email") or uid[:8],
            "role": role,
            "is_admin": is_adm,
            "credits_songs": bal,
            "total_purchased": purch,
            "total_used": used,
            "plan_tier": p.get("plan_tier"),
            "created_at": p.get("created_at"),
            "total_jobs": s.get("total_jobs", 0),
            "completed_jobs": s.get("completed_jobs", 0),
            "failed_jobs": s.get("failed_jobs", 0),
            "active_storage_jobs": s.get("active_storage_jobs", 0),
            "last_job_at": s.get("last_job_at"),
        })

    txs_out = [
        {
            **t,
            "user_email": email_by_id.get(t.get("user_id"), "—"),
        }
        for t in txs
    ]

    return {
        "stats": {
            "total_users": len(users_out),
            "total_credits_in_circulation": total_credits,
            "total_purchased": total_purchased,
            "total_used": total_used,
            "completed_jobs": completed_jobs,
            "failed_jobs": failed_jobs,
            "jobs_with_storage": jobs_with_storage,
        },
        "users": users_out,
        "transactions": txs_out,
        "recent_jobs": recent_jobs,
    }


@app.post("/api/admin/users/{target_user_id}/credits")
def admin_adjust_user_credits(
    target_user_id: str,
    req: AdminCreditAdjustRequest,
    authorization: Optional[str] = Header(default=None),
):
    admin_user = require_admin(authorization)
    if req.delta == 0 or abs(req.delta) > 1000:
        raise HTTPException(status_code=400, detail="El ajuste debe ser distinto de 0 y menor a 1000.")
    if req.reason not in ("purchase", "bonus", "refund", "admin_adjust"):
        raise HTTPException(status_code=400, detail="Motivo no válido.")

    try:
        rpc_res = supabase.rpc(
            "admin_adjust_credits",
            {
                "p_target_user_id": target_user_id,
                "p_delta": req.delta,
                "p_reason": req.reason,
                "p_note": req.note,
                "p_admin_id": admin_user["id"],
                "p_plan_tier": req.plan_tier,
            },
        ).execute()
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Error ajustando créditos: {str(e)}")

    result = rpc_res.data or {}
    if not result.get("ok"):
        raise HTTPException(status_code=404, detail="Usuario no encontrado.")
    return result


@app.post("/api/admin/jobs/{job_id}/clean-storage")
def admin_clean_job_storage(job_id: str, authorization: Optional[str] = Header(default=None)):
    require_admin(authorization)
    res = supabase.table("audio_jobs").select("*").eq("id", job_id).execute()
    if not res.data:
        raise HTTPException(status_code=404, detail="Trabajo no encontrado.")

    job = res.data[0]
    paths = _collect_job_storage_paths(job, include_original=True)
    removed_count = 0
    if paths:
        for i in range(0, len(paths), 100):
            chunk = paths[i : i + 100]
            try:
                supabase.storage.from_("audio-files").remove(chunk)
                removed_count += len(chunk)
            except Exception as exc:
                raise HTTPException(status_code=500, detail=f"Error eliminando archivos: {str(exc)}")

    params = job.get("parameters") or {}
    params["storage_cleaned"] = True
    params.pop("reference_path", None)
    params.pop("extra_paths", None)

    supabase.table("audio_jobs").update({
        "output_files": {},
        "original_path": "cleaned",
        "parameters": params,
    }).eq("id", job_id).execute()

    return {"cleaned": True, "removed_count": removed_count, "job_id": job_id}

class AdminRoleUpdateRequest(BaseModel):
    role: str


@app.patch("/api/admin/users/{target_user_id}/role")
def admin_update_user_role(
    target_user_id: str,
    req: AdminRoleUpdateRequest,
    authorization: Optional[str] = Header(default=None),
):
    admin_user = require_admin(authorization)
    new_role = (req.role or "").strip().lower()
    if new_role not in ("free", "pro"):
        raise HTTPException(
            status_code=400,
            detail="Solo se permite cambiar entre 'free' y 'pro'. 'founder' es exclusivo.",
        )

    try:
        rpc_res = supabase.rpc(
            "admin_set_user_role",
            {
                "p_target_user_id": target_user_id,
                "p_role": new_role,
                "p_admin_id": admin_user["id"],
            },
        ).execute()
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Error cambiando rol: {str(e)}")

    result = rpc_res.data or {}
    if not result.get("ok"):
        err = result.get("error")
        if err == "user_not_found":
            raise HTTPException(status_code=404, detail="Usuario no encontrado.")
        if err == "cannot_change_founder":
            raise HTTPException(status_code=403, detail="No se puede modificar el rol de la cuenta founder.")
        raise HTTPException(status_code=400, detail="No se pudo cambiar el rol.")
    return result
