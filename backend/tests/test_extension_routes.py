import db
from services import job_matcher, profile_store


class TestProfileRoutes:
    def test_get_profile_returns_seeded_defaults(self, client):
        resp = client.get("/api/extension/profile")
        assert resp.status_code == 200
        body = resp.json()
        # Compares against whichever seed file is active (real local data or
        # the tracked placeholder) instead of a hardcoded personal value.
        assert body["identity"]["email"] == profile_store.default_profile().identity.email

    def test_put_profile_persists_changes(self, client):
        resp = client.get("/api/extension/profile")
        profile = resp.json()
        profile["identity"]["city"] = "San Francisco"

        put_resp = client.put("/api/extension/profile", json=profile)
        assert put_resp.status_code == 200
        assert put_resp.json()["identity"]["city"] == "San Francisco"

        get_resp = client.get("/api/extension/profile")
        assert get_resp.json()["identity"]["city"] == "San Francisco"

    def test_get_profile_defaults_custom_answers_to_empty_list(self, client):
        # Backward compatible: a profile saved before this field existed still
        # loads, with custom_answers defaulting to [].
        assert client.get("/api/extension/profile").json()["custom_answers"] == []

    def test_put_profile_persists_custom_answers(self, client):
        profile = client.get("/api/extension/profile").json()
        profile["custom_answers"] = [
            {"label": "Are you at least 18 years old?", "answer": "Yes"},
            {"label": "Do you have a valid driver's license?", "answer": "Yes"},
        ]
        put_resp = client.put("/api/extension/profile", json=profile)
        assert put_resp.status_code == 200

        saved = client.get("/api/extension/profile").json()["custom_answers"]
        assert saved == profile["custom_answers"]


class TestFieldAliasesRoute:
    def test_returns_alias_list(self, client):
        resp = client.get("/api/extension/field-aliases")
        assert resp.status_code == 200
        aliases = resp.json()
        assert isinstance(aliases, list)
        assert any(a["profile_path"] == "identity.first_name" for a in aliases)


class TestMatchJobRoute:
    async def test_match_job_returns_ranked_candidates(self, client, tmp_path, monkeypatch):
        monkeypatch.setattr(job_matcher, "RESUMES_DIR", str(tmp_path))

        job_id = await db.create_job("2026-07-07", {
            "company": "Amigo AI", "role": "Applied AI Engineer",
            "job_url": "https://jobs.ashbyhq.com/amigo/123",
        })
        task_id = await db.create_task(job_id, "resume")
        out = tmp_path / "amigo-resume"
        out.mkdir()
        (out / "Alex_Morgan_Resume.pdf").write_bytes(b"%PDF fake")
        await db.update_task(task_id, status="done", output_path=str(out), completed_at="now")

        resp = client.post("/api/extension/match-job", json={
            "url": "https://jobs.ashbyhq.com/amigo/123", "company": "Amigo AI", "title": "Applied AI Engineer",
        })
        assert resp.status_code == 200
        body = resp.json()
        assert body["best_match_job_id"] == job_id
        assert body["matches"][0]["confidence"] == 1.0
        assert body["matches"][0]["resume_pdf_url"] == "/resumes-files/amigo-resume/Alex_Morgan_Resume.pdf"

    def test_match_job_with_no_jobs_returns_empty(self, client):
        resp = client.post("/api/extension/match-job", json={"url": "", "company": "Nobody", "title": "Nothing"})
        assert resp.status_code == 200
        assert resp.json() == {"matches": [], "best_match_job_id": None}


