# Job Application Assistant (capture + autofill)

A Chrome extension (MV3) that handles the full application workflow: **capture**
a job posting into your tracker with one click, then **autofill** its
application form — backed by the `job-app-system` FastAPI backend as its
"answer brain." Filling happens in your own logged-in browser; you always
review before submitting.

## Architecture

```
Backend (answer brain)                    Extension (hands)
─────────────────────                     ─────────────────
/api/capture (LLM extraction)  <────      background service worker: owns one
profile store (SQLite)                    independent session per tab (capture
job/resume matching (jobs.db)             state, pinned job_id, fill progress,
qa_memory RAG (Mongo + Voyage)            pending questions), talks to the
three-tier answer routing                 backend, pushes fill instructions
LLM fill-plan classifier                  down to the tab
                                ────>
                                           content script: scans the DOM for
                                           fillable fields (incl. shadow DOM,
                                           all frames) and fills them via the
                                           native value setter + input/change
                                           events React listens for

                                           side panel: capture card, resume
                                           match + manual override, unknown-
                                           question flow, per-tab session list
```

### The capture → autofill handoff (the `job_id` pin)

Each tab's session can be **pinned** to an exact job row, which makes autofill
skip fuzzy matching entirely (`GET /api/extension/jobs/{job_id}` instead of
`POST /api/extension/match-job`):

1. **Capture on this tab** — the worker scrapes the page, POSTs to
   `/api/capture`, polls `/api/capture/recent` for the LLM-extracted row, and
   pins its `job_id` to this tab's session. Capture runs in the worker, so it
   survives the side panel closing, and N tabs can capture simultaneously.
2. **"Apply" opens a new tab** — `tabs.onCreated` copies the pin from the
   opener tab's session, so the ATS tab knows the exact job with no guessing.
3. **Same tab navigates job board → ATS** — a cross-origin navigation *from a
   known job-board domain* keeps the pin (same job, next step); any other
   cross-origin navigation resets the session completely, so a tab reused for
   a different job never carries stale state.
4. **No capture happened** — falls back to the original fuzzy match +
   manual override picker. A manual override also pins.

If a pinned job has no tailored resume yet, the side panel offers **Tailor
resume for this job** (`POST /api/tailor/{job_id}/resume`) and **Tailor cover
letter for this job** (`POST /api/tailor/{job_id}/cover-letter`) buttons —
both run the backend's existing tailoring pipeline directly from the panel,
with **View resume** / **View cover letter** preview links appearing once
each is ready. Once resume tailoring starts, the worker polls
`GET /api/extension/jobs/{job_id}` in the background and updates the session
automatically the moment the PDF lands — no manual "Refresh match" click
needed for the common path.

Autofill itself is **manually triggered** — the content script detects the
ATS and reports page context (for resume matching) on every page load, but
never extracts or fills a single field until you click **Autofill this
page** in the side panel. That button stays disabled until a tailored resume
is actually ready for the pinned job, so there's no "half-answered" fill
against the wrong resume. Once clicked, a `MutationObserver` keeps filling
newly-revealed fields (multi-step forms, conditional sections) without
another click.

- **Fast path (client-side, no round trip):** the content script's
  `field_mapper.js` matches a field's label against an alias table
  (`GET /api/extension/field-aliases`, mirrored from
  `backend/data/field_aliases.json`) and reads the value straight out of a
  cached profile (`GET /api/extension/profile`). Covers identity, links, work
  authorization, EEO, salary/logistics, and the single most-recent work-history
  / education entry.
  - **EEO / sensitive-disclosure fields** (veteran status, disability,
    Hispanic-or-Latino, sponsorship, citizenship) don't use plain text
    matching — `fill_engine.js`'s polarity matcher classifies both the
    profile's yes/no/decline value and every option's text by whether it
    contains a negation/decline marker, then matches on that axis. This is
    what makes "No" correctly land on "I am not a protected veteran" *or*
    "Not a Veteran" *or* any other phrasing an ATS happens to use, instead of
    requiring an exact wording match.
  - **Custom answers (the profile's "Others" section)** — constant answers
    you've taught for questions with no fixed slot ("Are you at least 18?",
    "Valid driver's license?"). After the built-in alias table misses, the
    fast path matches the field label against each saved question's own
    wording (same normalized scoring, held to a higher 0.72 bar) and fills
    the stored answer. Fully local, free, deterministic, and it runs *before*
    the backend qa/RAG path — so a taught answer always wins. You add these
    either from the side panel's **Save to Profile** actions or directly
    under **Profile → Others**.
