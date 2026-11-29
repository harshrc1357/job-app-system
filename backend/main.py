import logging
import os
import sys
import asyncio
from contextlib import asynccontextmanager

if sys.platform == "win32":
    asyncio.set_event_loop_policy(asyncio.WindowsProactorEventLoopPolicy())

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

import db
from routes import jobs, tailor, chat, capture, analytics, events
from routes import rag, extension
from services.openrouter import AVAILABLE_MODELS
from services.tailoring import SOURCE_FILES, OUTPUT_DIR_BASE as RESUMES_DIR
from services.rag_memory import RAGMemory

# ── Logging ──────────────────────────────────────────────────────────────────
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s  %(levelname)-8s  %(name)s — %(message)s",
    datefmt="%H:%M:%S",
)
logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    await db.init_db()
    await db.cleanup_stuck_tasks()
    logger.info("Database initialised at %s", db.DB_PATH)

    # Log source file status on startup
    logger.info("Checking resume source files…")
    for key, path in SOURCE_FILES.items():
        exists = os.path.exists(path)
        logger.info("  [%s] %s  →  %s", "OK" if exists else "MISSING", key, path)

    # Initialise RAG memory (MongoDB Atlas + Voyage AI)
    rag_memory = RAGMemory()
    await rag_memory.connect()
    await rag_memory.seed_defaults()  # No-op if already seeded
    app.state.rag = rag_memory
    logger.info("RAG memory initialised")

    yield

    # Shutdown
    await rag_memory.disconnect()
    logger.info("RAG memory disconnected")


app = FastAPI(title="Job Application System", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(jobs.router,      prefix="/api/jobs",      tags=["jobs"])
app.include_router(tailor.router,    prefix="/api/tailor",    tags=["tailor"])
app.include_router(chat.router,      prefix="/api/chat",      tags=["chat"])
app.include_router(capture.router,   prefix="/api/capture",   tags=["capture"])
app.include_router(analytics.router, prefix="/api/analytics", tags=["analytics"])
app.include_router(events.router,    prefix="/api/events",    tags=["events"])
app.include_router(rag.router,       prefix="/api/rag",       tags=["rag"])
app.include_router(extension.router, prefix="/api/extension", tags=["extension"])


@app.get("/api/models")
async def get_models():
    return AVAILABLE_MODELS


@app.get("/api/debug")
async def debug():
    """Health check — shows source file status, DB path, API key presence."""
    from dotenv import load_dotenv
    load_dotenv()
    api_key = os.getenv("OPENROUTER_API_KEY", "")
    files = {}
    for key, path in SOURCE_FILES.items():
        files[key] = {"path": path, "exists": os.path.exists(path)}

    import shutil
    return {
        "api_key_set": bool(api_key) and api_key != "your_openrouter_api_key_here",
        "api_key_prefix": api_key[:12] + "…" if api_key else "(empty)",
        "resumes_dir": RESUMES_DIR,
        "resumes_dir_exists": os.path.exists(RESUMES_DIR),
        "source_files": files,
        "pdflatex_found": bool(shutil.which("pdflatex")),
        "pandoc_found": bool(shutil.which("pandoc")),
        "db_path": db.DB_PATH,
    }


# Serve resume output files so the browser can preview PDFs
os.makedirs(RESUMES_DIR, exist_ok=True)
app.mount("/resumes-files", StaticFiles(directory=RESUMES_DIR), name="resumes")

# Serve frontend static export ONLY if a built 'out/' directory exists alongside the backend.
# In dev mode, Next.js serves itself on port 3000 — do NOT mount the raw source directory.
frontend_out_dir = os.path.join(os.path.dirname(__file__), "..", "frontend", "out")
if os.path.isdir(frontend_out_dir):
    app.mount("/", StaticFiles(directory=frontend_out_dir, html=True), name="frontend")
    logger.info("Serving built frontend from: %s", frontend_out_dir)
else:
    logger.info("Dev mode: frontend served by Next.js dev server (no built 'out/' found)")
