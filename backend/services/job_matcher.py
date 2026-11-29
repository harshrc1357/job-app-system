"""
Resume matching — link an extension tab (url/company/title) to the right
tailored-resume "record" (a jobs row + its most recent completed resume
tailor_task). There's no dedicated tailoring-record table in this codebase;
the record is reconstructed by joining jobs <-> tailor_tasks, same as
routes/jobs.py::get_job_files does.
"""
from __future__ import annotations

import difflib
import os

import db
from services.tailoring import OUTPUT_DIR_BASE as RESUMES_DIR


def _slug(text: str) -> str:
    return "".join(c.lower() for c in text if c.isalnum())


def score_job_match(job: dict, url: str = "", company: str = "", title: str = "") -> float:
    """
    Score how well a job row matches the extension's page context.
    1.0  = exact job_url match
    0.0-0.95 = fuzzy company+role match (difflib ratio, weighted)
    """
    job_url = (job.get("job_url") or "").strip().lower()
    if url and job_url and url.strip().lower().rstrip("/") == job_url.rstrip("/"):
        return 1.0

    score = 0.0
    if company:
        company_ratio = difflib.SequenceMatcher(
            None, _slug(company), _slug(job.get("company", ""))
        ).ratio()
        score += 0.6 * company_ratio
    if title:
        title_ratio = difflib.SequenceMatcher(
            None, _slug(title), _slug(job.get("role", ""))
        ).ratio()
        score += 0.4 * title_ratio

    # Domain match as a small booster (e.g. both on boards.greenhouse.io/acme)
    if url and job_url:
        try:
            from urllib.parse import urlparse
            if urlparse(url).netloc and urlparse(url).netloc == urlparse(job_url).netloc:
                score = min(1.0, score + 0.1)
        except Exception:
            pass

    return round(min(score, 0.95), 4)


async def resolve_output_dir(job_id: str) -> str | None:
    """
    Same resolution logic as routes/jobs.py::get_job_files — find the most
    recent completed 'resume' tailor_task output dir for a job, restricted to
    paths that actually live under RESUMES_DIR.
    """
    tasks = await db.get_tasks_for_job(job_id)
    tasks_newest_first = sorted(tasks, key=lambda t: t.get("started_at", ""), reverse=True)
    for t in tasks_newest_first:
        if t.get("status") != "done" or not t.get("output_path"):
            continue
        path = t["output_path"]
        candidate = path if t["task_type"] == "resume" else os.path.dirname(path)
        if os.path.isdir(candidate) and os.path.abspath(candidate).startswith(os.path.abspath(RESUMES_DIR)):
            return candidate
    return None


async def find_resume_matches(
    url: str = "", company: str = "", title: str = "", limit: int = 5
) -> list[dict]:
    """
    Return candidate job matches sorted by descending confidence, each with
    the resolved resume output dir (None if no tailored resume exists yet).
    Only jobs that HAVE a resolved output dir are considered real matches —
    others are dropped so the override picker doesn't show resume-less jobs.
    """
    all_jobs = await db.get_all_jobs()
    scored = []
    for job in all_jobs:
        score = score_job_match(job, url=url, company=company, title=title)
        if score <= 0.0:
            continue
        output_dir = await resolve_output_dir(job["id"])
        if not output_dir:
            continue
        scored.append({
            "job_id": job["id"],
            "company": job.get("company", ""),
            "role": job.get("role", ""),
            "job_url": job.get("job_url", ""),
            "confidence": score,
            "output_dir": output_dir,
        })

    scored.sort(key=lambda m: m["confidence"], reverse=True)
    return scored[:limit]


async def list_jobs_with_resumes(search: str = "", limit: int = 50) -> list[dict]:
    """All jobs that have a resolvable tailored resume, for the manual override picker."""
    all_jobs = await db.search_jobs(search) if search else await db.get_all_jobs()
    result = []
    for job in all_jobs:
        output_dir = await resolve_output_dir(job["id"])
        if not output_dir:
            continue
        result.append({
            "job_id": job["id"],
            "company": job.get("company", ""),
            "role": job.get("role", ""),
            "job_url": job.get("job_url", ""),
            "output_dir": output_dir,
        })
        if len(result) >= limit:
            break
    return result
