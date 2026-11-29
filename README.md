# Job Application System

A local, self-hosted system for running a job search end to end: track every
application, generate an AI-tailored resume and cover letter per job, and
capture postings and autofill application forms through a companion Chrome
extension — all backed by a FastAPI server and a Next.js dashboard that run
on your own machine.

> The screenshots below use made-up companies and a fictional name
> ("Alex Morgan"). No real personal data ships in this repo.

## What it does

- **Tracker** — a calendar view of every application, with a per-day table
  (company, role, status, notes, job URL) and one-click actions to tailor a
  resume, tailor a cover letter, or draft a hiring-manager email for any job.
- **AI tailoring** — each tailoring run produces a resume PDF, a cover letter
  DOCX, and a short analysis of how the resume was adjusted for that specific
  job — all downloadable straight from the Tracker row.
- **Job Search hub** — quick links into 10 job boards (LinkedIn, Indeed,
  Wellfound, a16z Portfolio Jobs, and others), plus a feed of postings
  captured by the browser extension.
- **Autofill** — the browser extension fills application forms on Greenhouse,
  Lever, Ashby, Workday, and generic ATS portals: a deterministic profile/
  alias mapper handles structured fields, and an LLM fallback (grounded in
  the tailored resume and job description) answers open-ended questions.
  You always review before submitting.
- **AI Assistant** — a chat panel for natural-language commands like
  *"tailor all jobs today"* or *"status of today's jobs"*.
- **Analytics** — applications over time, an interview-rate stat, a GitHub-style
  activity calendar, top sources, and a resume-vs-cover-letter breakdown.

## Screenshots

| Tracker | Job Search |
|---|---|
| ![Tracker](docs/screenshots/tracker.png) | ![Job Search](docs/screenshots/job-search.png) |

| Analytics | AI Assistant |
|---|---|
| ![Analytics](docs/screenshots/analytics.png) | ![AI Assistant](docs/screenshots/ai-assistant.png) |

## Architecture

```
frontend/              Next.js dashboard (Tracker, Job Search, Analytics)
backend/               FastAPI server — jobs, AI tailoring, analytics, capture + autofill API
extension-autofill/    Chrome extension (MV3) — captures a posting and autofills its application
extension/             Older Chrome extension (MV3) — capture only, kept as a lighter alternative
documentation/         Architecture notes
```

- **Frontend ↔ backend:** the dashboard talks to the FastAPI server at
  `http://127.0.0.1:8000`.
- **AI tailoring:** resume/cover-letter generation goes through an LLM via
  [OpenRouter](https://openrouter.ai/). Without an API key, the rest of the
  app still runs — tailoring just no-ops.
- **RAG memory (optional):** the extension's Q&A backend can store/recall
  taught answers via MongoDB Atlas + Voyage AI. Without those credentials,
  autofill still works through the profile mapper and LLM fallback — RAG is
  only used by the backend's answer-saving/admin endpoints.
- See [`documentation/architecture_context.md`](documentation/architecture_context.md)
  for the fuller system architecture.

## Getting started

### 1. Backend

```bash
cd backend
pip install -r requirements.txt
python run.py
```

Serves on `http://127.0.0.1:8000`. Copy `backend/.env.example` to `backend/.env`
and add an `OPENROUTER_API_KEY` to enable AI tailoring — everything else
(tracking, search links, analytics) works without it.

### 2. Frontend

```bash
cd frontend
npm install
npm run dev
```

Opens on `http://localhost:3000`.

### 3. Browser extension (optional — capture + autofill)

1. Open `chrome://extensions`, enable **Developer mode**.
2. Click **Load unpacked**, select `extension-autofill/`.
3. Pin the extension, open its side panel, and fill in your profile under
   **Profile** (identity, work history, work authorization, etc.).
4. On a job posting page, click the extension to capture the job into the
   Tracker, then use **Start Autofill** on the application page to fill it in.

See [`extension-autofill/README.md`](extension-autofill/README.md) for the
full fast-path/slow-path fill logic. `extension/` is an older, simpler
extension that only captures postings, kept as a lighter alternative.

## Project layout

```
job-app-system/
  frontend/             Next.js app (Tracker / Job Search / Analytics)
  backend/              FastAPI server + SQLite store
  extension-autofill/   Chrome extension — captures a posting, autofills its application
  extension/            Older Chrome extension — capture only
  documentation/        Architecture notes
  data/                 Placeholder resume/profile content
```

## Tests

```bash
cd backend && pytest               # backend unit tests
cd extension-autofill && npm test  # extension unit tests (vitest)
```