- **Slow path (backend-assisted):** anything the fast path can't resolve is
  sent to `POST /api/extension/fill-plan`, which classifies each field into
  `profile` / `qa` / `static` / `skip` (cached per `(ats, field_signature)` so
  repeat visits are instant). `qa` fields are routed through
  `POST /api/extension/answer`'s tiered logic:
  - **score ≥ 0.88** — auto-filled straight from RAG memory (`qa_memory`).
  - **Anything weaker (including no RAG match at all)** — as long as the
    pinned job has a tailored resume/JD to ground on, the LLM is *always*
    asked to answer (this is the "agent brain": grounded in the tailored
    resume + JD, and option-aware for select/radio fields via the field's
    real `field_type`/`options`, not just free text). Only when the LLM
    itself flags the question as unanswerable from the resume (a genuinely
    personal question, or info nowhere in your materials) does it fall to
    **ask_user** — surfaced in the side panel for you to type/approve.
    When you approve an answer with **Save to Profile & Fill**, it's stored
    as a custom answer (see the fast path above) and matched locally next
    time — no RAG round-trip.
  - **Teach it ahead of time:** the side panel's **Add to Profile** section
    at the bottom lets you pre-seed question/answer pairs straight into
    `profile.custom_answers`, so common questions fill deterministically on
    the fast path and never reach the qa/RAG tiers at all.

> **Note on the two stores.** `qa_memory` (RAG) is now used only as the
> *read* side of the agent brain — semantic recall for the LLM-assisted tier
> and any seeded answers. Everything you manually teach goes into the
> **profile** (`custom_answers`), which is visible and editable under
> **Profile → Others** and matched locally. This keeps your constant answers
> in one place you can actually see and correct, and off the paid
> embedding/Mongo path.

## Scope decisions (read before reporting a field as "missed")

- **Closed shadow roots** are not reachable — a fundamental JS limitation, not
  a bug. Open shadow roots are traversed.
- **Cross-origin iframes** each get their own content-script instance
  (manifest `all_frames: true`) and independently scan/fill their own
  document — there's no manual iframe-reaching-in.
- **Repeatable "Add Another Work Experience/Education" sections** (mostly a
  Workday pattern) are filled for the first/most-recent entry only. Adding
  older entries is left to you — see `ats/workday.js` for the reasoning.
- **Workday's multi-page flow** is filled one page at a time; the extension
  does not auto-click "Next" (mirrors the "you review before submit"
  principle). Use the side panel's "Fill & Advance" button to move forward
  once you've checked the page.
- **Conditional fields** (revealed after another answer changes) are handled
  generically via a debounced `MutationObserver` rescan, not bespoke
  per-ATS state machines — this covers arbitrary company-specific form
  customizations that a hardcoded branch tree couldn't.
- **Multi-select checkbox groups** (e.g. a race/ethnicity question rendered
  as several independent checkboxes instead of one radio group or select) are
  filled per-checkbox, not as a semantic group — each checkbox is evaluated
  independently against the profile value rather than picking the single best
  combination. Radio groups and native/custom selects (the much more common
  case) are unaffected.
- **Native calendar-popup date pickers** (a text input that opens a custom
  calendar widget on focus rather than accepting typed/native `input[type=date]`
  values) aren't driven through their popup UI — only plain typed/native date
  fields are filled today.

## Prerequisites

- Python 3.11+ with the backend's dependencies installed (`pip install -r
  backend/requirements.txt`)
- Node.js 18+ (only needed to run the extension's test suite; the extension
  itself ships as plain JS with no build step)
- Google Chrome

## 1. Run the backend

```bash
cd backend
pip install -r requirements.txt
python run.py
```

Serves on `http://127.0.0.1:8000`. The extension's default backend URL
matches this — change it on the extension's Options page if you run the
backend elsewhere.

