from fastapi import APIRouter
import aiosqlite
from db import DB_PATH
import urllib.parse
from collections import defaultdict

router = APIRouter()

@router.get("/summary")
async def get_analytics_summary(days: int = 30):
    async with aiosqlite.connect(DB_PATH) as db:
        
        # Build date filter
        date_filter = ""
        task_date_filter = ""
        params = ()
        if days > 0:
            date_filter = f"WHERE date >= date('now', '-{days} days')"
            task_date_filter = f"WHERE status = 'done' AND date(started_at) >= date('now', '-{days} days')"
        else:
            task_date_filter = "WHERE status = 'done'"

        # 1. Total Stats
        async with db.execute(f"SELECT COUNT(*) FROM jobs {date_filter}", params) as cur:
            total_jobs = (await cur.fetchone())[0]
            
        app_status_filter = "app_status != 'Not Applied'"
        if date_filter: app_status_filter += f" AND date >= date('now', '-{days} days')"
        async with db.execute(f"SELECT COUNT(*) FROM jobs WHERE {app_status_filter}", params) as cur:
            total_applied = (await cur.fetchone())[0]

        int_status_filter = "app_status IN ('Interviewing', 'Offer')"
        if date_filter: int_status_filter += f" AND date >= date('now', '-{days} days')"
        async with db.execute(f"SELECT COUNT(*) FROM jobs WHERE {int_status_filter}", params) as cur:
            total_interviews = (await cur.fetchone())[0]

        # 2. Source Distribution (use the 'platform' column directly)
        platform_filter = "platform != '' AND platform IS NOT NULL"
        if date_filter: platform_filter += f" AND date >= date('now', '-{days} days')"
        
        async with db.execute(f"""
            SELECT platform, COUNT(*) as count
            FROM jobs
            WHERE {platform_filter}
            GROUP BY platform
        """, params) as cur:
            platform_rows = await cur.fetchall()
            
        source_counts = {r[0]: r[1] for r in platform_rows}
        
        # Sort and format for Recharts
        sorted_sources = sorted(source_counts.items(), key=lambda x: x[1], reverse=True)
        platforms = [{"name": k, "value": v} for k, v in sorted_sources]

        # 3. AI Tasks (done)
        async with db.execute(f"""
            SELECT task_type, COUNT(*) as count 
            FROM tailor_tasks 
            {task_date_filter} 
            GROUP BY task_type
        """, params) as cur:
            task_rows = await cur.fetchall()
            ai_tasks = [{"name": r[0], "value": r[1]} for r in task_rows]

        # 4. Daily Activity (Heatmap/Line Chart)
        # We group by the 'date' column (which stores the YYYY-MM-DD date the job is assigned to)
        async with db.execute("""
            SELECT date, 
                   COUNT(*) as jobs_tracked,
                   SUM(CASE WHEN app_status != 'Not Applied' THEN 1 ELSE 0 END) as jobs_applied
            FROM jobs
            GROUP BY date
            ORDER BY date ASC
        """) as cur:
            daily_rows = await cur.fetchall()
            daily_activity = [{"date": r[0], "tracked": r[1], "applied": r[2]} for r in daily_rows]

        return {
            "totals": {
                "tracked": total_jobs,
                "applied": total_applied,
                "interviews": total_interviews
            },
            "platforms": platforms,
            "ai_tasks": ai_tasks,
            "daily_activity": daily_activity
        }
