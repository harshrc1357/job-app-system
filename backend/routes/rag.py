"""
RAG management endpoints — list, create, edit, delete, seed, search.
"""
import logging
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

logger = logging.getLogger(__name__)
router = APIRouter()


def _get_rag(request: Request):
    rag = getattr(request.app.state, "rag", None)
    if rag is None:
        raise HTTPException(503, "RAG memory not initialised")
    return rag


class RAGEntryCreate(BaseModel):
    question: str
    answer: str
    category: str = "open_ended"


class RAGEntryUpdate(BaseModel):
    answer: str


@router.get("/stats")
async def rag_stats(request: Request):
    """Return RAG stats — total entries, by category, threshold config."""
    rag = _get_rag(request)
    return await rag.get_stats()


@router.get("/entries")
async def list_entries(
    request: Request,
    skip: int = 0,
    limit: int = 100,
    category: str | None = None,
):
    """List all RAG Q&A entries, optionally filtered by category."""
    rag = _get_rag(request)
    return await rag.get_all_entries(skip=skip, limit=limit, category=category)


@router.post("/entries")
async def create_entry(request: Request, body: RAGEntryCreate):
    """Manually add a new Q&A pair to RAG memory."""
    rag = _get_rag(request)
    doc_id = await rag.save(
        question=body.question,
        answer=body.answer,
        category=body.category,
        source="manual",
    )
    return {"id": doc_id}


@router.put("/entries/{entry_id}")
async def update_entry(request: Request, entry_id: str, body: RAGEntryUpdate):
    """Update the answer for an existing RAG entry."""
    rag = _get_rag(request)
    await rag.update_answer(entry_id, body.answer)
    return {"ok": True}


@router.delete("/entries/{entry_id}")
async def delete_entry(request: Request, entry_id: str):
    """Delete a RAG entry."""
    rag = _get_rag(request)
    await rag.delete_entry(entry_id)
    return {"ok": True}


@router.post("/seed")
async def seed_rag(request: Request):
    """
    Force re-seed the RAG with default personal data.
    WARNING: only seeds if collection is currently empty.
    """
    rag = _get_rag(request)
    await rag.seed_defaults()
    stats = await rag.get_stats()
    return {"seeded": True, "stats": stats}


@router.get("/search")
async def search_rag(request: Request, q: str):
    """
    Test-search the RAG. Returns best match with score.
    Useful for debugging threshold behaviour.
    """
    if not q or len(q) < 3:
        raise HTTPException(400, "Query must be at least 3 characters")
    rag = _get_rag(request)
    result = await rag.search(q)
    if not result:
        return {"found": False}
    return {
        "found": True,
        "question": result.question,
        "answer": result.answer,
        "score": result.score,
        "category": result.category,
        "tier": (
            "auto_fill" if result.score > 0.88
            else "llm_assist" if result.score >= 0.70
            else "hitl"
        ),
    }
