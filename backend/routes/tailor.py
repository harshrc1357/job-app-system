import asyncio
import json
import logging
import aiosqlite
from typing import Dict

from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

import db
from services import tailoring, events

logger = logging.getLogger(__name__)
router = APIRouter()

# In-memory registry: task_id -> asyncio.Queue
_task_queues: Dict[str, asyncio.Queue] = {}

# Cap concurrent tailoring pipelines. Each pipeline keeps a pdflatex process
# busy for most of its lifetime (compile + over/underfill recompile loops), so
# unbounded fan-out pins every CPU core and can thermally shut down a laptop.
MAX_CONCURRENT_TASKS = 2
_task_semaphore = asyncio.Semaphore(MAX_CONCURRENT_TASKS)


async def _make_progress_cb(task_id: str):
    async def progress_cb(stage: str, pct: int):
        status = "running" if pct < 100 else "done"
        await db.update_task(task_id, stage=stage, stage_pct=pct, status=status)

        broadcast_data: dict = {"task_id": task_id, "stage": stage, "pct": pct}
        if pct == 100:
            task = await db.get_task(task_id)
            if task and task.get("output_path"):
                broadcast_data["output_path"] = task["output_path"]

        if task_id in _task_queues:
            await _task_queues[task_id].put({k: v for k, v in broadcast_data.items() if k != "task_id"})
        await events.broadcast_event("task_progress", broadcast_data)
    return progress_cb


async def _run_task(fn, job: dict, task_id: str):
    cb = await _make_progress_cb(task_id)
    try:
        if _task_semaphore.locked():
            await cb("Queued (waiting for a free slot)", 1)
        async with _task_semaphore:
            logger.info(f"Starting task {task_id} ({fn.__name__}) for job {job.get('company')} — {job.get('role')}")
            await fn(job, task_id, cb)
            logger.info(f"Task {task_id} completed successfully")
    except Exception as e:
        err = str(e)
        logger.exception(f"Task {task_id} FAILED: {err}")
        await db.update_task(task_id, status="error", error_msg=err)
        if task_id in _task_queues:
            await _task_queues[task_id].put({"error": err, "pct": 0})
        await events.broadcast_event("task_error", {"task_id": task_id, "error": err})


class StartRequest(BaseModel):
    model: str = ""


async def _get_job_with_model(job_id: str, model: str) -> dict:
    """Fetch job and override model if provided in the request."""
    job = await db.get_job(job_id)
    if not job:
        raise HTTPException(404, "Job not found")
    if model and job.get("model") != model:
        await db.update_job(job_id, {"model": model})
        job["model"] = model
    return job


@router.post("/{job_id}/resume")
async def start_resume(job_id: str, body: StartRequest = StartRequest()):
    job = await _get_job_with_model(job_id, body.model)
    task_id = await db.create_task(job_id, "resume")
    asyncio.create_task(_run_task(tailoring.tailor_resume, job, task_id))
    return {"task_id": task_id}


@router.post("/{job_id}/cover-letter")
async def start_cover_letter(job_id: str, body: StartRequest = StartRequest()):
    job = await _get_job_with_model(job_id, body.model)
    task_id = await db.create_task(job_id, "cover_letter")
    asyncio.create_task(_run_task(tailoring.tailor_cover_letter, job, task_id))
    return {"task_id": task_id}


@router.post("/{job_id}/email")
async def start_email(job_id: str, body: StartRequest = StartRequest()):
    job = await _get_job_with_model(job_id, body.model)
    task_id = await db.create_task(job_id, "email")
    asyncio.create_task(_run_task(tailoring.tailor_hr_email, job, task_id))
    return {"task_id": task_id}


@router.get("/stream/{task_id}")
async def stream_task(task_id: str):
    """SSE endpoint. Registers queue FIRST, then checks DB — prevents race condition."""

    async def generate():
        # Register the queue BEFORE checking DB so we don't miss an update
        queue: asyncio.Queue = asyncio.Queue()
        _task_queues[task_id] = queue
        logger.info(f"SSE client connected for task {task_id}")

        try:
            # Now check DB — if task already finished before queue was registered, deliver immediately
            async with aiosqlite.connect(db.DB_PATH) as conn:
                async with conn.execute(
                    "SELECT status, stage, stage_pct, output_path, error_msg FROM tailor_tasks WHERE id = ?",
                    (task_id,),
                ) as cursor:
                    row = await cursor.fetchone()

            if row:
                status, stage, pct, output_path, error_msg = row

                if status == "done":
                    logger.info(f"Task {task_id} already done — delivering immediately")
                    yield f"data: {json.dumps({'stage': 'Done', 'pct': 100, 'output_path': output_path})}\n\n"
                    return

                if status == "error":
                    logger.warning(f"Task {task_id} already errored — delivering immediately: {error_msg}")
                    yield f"data: {json.dumps({'error': error_msg or 'Unknown error', 'pct': 0})}\n\n"
                    return

                # Task is running — send current progress so bar isn't stuck at 0%
                if pct and pct > 0:
                    yield f"data: {json.dumps({'stage': stage, 'pct': pct})}\n\n"

            # Stream live updates
            while True:
                try:
                    update = await asyncio.wait_for(queue.get(), timeout=300.0)

                    # Enrich done events with output path from DB
                    if update.get("pct") == 100 and "output_path" not in update:
                        async with aiosqlite.connect(db.DB_PATH) as conn:
                            async with conn.execute(
                                "SELECT output_path FROM tailor_tasks WHERE id = ?", (task_id,)
                            ) as cursor:
                                r = await cursor.fetchone()
                                if r:
                                    update["output_path"] = r[0]

                    yield f"data: {json.dumps(update)}\n\n"

                    if update.get("pct") == 100 or "error" in update:
                        logger.info(f"SSE stream for task {task_id} complete")
                        break

                except asyncio.TimeoutError:
                    yield f"data: {json.dumps({'heartbeat': True})}\n\n"

        finally:
            _task_queues.pop(task_id, None)

    return StreamingResponse(
        generate(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
            "Connection": "keep-alive",
        },
    )


@router.get("/job/{job_id}/tasks")
async def get_job_tasks(job_id: str):
    return await db.get_tasks_for_job(job_id)
