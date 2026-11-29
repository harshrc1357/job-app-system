import aiosqlite
import uuid
from datetime import datetime
import os
from services.events import broadcast_event

DB_PATH = os.path.join(os.path.dirname(__file__), "jobs.db")


async def init_db():
    async with aiosqlite.connect(DB_PATH) as db:
        await db.execute("""
            CREATE TABLE IF NOT EXISTS jobs (
                id TEXT PRIMARY KEY,
                date TEXT NOT NULL,
                company TEXT NOT NULL DEFAULT '',
                role TEXT NOT NULL DEFAULT '',
                jd_text TEXT DEFAULT '',
                platform TEXT DEFAULT '',
                location TEXT DEFAULT '',
                priority TEXT DEFAULT 'Medium',
                job_url TEXT DEFAULT '',
                website_url TEXT DEFAULT '',
                app_status TEXT DEFAULT 'Not Applied',
                notes TEXT DEFAULT '',
                model TEXT DEFAULT 'deepseek/deepseek-v4-flash',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
        """)
        # Migration: add new columns to existing DBs
        for col in ["location", "job_url", "website_url"]:
            try:
                await db.execute(f"ALTER TABLE jobs ADD COLUMN {col} TEXT DEFAULT ''")
            except Exception:
                pass
        await db.execute("""
            CREATE TABLE IF NOT EXISTS tailor_tasks (
                id TEXT PRIMARY KEY,
                job_id TEXT NOT NULL,
                task_type TEXT NOT NULL,
                status TEXT DEFAULT 'pending',
                stage TEXT DEFAULT '',
                stage_pct INTEGER DEFAULT 0,
                output_path TEXT DEFAULT '',
                error_msg TEXT DEFAULT '',
                started_at TEXT DEFAULT '',
                completed_at TEXT DEFAULT '',
                FOREIGN KEY (job_id) REFERENCES jobs(id)
            )
        """)
        # ── Extension Autofill Tables ───────────────────────────────────────
        await db.execute("""
            CREATE TABLE IF NOT EXISTS profile (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                data TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
        """)
        await db.execute("""
            CREATE TABLE IF NOT EXISTS field_classification_cache (
                id TEXT PRIMARY KEY,
                ats TEXT NOT NULL,
                field_signature TEXT NOT NULL,
                plan TEXT NOT NULL,
                created_at TEXT NOT NULL,
                hit_count INTEGER DEFAULT 0,
                UNIQUE (ats, field_signature)
            )
        """)
        await db.commit()


async def cleanup_stuck_tasks():
    async with aiosqlite.connect(DB_PATH) as db:
        await db.execute(
            "UPDATE tailor_tasks SET status = 'error', error_msg = 'Task aborted due to server restart' WHERE status = 'running'"
        )
        await db.commit()


def _row_to_dict(row, description):
    return {description[i][0]: row[i] for i in range(len(description))}


async def get_jobs_by_date(date: str):
    async with aiosqlite.connect(DB_PATH) as db:
        async with db.execute(
            "SELECT * FROM jobs WHERE date = ? ORDER BY created_at", (date,)
        ) as cursor:
            rows = await cursor.fetchall()
            desc = cursor.description
            return [_row_to_dict(r, desc) for r in rows]


async def search_jobs(query: str):
    search_term = f"%{query}%"
    async with aiosqlite.connect(DB_PATH) as db:
        async with db.execute(
            """SELECT * FROM jobs 
               WHERE company LIKE ? 
                  OR role LIKE ? 
                  OR location LIKE ? 
                  OR notes LIKE ?
               ORDER BY date DESC, created_at DESC""",
            (search_term, search_term, search_term, search_term)
        ) as cursor:
            rows = await cursor.fetchall()
            desc = cursor.description
            return [_row_to_dict(r, desc) for r in rows]


async def get_job(job_id: str):
    async with aiosqlite.connect(DB_PATH) as db:
        async with db.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)) as cursor:
            row = await cursor.fetchone()
            if not row:
                return None
            return _row_to_dict(row, cursor.description)