class TestGetJobByIdRoute:
    async def test_returns_job_with_resume_when_tailored(self, client, tmp_path, monkeypatch):
        monkeypatch.setattr(job_matcher, "RESUMES_DIR", str(tmp_path))
        job_id = await db.create_job("2026-07-10", {"company": "Amigo AI", "role": "Applied AI Engineer"})
        task_id = await db.create_task(job_id, "resume")
        out = tmp_path / "amigo-direct"
        out.mkdir()
        (out / "Alex_Morgan_Resume.pdf").write_bytes(b"%PDF fake")
        await db.update_task(task_id, status="done", output_path=str(out), completed_at="now")

        resp = client.get(f"/api/extension/jobs/{job_id}")
        assert resp.status_code == 200
        body = resp.json()
        assert body["job_id"] == job_id
        assert body["confidence"] == 1.0
        assert body["has_tailored_resume"] is True
        assert body["resume_pdf_url"] == "/resumes-files/amigo-direct/Alex_Morgan_Resume.pdf"

    async def test_returns_job_without_resume_when_not_tailored(self, client):
        job_id = await db.create_job("2026-07-10", {"company": "Fresh Co", "role": "Engineer"})
        resp = client.get(f"/api/extension/jobs/{job_id}")
        assert resp.status_code == 200
        body = resp.json()
        assert body["company"] == "Fresh Co"
        assert body["has_tailored_resume"] is False
        assert body["resume_pdf_url"] is None

    def test_unknown_job_id_returns_404(self, client):
        resp = client.get("/api/extension/jobs/nonexistent-id")
        assert resp.status_code == 404


class TestAnswerRoute:
    def test_no_context_skips_without_llm(self, client):
        """No job_id => no resume/JD context => skip, no RAG, no LLM call."""
        resp = client.post("/api/extension/answer", json={"question": "Some truly novel question?"})
        assert resp.status_code == 200
        body = resp.json()
        assert body["tier"] == "skip"
        assert body["answer"] == ""

    def test_rejects_short_question(self, client):
        resp = client.post("/api/extension/answer", json={"question": "?"})
        assert resp.status_code == 400

    def test_accepts_field_type_and_options(self, client):
        """AnswerRequest fields (field_type/options) are accepted and, with
        no job_id (no resume/JD context), fall through to skip without an
        LLM call."""
        resp = client.post("/api/extension/answer", json={
            "question": "Which country are you a citizen of?",
            "field_type": "select",
            "options": [{"value": "US", "text": "United States"}],
        })
        assert resp.status_code == 200
        body = resp.json()
        assert body["tier"] == "skip"
        assert body["answer"] == ""


class TestSaveAnswerRoute:
    def test_saves_to_rag(self, client, fake_rag):
        resp = client.post("/api/extension/save-answer", json={
            "question": "What's your favorite framework?", "answer": "FastAPI", "category": "open_ended",
        })
        assert resp.status_code == 200
        assert resp.json()["doc_id"] == "fake-0"
        assert fake_rag.saved[0]["answer"] == "FastAPI"

    def test_rejects_empty_answer(self, client):
        resp = client.post("/api/extension/save-answer", json={"question": "Q?", "answer": "  "})
        assert resp.status_code == 400


class TestFillPlanRoute:
    def test_deterministic_field_classified_without_llm(self, client):
        resp = client.post("/api/extension/fill-plan", json={
            "ats": "greenhouse",
            "fields": [{"label": "First Name", "field_type": "text"}],
        })
        assert resp.status_code == 200
        plan = resp.json()
        assert plan[0]["action"] == "profile"
        assert plan[0]["profile_path"] == "identity.first_name"

    def test_file_upload_field_classified_as_static(self, client):
        resp = client.post("/api/extension/fill-plan", json={
            "ats": "lever",
            "fields": [{"label": "Resume/CV", "field_type": "file"}],
        })
        assert resp.status_code == 200
        plan = resp.json()
        assert plan[0]["action"] == "static"
        assert plan[0]["static_value"] == "file_upload:resume"

    def test_empty_fields_returns_empty_plan(self, client):
        resp = client.post("/api/extension/fill-plan", json={"ats": "generic", "fields": []})
        assert resp.status_code == 200
        assert resp.json() == []
