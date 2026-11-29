from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
from typing import Optional
import db

router = APIRouter()


class JobCreate(BaseModel):
    company: str = ""
    role: str = ""
    jd_text: str = ""
    platform: str = ""
    location: str = ""
    job_url: str = ""
    website_url: str = ""
    app_status: str = "Not Applied"
    notes: str = ""
    model: str = "deepseek/deepseek-v4-flash"


class JobUpdate(BaseModel):
    company: Optional[str] = None
    role: Optional[str] = None
    jd_text: Optional[str] = None
    platform: Optional[str] = None
    location: Optional[str] = None
    job_url: Optional[str] = None
    website_url: Optional[str] = None
    app_status: Optional[str] = None
    notes: Optional[str] = None
    model: Optional[str] = None


@router.get("/calendar/dates")
async def get_calendar_dates():
    return await db.get_calendar_dates()


@router.get("/search")
async def search_jobs(q: str):
    if not q or len(q) < 2:
        return []
    return await db.search_jobs(q)


@router.get("/{date}")
async def get_jobs(date: str):
    return await db.get_jobs_by_date(date)


@router.post("/{date}")
async def create_job(date: str, job: JobCreate):
    job_id = await db.create_job(date, job.dict())
    return {"id": job_id}


@router.put("/{job_id}")
async def update_job(job_id: str, job: JobUpdate):
    data = {k: v for k, v in job.dict().items() if v is not None}
    await db.update_job(job_id, data)
    return {"ok": True}


@router.delete("/{job_id}")
async def delete_job(job_id: str):
    await db.delete_job(job_id)
    return {"ok": True}


@router.get("/{job_id}/files")
async def get_job_files(job_id: str):
    import os
    from services.tailoring import OUTPUT_DIR_BASE as RESUMES_DIR
    
    tasks = await db.get_tasks_for_job(job_id)
    
    # Sort newest-first so we always pick the most recent valid output folder.
    # Old tasks may have stored paths inside data/ (before the path was corrected),
    # so we iterate until we find one that actually lives inside RESUMES_DIR.
    tasks_newest_first = sorted(
        tasks,
        key=lambda t: t.get("started_at", ""),
        reverse=True,
    )
    
    output_dir = None
    for t in tasks_newest_first:
        if t.get("status") != "done" or not t.get("output_path"):
            continue
        path = t["output_path"]
        candidate = path if t["task_type"] == "resume" else os.path.dirname(path)
        # Only accept paths that live inside the current RESUMES_DIR
        if os.path.isdir(candidate) and os.path.abspath(candidate).startswith(os.path.abspath(RESUMES_DIR)):
            output_dir = candidate
            break
            
    if not output_dir or not os.path.exists(output_dir):
        return {"output_dir": None, "files": []}
        
    files = []
    for fname in os.listdir(output_dir):
        fpath = os.path.join(output_dir, fname)
        if not os.path.isfile(fpath):
            continue
            
        rel_path = os.path.relpath(fpath, RESUMES_DIR)
        if rel_path.startswith(".."):
            continue
                
        rel_url = rel_path.replace("\\", "/")
        url = f"/resumes-files/{rel_url}"
        
        ext = os.path.splitext(fname)[1].lower()
        previewable = False
        file_type = "other"
        
        if ext == ".pdf":
            previewable = True
            file_type = "pdf"
        elif ext in [".tex", ".md", ".txt"]:
            previewable = True
            file_type = "text"
        elif ext in [".docx", ".doc"]:
            previewable = False
            file_type = "docx"
            
        files.append({
            "name": fname,
            "path": fpath,
            "url": url,
            "type": file_type,
            "previewable": previewable
        })
            
    # Sort files by name for consistent UI display
    files.sort(key=lambda x: x["name"])
    
    return {
        "output_dir": output_dir,
        "files": files
    }