Optional `.env` vars (backend degrades gracefully without them — RAG/LLM
calls just no-op instead of erroring):

```
OPENROUTER_API_KEY=...   # LLM-assisted answers + fill-plan classification
MONGODB_URI=...          # qa_memory RAG store
MONGODB_DB_NAME=job_agent
VOYAGE_API_KEY=...       # RAG embeddings
```

### Backend tests

```bash
cd backend
python -m pytest -q
```

64 tests covering field-to-profile mapping, job/resume matching, the agent-brain
answer routing tiers (auto / always-attempt-LLM-when-grounded / ask_user only
when the LLM flags `needs_human` or there's no context to ground on),
fill-plan LLM-fallback classification + caching, and the `/api/extension/*`
route integration (profile CRUD, match-job, answer, save-answer, fill-plan).
Uses an isolated temp SQLite DB and a fake RAG client per test — no live
Mongo/OpenRouter credentials required to run them.

## 2. Load the extension

1. Open `chrome://extensions`
2. Enable **Developer mode** (top right)
3. Click **Load unpacked**, select the `extension-autofill/` folder
4. Pin the extension, click its icon to open the side panel
5. Click **Profile** in the side panel (or right-click the icon → Options) to
   review/edit your profile — it's pre-seeded from the same personal data
   already used by the backend's RAG seed, so it should already be mostly
   correct

### Extension tests

```bash
cd extension-autofill
npm install
npm test
```

144 tests (Vitest + jsdom) covering:

- `background/service_worker.js` — message router and per-tab session logic
  against a mocked `chrome` global: capture pinning, two-tabs-simultaneous
  independence, pinned-vs-fuzzy matching, opener-tab inheritance,
  cross-origin navigation reset rules, tailoring task-status polling,
  start/stop autofill, saving taught answers into `profile.custom_answers`
  (deduped), and that qa fields' `field_type`/`options` are threaded through
  to `answerQuestion`

- `lib/dom_utils.js` — native value setter (incl. a simulated React
  instance-setter override), typing/click simulation, `DataTransfer` file
  upload, shadow-DOM traversal, visibility detection
- `lib/field_extractor.js` — every field shape (text/textarea/select/radio
  group/checkbox/file/combobox), label discovery strategies, shadow DOM, and
  combobox detection for both `[role="combobox"]` inputs and click-to-open
  trigger elements (`aria-haspopup="listbox"`, `aria-autocomplete`)
- `lib/field_mapper.js` — deterministic matching, including a cross-check
  against the real `backend/data/field_aliases.json` (so the JS and Python
  matchers are proven to agree, not just internally consistent), plus the
  local custom-answer matcher (matches saved questions by wording, holds to a
  higher threshold, skips empty answers)
- `lib/fill_engine.js` — filling every field type, including simulated
  combobox typeahead (types → waits for `[role="option"]` to render → clicks
  the best match), click-to-open trigger widgets, base64 file upload, and the
  EEO/sensitive-question polarity matcher (negation-aware option matching for
  veteran/disability/hispanic/sponsorship/citizenship fields)
- `ats/*.js` — one fixture-driven suite per ATS (`tests/fixtures/*.html`,
  hand-built Greenhouse/Lever/Ashby/Workday snapshots) exercising the full
  extract → map → fill pipeline end-to-end, plus each adapter's
  ATS-specific bits (targeted resume/cover-letter selectors, Workday's
  Next-button + repeatable-section-button detection)

jsdom has no layout engine and no `DataTransfer` implementation — see
`tests/setup.js` for the (test-environment-only) polyfill this required, and
the comment on `isVisible()` in `lib/dom_utils.js` for why visibility
detection is computed-style-based rather than `getClientRects()`-based (the
latter is also strictly weaker in real Chrome, since it doesn't catch
"hidden because an ancestor has `display:none`").

## Using it — the full per-tab workflow

1. **Capture:** on a job posting page, open the side panel and click
   **Capture this job**. The worker scrapes the page, the backend's LLM
   extracts company/role/JD, and the job is pinned to this tab. (Works from
   job boards too — source platform is detected via opener tab / referrer /
   history, same four-layer strategy as the old capture extension.)
2. **Tailor:** click **Tailor Resume** (and, optionally, **Tailor Cover
   Letter**). Their labels never change — a status line underneath each
   button tracks the real backend task (`running` with the current
   stage/percent, `done`, or `error` with the actual failure message) by
   polling `GET /api/tailor/job/{job_id}/tasks`, so you always know what's
   happening instead of a one-shot "started…" message that never updates.
   No need to babysit it or click Refresh — the session updates itself the
   moment the resume is ready, which is also what unlocks the Autofill
   button.
3. **Apply:** click through to the application (same tab or a new tab — the
   pin follows either way). The extension detects the ATS automatically, but
   does **not** fill anything yet.
4. **Autofill:** once a tailored resume is ready (the Start button is
   disabled with a hint text until then), click **Start Autofill**. Only
   then does the extension extract fields and fill them — it does not run on
   every page you visit, so browsing normally never triggers it. While it's
   running, **Stop Autofill** takes its place — click it to immediately halt
   further scanning/filling (e.g. before it reaches a section you'd rather
   fill yourself); click **Start Autofill** again to resume.
5. **Resume match (uncaptured jobs):** without a pin, the extension fuzzy-
   matches URL/company/title against your tailored-resume folders
   (`{resumes-dir}\{company}-{role}-{date}\`). If wrong,
   click **Choose a different resume…** and pick manually (which pins it).
6. **Unknown questions:** the agent brain answers everything it can ground
   in your tailored resume + JD automatically. Only genuinely personal or
   unanswerable questions show up under **Needs Your Input** — type an
   answer and click **Save to Profile & Fill** (stores it as a constant
   custom answer, matched locally next time) or **Fill only** (one-off, not
   remembered). You can also pre-teach common questions via **Add to
   Profile** at the bottom of the panel, or manage them all under
   **Profile → Others**, so they never show up here at all.
7. **Multiple jobs at once:** every tab has its own fully independent
   session — its own capture, its own pinned job, its own resume, its own
   question queue. The side panel reflects whichever tab is active; the chip
   strip at the top lists all tracked tabs so you can jump between
   simultaneous applications. Closing a tab discards its session; navigating
   a tab to an unrelated site resets it.
8. Review the filled form yourself, then submit it manually — the extension
   never clicks Submit for you.

## Project layout

```
extension-autofill/
  manifest.json
  background/
    service_worker.js   per-tab session state, message router, only place that calls the backend
    capture.js           job-capture flow (scrape, source-URL detection, extraction polling)
    api_client.js        fetch wrappers for /api/extension/*, /api/capture, /api/tailor
  content/
    content_script.js    per-frame orchestrator: scan -> resolve fast path -> hand off the rest
  lib/
    dom_utils.js          native setter, event dispatch, shadow DOM, file upload, click/typing sim
    field_extractor.js    DOM -> field records
    field_mapper.js        deterministic label -> profile-path matcher (JS port of backend's)
    fill_engine.js          resolved value -> DOM mutation, per field type
    portal_detector.js      ATS detection (URL patterns + DOM signature fallback)
  ats/
    greenhouse.js, lever.js, ashby.js, workday.js, generic.js
  sidepanel/               resume match/override, question queue, per-tab session strip
  options/                 profile editor
  tests/
    lib/, ats/              Vitest suites
    fixtures/                saved ATS HTML snapshots
```

## What this deliberately does NOT do

- Does not modify or delete the old `extension/` folder — that standalone
  "Job Capture" extension is now **superseded** by this one (its capture flow
  was ported into `background/capture.js`, running per-tab). Keep it disabled
  in Chrome to avoid double-capturing; delete the folder once you've
  confirmed the merged extension works for you.
- Does not port the old server-side Playwright `backend/services/handlers/*`
  automation code — those files drive a headless/visible browser from the
  backend process, which is a fundamentally different execution model than a
  content script filling the DOM in your own logged-in tab. Only the
  *knowledge* in them (portal signatures, field-extraction conventions,
  radio-matching fallback chains) was ported, as documented per-adapter.