async def create_job(date: str, data: dict):
    job_id = str(uuid.uuid4())
    now = datetime.utcnow().isoformat()
    async with aiosqlite.connect(DB_PATH) as db:
        await db.execute(
            """INSERT INTO jobs
               (id, date, company, role, jd_text, platform, location, job_url, website_url, priority, app_status, notes, model, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                job_id, date,
                data.get("company", ""), data.get("role", ""),
                data.get("jd_text", ""), data.get("platform", ""),
                data.get("location", ""), data.get("job_url", ""), data.get("website_url", ""),
                data.get("priority", "Medium"), data.get("app_status", "Not Applied"),
                data.get("notes", ""), data.get("model", "deepseek/deepseek-v4-flash"),
                now, now,
            ),
        )
        await db.commit()
    await broadcast_event("job_added", {"id": job_id})
    return job_id


async def update_job(job_id: str, data: dict):
    allowed = {"company", "role", "jd_text", "platform", "location", "job_url", "website_url", "priority", "app_status", "notes", "model"}
    updates = [(k, v) for k, v in data.items() if k in allowed]
    if not updates:
        return
    now = datetime.utcnow().isoformat()
    set_clause = ", ".join(f"{k} = ?" for k, _ in updates)
    values = [v for _, v in updates] + [now, job_id]
    async with aiosqlite.connect(DB_PATH) as db:
        await db.execute(f"UPDATE jobs SET {set_clause}, updated_at = ? WHERE id = ?", values)
        await db.commit()
    await broadcast_event("job_updated", {"id": job_id})


async def delete_job(job_id: str):
    async with aiosqlite.connect(DB_PATH) as db:
        await db.execute("DELETE FROM tailor_tasks WHERE job_id = ?", (job_id,))
        await db.execute("DELETE FROM jobs WHERE id = ?", (job_id,))
        await db.commit()
    await broadcast_event("job_deleted", {"id": job_id})


async def get_calendar_dates():
    async with aiosqlite.connect(DB_PATH) as db:
        async with db.execute("SELECT DISTINCT date FROM jobs ORDER BY date") as cursor:
            rows = await cursor.fetchall()
            return [r[0] for r in rows]


async def create_task(job_id: str, task_type: str) -> str:
    task_id = str(uuid.uuid4())
    now = datetime.utcnow().isoformat()
    async with aiosqlite.connect(DB_PATH) as db:
        await db.execute(
            """INSERT INTO tailor_tasks (id, job_id, task_type, status, started_at)
               VALUES (?, ?, ?, 'running', ?)""",
            (task_id, job_id, task_type, now),
        )
        await db.commit()
    return task_id


async def update_task(task_id: str, **kwargs):
    if not kwargs:
        return
    set_clause = ", ".join(f"{k} = ?" for k in kwargs)
    values = list(kwargs.values()) + [task_id]
    async with aiosqlite.connect(DB_PATH) as db:
        await db.execute(f"UPDATE tailor_tasks SET {set_clause} WHERE id = ?", values)
        await db.commit()


async def get_task(task_id: str):
    async with aiosqlite.connect(DB_PATH) as db:
        async with db.execute("SELECT * FROM tailor_tasks WHERE id = ?", (task_id,)) as cursor:
            row = await cursor.fetchone()
            if row is None:
                return None
            return _row_to_dict(row, cursor.description)


async def get_tasks_for_job(job_id: str):
    async with aiosqlite.connect(DB_PATH) as db:
        async with db.execute(
            "SELECT * FROM tailor_tasks WHERE job_id = ? ORDER BY started_at", (job_id,)
        ) as cursor:
            rows = await cursor.fetchall()
            desc = cursor.description
            return [_row_to_dict(r, desc) for r in rows]


async def get_all_jobs():
    async with aiosqlite.connect(DB_PATH) as db:
        async with db.execute("SELECT * FROM jobs ORDER BY date DESC, created_at") as cursor:
            rows = await cursor.fetchall()
            desc = cursor.description
            return [_row_to_dict(r, desc) for r in rows]


# ─── Profile ───────────────────────────────────────────────────────────────

async def get_profile_json() -> str | None:
    async with aiosqlite.connect(DB_PATH) as db:
        async with db.execute("SELECT data FROM profile WHERE id = 1") as cursor:
            row = await cursor.fetchone()
            return row[0] if row else None


async def save_profile_json(data_json: str):
    now = datetime.utcnow().isoformat()
    async with aiosqlite.connect(DB_PATH) as db:
        await db.execute(
            """INSERT INTO profile (id, data, updated_at) VALUES (1, ?, ?)
               ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at""",
            (data_json, now),
        )
        await db.commit()


# ─── Field Classification Cache ─────────────────────────────────────────────

async def get_cached_field_plan(ats: str, field_signature: str) -> dict | None:
    async with aiosqlite.connect(DB_PATH) as db:
        async with db.execute(
            "SELECT id, plan FROM field_classification_cache WHERE ats = ? AND field_signature = ?",
            (ats, field_signature),
        ) as cursor:
            row = await cursor.fetchone()
            if not row:
                return None
            await db.execute(
                "UPDATE field_classification_cache SET hit_count = hit_count + 1 WHERE id = ?",
                (row[0],),
            )
            await db.commit()
            return {"id": row[0], "plan": row[1]}


async def save_cached_field_plan(ats: str, field_signature: str, plan_json: str):
    entry_id = str(uuid.uuid4())
    now = datetime.utcnow().isoformat()
    async with aiosqlite.connect(DB_PATH) as db:
        await db.execute(
            """INSERT INTO field_classification_cache (id, ats, field_signature, plan, created_at, hit_count)
               VALUES (?, ?, ?, ?, ?, 0)
               ON CONFLICT(ats, field_signature) DO UPDATE SET plan = excluded.plan""",
            (entry_id, ats, field_signature, plan_json, now),
        )
        await db.commit()
