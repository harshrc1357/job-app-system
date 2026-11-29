import asyncio
from fastapi import APIRouter
from pydantic import BaseModel
from datetime import date as Date

import db
from services.intent import parse_intent
from services import tailoring
from routes.tailor import _run_task

router = APIRouter()


class ChatRequest(BaseModel):
    message: str
    date: str
    model: str = "deepseek/deepseek-v4-flash"


@router.post("")
async def chat(body: ChatRequest):
    jobs = await db.get_jobs_by_date(body.date)
    intent_result = await parse_intent(body.message, jobs, body.model)
    intent = intent_result.get("intent", "unknown")
    company = intent_result.get("company")
    queued = []
    response_text = ""

    if intent == "tailor_all_today":
        for job in jobs:
            task_id = await db.create_task(job["id"], "resume")
            asyncio.create_task(_run_task(tailoring.tailor_resume, job, task_id))
            queued.append({"job": f"{job['company']} — {job['role']}", "task_id": task_id, "type": "resume"})
        response_text = f"⚡ Queued resume tailoring for {len(queued)} job(s): " + ", ".join(j["job"] for j in queued)

    elif intent == "tailor_all_pending":
        # Find jobs with no resume task
        for job in jobs:
            tasks = await db.get_tasks_for_job(job["id"])
            has_resume = any(t["task_type"] == "resume" and t["status"] == "done" for t in tasks)
            if not has_resume:
                task_id = await db.create_task(job["id"], "resume")
                asyncio.create_task(_run_task(tailoring.tailor_resume, job, task_id))
                queued.append({"job": f"{job['company']} — {job['role']}", "task_id": task_id, "type": "resume"})
        if queued:
            response_text = f"⚡ Queued {len(queued)} pending resume(s): " + ", ".join(j["job"] for j in queued)
        else:
            response_text = "✅ All jobs today already have tailored resumes."

    elif intent == "tailor_specific" and company:
        matched = [j for j in jobs if company.lower() in j["company"].lower()]
        for job in matched:
            task_id = await db.create_task(job["id"], "resume")
            asyncio.create_task(_run_task(tailoring.tailor_resume, job, task_id))
            queued.append({"job": f"{job['company']} — {job['role']}", "task_id": task_id, "type": "resume"})
        if queued:
            response_text = f"⚡ Queued resume for: " + ", ".join(j["job"] for j in queued)
        else:
            response_text = f"❌ No job found for '{company}' today."

    elif intent == "cover_letter_for" and company:
        matched = [j for j in jobs if company.lower() in j["company"].lower()]
        for job in matched:
            task_id = await db.create_task(job["id"], "cover_letter")
            asyncio.create_task(_run_task(tailoring.tailor_cover_letter, job, task_id))
            queued.append({"job": f"{job['company']} — {job['role']}", "task_id": task_id, "type": "cover_letter"})
        if queued:
            response_text = f"✉️ Queued cover letter for: " + ", ".join(j["job"] for j in queued)
        else:
            response_text = f"❌ No job found for '{company}' today."

    elif intent == "email_for" and company:
        matched = [j for j in jobs if company.lower() in j["company"].lower()]
        for job in matched:
            task_id = await db.create_task(job["id"], "email")
            asyncio.create_task(_run_task(tailoring.tailor_hr_email, job, task_id))
            queued.append({"job": f"{job['company']} — {job['role']}", "task_id": task_id, "type": "email"})
        if queued:
            response_text = f"📧 Queued HR email for: " + ", ".join(j["job"] for j in queued)
        else:
            response_text = f"❌ No job found for '{company}' today."

    elif intent == "status_today":
        lines = []
        for job in jobs:
            tasks = await db.get_tasks_for_job(job["id"])
            done = [t["task_type"] for t in tasks if t["status"] == "done"]
            running = [t["task_type"] for t in tasks if t["status"] == "running"]
            parts = []
            if done:
                parts.append("✅ " + ", ".join(done))
            if running:
                parts.append("⏳ " + ", ".join(running))
            status_str = " | ".join(parts) if parts else "⬜ Not started"
            lines.append(f"**{job['company']} — {job['role']}**: {status_str}")
        response_text = "\n".join(lines) if lines else "No jobs added today yet."

    else:
        response_text = (
            "I can help you with:\n"
            "• *'Tailor all jobs today'* — resume for every job\n"
            "• *'Tailor resume for [Company]'* — specific job\n"
            "• *'Cover letter for [Company]'*\n"
            "• *'HR email for [Company]'*\n"
            "• *'Status of today's jobs'*"
        )

    return {"response": response_text, "actions": queued}
