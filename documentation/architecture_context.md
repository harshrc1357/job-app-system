# Job Application System - Architecture & Context

This document provides a comprehensive overview of the `job-app-system` project. It is intended to give any developer or AI agent full context on what has been built, the architectural decisions, and how the different components interact.

## 1. System Overview

The Job Application System is a full-stack local application designed to streamline the job application process. Its primary functions include:
1. **One-click Job Capture**: Extracting job descriptions and details from job boards via a browser extension.
2. **Job Tracking**: Managing saved jobs, their statuses, and application history in a local database.
3. **AI Resume Tailoring**: Automatically generating highly tailored, single-page LaTeX resumes, cover letters, and outreach emails based on specific job descriptions.
4. **Analytics & Chat**: Providing an analytics dashboard for application metrics and a chat interface for AI assistance.

## 2. High-Level Architecture

The project is divided into three primary components:

*   **Backend (`/backend`)**: A Python FastAPI server handling the database, business logic, LLM orchestrations, and PDF generation.
*   **Frontend (`/frontend`)**: A Next.js (React) application serving as the primary user interface.
*   **Extension (`/extension`)**: A Manifest V3 browser extension for capturing job postings directly from the browser.

### Data Flow Example (Job Capture to Tailored Resume)
1. User clicks the **Extension** on a job posting (e.g., LinkedIn).
2. The Extension sends the page content to the `POST /api/capture` endpoint.
3. The **Backend** receives the payload, uses an LLM in a background task to extract structured data (title, company, description, location), and saves it to the SQLite database.
4. The **Frontend** updates via server-sent events (SSE) or polling to show the newly captured job in the `JobsTable`.
5. The user initiates a tailoring task from the UI.
6. The **Backend** (`services/tailoring.py`) reads local source files (`workexperience.md`, `tech_skills.md`, etc.), invokes OpenRouter (DeepSeek v4) to rewrite bullets specifically for the JD, outputs a `.tex` file, and compiles it via `pdflatex`.
7. The resulting PDF is served statically to the **Frontend** for preview.

---

## 3. Component Details

### A. Backend (`/backend`)

**Tech Stack**: FastAPI, SQLite (`aiosqlite`), LangChain, LangSmith, DuckDuckGo Search, OpenRouter API.

*   **Main Entrypoint (`main.py`)**: Defines the FastAPI app, CORS middleware, startup lifecycle (DB init, missing files check), serves static files (the compiled frontend and resume PDFs), and includes all routers.
*   **Database (`db.py`)**: Uses an asynchronous SQLite setup (`jobs.db`). Stores:
    *   `jobs` table: Tracks jobs (company, role, location, platform, job text, application status).
    *   `tailor_tasks` table: Tracks the status and progress of background generation tasks (resume, cover letter generation).
*   **Routers (`/routes`)**:
    *   `capture.py`: Endpoint for the browser extension. Uses LLMs to clean and structure raw page text into a job profile.
    *   `tailor.py`: Endpoints to trigger and check the status of resume, cover letter, and email generation tasks.
    *   `jobs.py`, `chat.py`, `analytics.py`, `events.py`: CRUD operations and SSE broadcasting.
*   **Services (`/services`)**:
    *   `tailoring.py`: The core logic engine. Uses a complex, highly-tuned system prompt (acting as a Senior Technical Recruiter). It reads source templates (LaTeX, Markdown skills/experiences) and outputs a precise `.tex` file. It includes a sophisticated "Page Length Enforcement" loop (Tiers A, B, C) that recompiles the PDF while stripping filler words or adjusting spacing to ensure it perfectly fits on 1 page.
    *   `openrouter.py`: Wrapper for OpenRouter models.

### B. Frontend (`/frontend`)

**Tech Stack**: Next.js 16.2.7 (App Router), React 19, Tailwind CSS v4, Framer Motion, Recharts, Base UI, Phosphor Icons / Lucide.

*   **Structure (`/src`)**:
    *   `/app`: Contains Next.js routing (e.g., `layout.tsx`, `page.tsx`, `globals.css`).
    *   `/components`: High-quality, modern React components for the UI.
        *   `JobsTable.tsx`: Main data grid for viewing captured roles.
        *   `AnalyticsDashboard.tsx`: Visualizes application data using Recharts.
        *   `TopCalendarPanel.tsx`: Date-based navigation for jobs.
        *   `ChatPanel.tsx`, `JobSearch.tsx`, `AppSidebar.tsx`.
    *   `/ui`: Likely contains reusable atomic design system components (buttons, dialogs, etc.).

### C. Extension (`/extension`)

**Tech Stack**: HTML, CSS, Vanilla JavaScript. Manifest V3.

*   **Structure**:
    *   `manifest.json`: Configuration, requires permissions `activeTab`, `scripting`, `history`, `tabs`, and access to `http://localhost:8000/*`.
    *   `popup.html` & `popup.js`: The UI that appears when clicking the extension icon. It extracts the current page's HTML, attempts to find apply links, and POSTs the payload to the local backend capture endpoint.

---

## 4. Key Workflows & Features

### The AI Tailoring Engine
The system's most complex feature is `tailoring.py`. It doesn't just fill in blanks; it intelligently rewrites a candidate's background to match the JD.
*   **Inputs**: A master `alex_morgan_resume.tex`, and Markdown files for `workexperience`, `tech_skills`, and `project1`.
*   **Logic**: The prompt enforces strict rules: no fake metrics, 1-page limit, keyword mapping, front-loading impact. It outputs a LaTeX file and a tiny Markdown analysis summary.
*   **Compilation**: The backend runs `pdflatex`. If the output is >1 page, it triggers an iterative reduction loop (Tier A: spacing tweaks -> Tier B: stripping filler words -> Tier C: dropping low-priority skills).

### Cover Letter & Outreach Email
*   Also in `tailoring.py`, the system uses `duckduckgo-search` to research the company before writing a cover letter. It uses specific real-world company news to make the letter and outreach email hyper-personalized.
*   The Cover Letter is converted to a `.docx` file using `pandoc`.

## 5. Deployment & Execution
*   The system is meant to run locally.
*   `npm run dev` in the frontend directory.
*   `python run.py` in the backend directory.
*   The browser extension is loaded as an "Unpacked Extension" in Chrome/Edge.
*   System requires external tools: `pdflatex` (TeX Live/MiKTeX) and `pandoc` to be installed on the host OS to function properly. OpenRouter API key is required in `.env`.
