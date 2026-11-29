"""
Backend API for the Chrome extension autofill "hands" — this is the "brain":
profile storage, resume-to-job matching, three-tier Q&A routing, and the
generic LLM fill-plan fallback for fields the extension's deterministic
mapper couldn't resolve.
"""
from __future__ import annotations

import logging
import os

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

import db
from models import ExtensionField, FieldPlanEntry, FormFieldType, ProfileData
from services import field_classifier, field_mapper, job_matcher, resume_parser
from services.answer_router import generate_grounded_answer
from services.llm_decision import LLMDecisionLayer
from services.profile_store import get_profile, save_profile

logger = logging.getLogger(__name__)
router = APIRouter()


def _get_rag(request: Request):
    rag = getattr(request.app.state, "rag", None)
    if rag is None:
        raise HTTPException(503, "RAG memory not initialised")
    return rag


def _resume_url(pdf_path: str | None) -> str | None:
    if not pdf_path:
        return None
    try:
        rel = os.path.relpath(pdf_path, job_matcher.RESUMES_DIR).replace("\\", "/")
    except ValueError:
        return None  # different drive on Windows — not actually under RESUMES_DIR
    if rel.startswith(".."):
        return None
    return f"/resumes-files/{rel}"


async def _load_job_context(job_id: str) -> tuple[str, str]:
    """Resolve (resume_tex, jd_text) for a job, for grounding LLM answers."""
    job = await db.get_job(job_id)
    if not job:
        return "", ""
    output_dir = await job_matcher.resolve_output_dir(job_id)
    resume_tex = await resume_parser.get_resume_context(output_dir)
    return resume_tex, job.get("jd_text", "")


def _resolve_field_type(field_type: str) -> FormFieldType:
    """Map the extension's field_type string to FormFieldType, defaulting to TEXT."""
    if field_type == "combobox":  # extension's name for custom dropdown widgets
        return FormFieldType.SELECT
    try:
        return FormFieldType(field_type)
    except ValueError:
        return FormFieldType.TEXT


# ─── Profile ──────────────────────────────────────────────────────────────

@router.get("/profile", response_model=ProfileData)
async def get_profile_route():
    return await get_profile()


@router.put("/profile", response_model=ProfileData)
async def put_profile_route(body: ProfileData):
    await save_profile(body)
    return body


@router.get("/field-aliases")
async def get_field_aliases():
    """Alias table for the extension's client-side deterministic mapper."""
    return field_mapper.load_aliases()


# ─── Resume Matching ──────────────────────────────────────────────────────

class MatchJobRequest(BaseModel):
    url: str = ""
    company: str = ""
    title: str = ""


@router.post("/match-job")
async def match_job(body: MatchJobRequest):
    matches = await job_matcher.find_resume_matches(
        url=body.url, company=body.company, title=body.title
    )
    for m in matches:
        files = resume_parser.find_resume_files(m["output_dir"])
        m["resume_pdf_url"] = _resume_url(files["pdf"])
        m["resume_tex_available"] = files["tex"] is not None
        m["cover_letter_url"] = _resume_url(files["cover_letter"])
    return {
        "matches": matches,
        "best_match_job_id": matches[0]["job_id"] if matches else None,
    }


@router.get("/jobs")
async def list_jobs(search: str = ""):
    """All jobs with a resolvable tailored resume — backs the manual override picker."""
    jobs = await job_matcher.list_jobs_with_resumes(search=search)
    for j in jobs:
        files = resume_parser.find_resume_files(j["output_dir"])
        j["resume_pdf_url"] = _resume_url(files["pdf"])
    return jobs


@router.get("/jobs/{job_id}")
async def get_job_by_id(job_id: str):
    """
    Direct lookup for a known job — used when the extension captured the job
    in this tab (or its opener) and therefore has the exact job_id, skipping
    fuzzy match-job entirely. Returns the same shape as a match-job candidate;
    resume fields are null when the job hasn't been tailored yet.
    """
    job = await db.get_job(job_id)
    if not job:
        raise HTTPException(404, "job not found")
    output_dir = await job_matcher.resolve_output_dir(job_id)
    files = resume_parser.find_resume_files(output_dir)
    return {
        "job_id": job_id,
        "company": job.get("company", ""),
        "role": job.get("role", ""),
        "job_url": job.get("job_url", ""),
        "confidence": 1.0,
        "output_dir": output_dir,
        "resume_pdf_url": _resume_url(files["pdf"]),
        "resume_tex_available": files["tex"] is not None,
        "cover_letter_url": _resume_url(files["cover_letter"]),
        "has_tailored_resume": files["pdf"] is not None,
    }


# ─── Three-Tier Q&A ─────────────────────────────────────────────────────────

class AnswerRequest(BaseModel):
    question: str
    job_id: str = ""
    field_type: str = "text"
    options: list[dict] | None = None


@router.post("/answer")
async def answer_question(body: AnswerRequest):
    if not body.question or len(body.question.strip()) < 2:
        raise HTTPException(400, "question is required")

    resume_tex, jd_text = ("", "")
    if body.job_id:
        resume_tex, jd_text = await _load_job_context(body.job_id)

    result = await generate_grounded_answer(
        question=body.question,
        resume_tex=resume_tex,
        jd_text=jd_text,
        field_type=_resolve_field_type(body.field_type).value,
        options=body.options,
    )
    result["question"] = body.question
    return result


class SaveAnswerRequest(BaseModel):
    question: str
    answer: str
    category: str = "open_ended"
    company: str = ""


@router.post("/save-answer")
async def save_answer(request: Request, body: SaveAnswerRequest):
    if not body.question.strip() or not body.answer.strip():
        raise HTTPException(400, "question and answer are required")
    rag = _get_rag(request)
    doc_id = await rag.save(
        question=body.question,
        answer=body.answer,
        category=body.category,
        source="hitl",
        company=body.company or None,
    )
    return {"doc_id": doc_id}


# ─── Fill Plan (generic LLM fallback) ──────────────────────────────────────

class FillPlanRequest(BaseModel):
    ats: str = "generic"
    fields: list[ExtensionField]


@router.post("/fill-plan", response_model=list[FieldPlanEntry])
async def fill_plan(body: FillPlanRequest):
    if not body.fields:
        return []
    return await field_classifier.get_or_classify(body.ats, body.fields)
