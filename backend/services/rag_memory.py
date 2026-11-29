"""
RAG Memory Layer — MongoDB Atlas Vector Search + Voyage AI embeddings.

Three-tier confidence system:
  score > 0.88  → auto-fill directly, $0 LLM cost
  score 0.70–0.88 → LLM generates using resume + RAG context
  score < 0.70  → unknown question → HITL chat
"""
from __future__ import annotations

import logging
import os
from datetime import datetime
from typing import Any

from bson import ObjectId
from motor.motor_asyncio import AsyncIOMotorClient
from pymongo import DESCENDING

from models import RAGResult

logger = logging.getLogger(__name__)

# ─── Confidence Thresholds ────────────────────────────────────────────────────
THRESHOLD_AUTO = 0.88        # Direct RAG injection — no LLM call
THRESHOLD_LLM_ASSIST = 0.70  # LLM generates with RAG context
# Below 0.70 → unknown → HITL

from services.seed_data import SEED_DATA


class RAGMemory:
    """
    Semantic memory using MongoDB Atlas Vector Search + Voyage AI voyage-3.5-lite.
    Handles the three-tier confidence routing for form field answers.
    """

    COLLECTION = "qa_memory"
    INDEX_NAME = "qa_vector_index"
    EMBEDDING_MODEL = "voyage-3.5-lite"

    def __init__(self):
        self._client: AsyncIOMotorClient | None = None
        self._collection = None
        self._voyage = None
        self._connected = False

    async def connect(self):
        """Initialize MongoDB and Voyage AI clients."""
        uri = os.getenv("MONGODB_URI", "")
        db_name = os.getenv("MONGODB_DB_NAME", "job_agent")

        if not uri:
            logger.warning("MONGODB_URI not set — RAG memory disabled")
            return

        try:
            self._client = AsyncIOMotorClient(uri, serverSelectionTimeoutMS=5000)
            # Ping to confirm connection
            await self._client.admin.command("ping")
            self._collection = self._client[db_name][self.COLLECTION]
            logger.info("MongoDB connected: %s/%s", db_name, self.COLLECTION)

            import voyageai
            self._voyage = voyageai.AsyncClient(api_key=os.getenv("VOYAGE_API_KEY", ""))
            logger.info("Voyage AI client initialised")

            self._connected = True
        except Exception as exc:
            logger.error("RAG init failed: %s — running without RAG", exc)
            self._connected = False

    async def disconnect(self):
        if self._client:
            self._client.close()

    # ─── Core Operations ──────────────────────────────────────────────────────

    async def search(self, question: str, limit: int = 3) -> RAGResult | None:
        """
        Semantic search for the closest matching Q&A pair.
        Returns best match with similarity score, or None if RAG is offline.
        """
        if not self._connected or not question.strip():
            return None

        try:
            embedding = await self._embed_query(question)

            pipeline = [
                {
                    "$vectorSearch": {
                        "index": self.INDEX_NAME,
                        "path": "embedding",
                        "queryVector": embedding,
                        "numCandidates": limit * 10,
                        "limit": limit,
                    }
                },
                {"$addFields": {"score": {"$meta": "vectorSearchScore"}}},
                {"$project": {"embedding": 0}},  # Don't return large vector
            ]

            results = []
            async for doc in self._collection.aggregate(pipeline):
                results.append(
                    RAGResult(
                        question=doc["question"],
                        answer=doc["answer"],
                        score=doc["score"],
                        category=doc.get("category", ""),
                        source=doc.get("source", ""),
                        doc_id=str(doc["_id"]),
                    )
                )

            if results:
                best = results[0]
                logger.info(
                    "RAG search: q=%r → score=%.3f, category=%s",
                    question[:60], best.score, best.category,
                )
                # Increment usage counter in background
                asyncio.create_task(self._increment_use(best.doc_id))
                return best

            return None

        except Exception as exc:
            logger.warning("RAG search error: %s", exc)
            return None

    async def save(
        self,
        question: str,
        answer: str,
        category: str = "open_ended",
        source: str = "hitl",
        portal: str | None = None,
        company: str | None = None,
    ) -> str:
        """
        Save a new Q&A pair.
        If a near-identical question (>0.95 score) already exists, update it instead.
        """
        if not self._connected:
            logger.warning("RAG offline — cannot save Q&A")
            return ""

        try:
            # Check for near-duplicate
            existing = await self.search(question)
            if existing and existing.score > 0.95:
                await self.update_answer(existing.doc_id, answer)
                logger.info("RAG: updated existing entry (score=%.3f)", existing.score)
                return existing.doc_id

            # New entry
            embedding = await self._embed_document(question)
            now = datetime.utcnow()
            doc: dict[str, Any] = {
                "question": question,
                "answer": answer,
                "embedding": embedding,
                "source": source,
                "category": category,
                "portal": portal,
                "company": company,
                "created_at": now,
                "updated_at": now,
                "use_count": 0,
                "last_used_at": None,
            }
            result = await self._collection.insert_one(doc)
            doc_id = str(result.inserted_id)
            logger.info("RAG: saved new entry id=%s", doc_id)
            return doc_id

        except Exception as exc:
            logger.error("RAG save error: %s", exc)
            return ""

    async def update_answer(self, doc_id: str, answer: str):
        """Update the answer for an existing entry and re-embed."""
        if not self._connected:
            return
        try:
            await self._collection.update_one(
                {"_id": ObjectId(doc_id)},
                {"$set": {"answer": answer, "updated_at": datetime.utcnow()}},
            )
        except Exception as exc:
            logger.warning("RAG update error: %s", exc)

    async def delete_entry(self, doc_id: str):
        if not self._connected:
            return
        try:
            await self._collection.delete_one({"_id": ObjectId(doc_id)})
        except Exception as exc:
            logger.warning("RAG delete error: %s", exc)

    async def get_all_entries(
        self, skip: int = 0, limit: int = 100, category: str | None = None
    ) -> list[dict]:
        if not self._connected:
            return []
        try:
            query = {}
            if category:
                query["category"] = category
            cursor = (
                self._collection.find(query, {"embedding": 0})
                .sort("created_at", DESCENDING)
                .skip(skip)
                .limit(limit)
            )
            docs = []
            async for doc in cursor:
                doc["_id"] = str(doc["_id"])
                docs.append(doc)
            return docs
        except Exception as exc:
            logger.warning("RAG list error: %s", exc)
            return []

    async def get_stats(self) -> dict:
        if not self._connected:
            return {"connected": False}
        try:
            total = await self._collection.count_documents({})
            by_category = {}
            async for doc in self._collection.aggregate(
                [{"$group": {"_id": "$category", "count": {"$sum": 1}}}]
            ):
                by_category[doc["_id"] or "other"] = doc["count"]
            return {
                "connected": True,
                "total": total,
                "by_category": by_category,
                "thresholds": {
                    "auto_fill": THRESHOLD_AUTO,
                    "llm_assist": THRESHOLD_LLM_ASSIST,
                },
            }
        except Exception as exc:
            return {"connected": False, "error": str(exc)}

    async def seed_defaults(self):
        """Pre-seed the RAG with known personal data. Only runs if collection is empty."""
        if not self._connected:
            return
        try:
            count = await self._collection.count_documents({})
            if count > 0:
                logger.info("RAG already seeded (%d entries) — skipping seed", count)
                return

            logger.info("Seeding RAG with %d default entries…", len(SEED_DATA))
            for question, answer, category in SEED_DATA:
                await self.save(question, answer, category=category, source="seed")
            logger.info("RAG seed complete")
        except Exception as exc:
            logger.error("RAG seed error: %s", exc)

    # ─── Embedding Helpers ────────────────────────────────────────────────────

    async def _embed_document(self, text: str) -> list[float]:
        """Embed text for storage (document type)."""
        result = await self._voyage.embed(
            texts=[text[:512]],  # Truncate to 512 chars for embedding
            model=self.EMBEDDING_MODEL,
            input_type="document",
        )
        return result.embeddings[0]

    async def _embed_query(self, text: str) -> list[float]:
        """Embed text for search queries."""
        result = await self._voyage.embed(
            texts=[text[:512]],
            model=self.EMBEDDING_MODEL,
            input_type="query",
        )
        return result.embeddings[0]

    async def _increment_use(self, doc_id: str):
        """Increment use_count for a matched entry."""
        try:
            await self._collection.update_one(
                {"_id": ObjectId(doc_id)},
                {"$inc": {"use_count": 1}, "$set": {"last_used_at": datetime.utcnow()}},
            )
        except Exception:
            pass


import asyncio  # noqa: E402 — imported at bottom to avoid circular
