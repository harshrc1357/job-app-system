import os

import db
from services import job_matcher


class TestScoreJobMatch:
    def test_exact_url_match_scores_one(self):
        job = {"job_url": "https://boards.greenhouse.io/acme/jobs/123", "company": "Acme", "role": "Engineer"}
        score = job_matcher.score_job_match(
            job, url="https://boards.greenhouse.io/acme/jobs/123", company="", title=""
        )
        assert score == 1.0

    def test_url_match_ignores_trailing_slash(self):
        job = {"job_url": "https://acme.com/jobs/1/", "company": "Acme", "role": "Engineer"}
        score = job_matcher.score_job_match(job, url="https://acme.com/jobs/1", company="", title="")
        assert score == 1.0

    def test_close_company_and_title_scores_high(self):
        job = {"job_url": "", "company": "Amigo AI", "role": "Applied AI Engineer"}
        score = job_matcher.score_job_match(job, url="", company="Amigo AI", title="Applied AI Engineer")
        assert score > 0.8

    def test_unrelated_job_scores_low(self):
        job = {"job_url": "", "company": "Totally Different Corp", "role": "Plumber"}
        score = job_matcher.score_job_match(job, url="", company="Amigo AI", title="Applied AI Engineer")
        assert score < 0.3

    def test_no_context_scores_zero(self):
        job = {"job_url": "", "company": "Acme", "role": "Engineer"}
        assert job_matcher.score_job_match(job) == 0.0

    def test_score_is_capped_below_one_for_fuzzy_match(self):
        job = {"job_url": "", "company": "Amigo AI", "role": "Applied AI Engineer"}
        score = job_matcher.score_job_match(job, url="", company="Amigo AI", title="Applied AI Engineer")
        assert score <= 0.95


async def _make_job_with_resume(tmp_path, company="Amigo AI", role="Applied AI Engineer", job_url=""):
    job_id = await db.create_job("2026-07-07", {
        "company": company, "role": role, "job_url": job_url, "jd_text": "We build agents.",
    })
    task_id = await db.create_task(job_id, "resume")
    output_dir = tmp_path / f"{company.lower()}-resume"
    output_dir.mkdir()
    (output_dir / "Alex_Morgan_Resume.pdf").write_bytes(b"%PDF-1.4 fake")
    (output_dir / "Alex_Morgan_Resume.tex").write_text("\\documentclass{article}")
    await db.update_task(task_id, status="done", output_path=str(output_dir), completed_at="now")
    return job_id, str(output_dir)


class TestResolveOutputDir:
    async def test_resolves_completed_resume_task_dir(self, test_db, tmp_path, monkeypatch):
        monkeypatch.setattr(job_matcher, "RESUMES_DIR", str(tmp_path))
        job_id, output_dir = await _make_job_with_resume(tmp_path)
        resolved = await job_matcher.resolve_output_dir(job_id)
        assert resolved == output_dir

    async def test_returns_none_for_job_with_no_tasks(self, test_db, tmp_path, monkeypatch):
        monkeypatch.setattr(job_matcher, "RESUMES_DIR", str(tmp_path))
        job_id = await db.create_job("2026-07-07", {"company": "NoResume Inc", "role": "X"})
        assert await job_matcher.resolve_output_dir(job_id) is None

    async def test_ignores_paths_outside_resumes_dir(self, test_db, tmp_path, monkeypatch):
        # RESUMES_DIR points elsewhere than where the task's output_path lives.
        other_dir = tmp_path / "outside"
        other_dir.mkdir()
        resumes_dir = tmp_path / "resumes"
        resumes_dir.mkdir()
        monkeypatch.setattr(job_matcher, "RESUMES_DIR", str(resumes_dir))

        job_id = await db.create_job("2026-07-07", {"company": "Acme", "role": "Eng"})
        task_id = await db.create_task(job_id, "resume")
        await db.update_task(task_id, status="done", output_path=str(other_dir), completed_at="now")

        assert await job_matcher.resolve_output_dir(job_id) is None


class TestFindResumeMatches:
    async def test_finds_and_ranks_matches_by_confidence(self, test_db, tmp_path, monkeypatch):
        monkeypatch.setattr(job_matcher, "RESUMES_DIR", str(tmp_path))
        good_id, _ = await _make_job_with_resume(tmp_path, company="Amigo AI", role="Applied AI Engineer")
        other_id, _ = await _make_job_with_resume(tmp_path, company="Random Corp", role="Sales Rep")

        matches = await job_matcher.find_resume_matches(company="Amigo AI", title="Applied AI Engineer")
        assert matches[0]["job_id"] == good_id
        assert matches[0]["confidence"] > matches[-1]["confidence"] if len(matches) > 1 else True

    async def test_excludes_jobs_without_resolvable_resume(self, test_db, tmp_path, monkeypatch):
        monkeypatch.setattr(job_matcher, "RESUMES_DIR", str(tmp_path))
        await db.create_job("2026-07-07", {"company": "Amigo AI", "role": "Applied AI Engineer"})
        matches = await job_matcher.find_resume_matches(company="Amigo AI", title="Applied AI Engineer")
        assert matches == []
