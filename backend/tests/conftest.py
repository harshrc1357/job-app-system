import os
import sys

BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

import pytest

import db


class FakeRAG:
    """Stand-in for RAGMemory — no Mongo/Voyage credentials needed in tests."""

    def __init__(self):
        self.next_result = None
        self.saved = []
        self._connected = True

    async def search(self, question, limit=3):
        return self.next_result

    async def save(self, question, answer, category="open_ended", source="hitl",
                    portal=None, company=None):
        doc_id = f"fake-{len(self.saved)}"
        self.saved.append({
            "question": question, "answer": answer, "category": category,
            "source": source, "company": company, "doc_id": doc_id,
        })
        return doc_id

    async def get_stats(self):
        return {"connected": True, "total": len(self.saved)}


@pytest.fixture
async def test_db(tmp_path, monkeypatch):
    """Point db.DB_PATH at an isolated temp sqlite file for this test."""
    db_path = str(tmp_path / "test_jobs.db")
    monkeypatch.setattr(db, "DB_PATH", db_path)
    await db.init_db()
    return db_path


@pytest.fixture
def fake_rag():
    return FakeRAG()


@pytest.fixture
async def client(test_db, fake_rag, monkeypatch):
    """FastAPI TestClient wired to the isolated test DB and a FakeRAG.

    MONGODB_URI is force-cleared so the real RAGMemory instance created during
    the app's lifespan never attempts a live Mongo connection in tests — it's
    swapped for FakeRAG immediately after startup anyway.
    """
    monkeypatch.setenv("MONGODB_URI", "")
    from fastapi.testclient import TestClient
    import main

    with TestClient(main.app) as c:
        main.app.state.rag = fake_rag
        yield c
