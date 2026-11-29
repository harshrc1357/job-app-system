// Background service worker — the per-tab session owner and the only place
// that talks to the backend. It owns BOTH halves of the workflow:
//   capture — scrape the job page, send to /api/capture, poll for the
//             extracted job row, and pin its job_id to this tab's session
//   autofill — content scripts report extracted fields here; this worker
//             resolves them (profile lookup, three-tier RAG/LLM routing via
//             the backend, fill-plan classification for unmapped fields) and
//             pushes fill instructions back down to the originating tab/frame
//
// Everything is keyed by tabId, so any number of tabs can capture and fill
// different jobs simultaneously with no shared mutable state between them.
// The ONLY globals are genuinely global: the profile, the alias table, and
// the backend URL (all in chrome.storage.local).
import * as api from "./api_client.js";
import { captureJob, isJobBoardUrl } from "./capture.js";

/** @type {Map<number, object>} tabId -> session */
const sessions = new Map();

function getOrCreateSession(tabId) {
  if (!sessions.has(tabId)) {
    sessions.set(tabId, {
      tabId,
      status: "idle",
      url: "",
      ats: "generic",
      companyGuess: "",
      titleGuess: "",
      // Capture linkage: when set, this tab is pinned to an exact job row and
      // resume matching skips the fuzzy match entirely.
      jobId: null,
      capturedJob: null,               // {id, company, role, location} snapshot
      captureState: "none",            // none | capturing | captured | capture_failed
      captureLabel: "",
      jobMatch: null,
      matchCandidates: [],
      // True while the content script is actively scanning/filling this
      // tab — toggled by the side panel's Start/Stop Autofill buttons, not
      // touched by capture/tailor/match activity.
      autofillActive: false,
      // { status: "running"|"done"|"error"|"timed_out", stage?, pct?, error? }
      // — set by pollTailorTask() so the side panel can show real progress
      // instead of a static "tailoring started" message that never updates.
      tailorResume: null,
      tailorCoverLetter: null,
      fieldsTotal: 0,
      fieldsResolved: 0,
      pendingQuestions: [],
      lastError: null,
      updatedAt: Date.now(),
    });
  }
  return sessions.get(tabId);
}

function updateSession(tabId, patch) {
  const session = getOrCreateSession(tabId);
  Object.assign(session, patch, { updatedAt: Date.now() });
  broadcastSession(tabId);
  return session;
}

function broadcastSession(tabId) {
  chrome.runtime
    .sendMessage({ type: "BG_SESSION_UPDATED", payload: { tabId, session: sessions.get(tabId) } })
    .catch(() => {
      /* no listener (side panel closed) — fine */
    });
}

function getNestedValue(profile, path) {
  let node = profile;
  for (const part of path.split(".")) {
    if (Array.isArray(node)) {
      const idx = Number(part);
      if (Number.isNaN(idx) || idx >= node.length) return null;
      node = node[idx];
    } else if (node && typeof node === "object") {
      if (!(part in node)) return null;
      node = node[part];
    } else {
      return null;
    }
  }
  return node;
}

chrome.tabs.onRemoved.addListener((tabId) => sessions.delete(tabId));

// ─── Session Lifecycle ───────────────────────────────────────────────────────

// "Apply" links usually open the ATS in a NEW tab. If the opener tab's
// session is pinned to a captured job, the new tab inherits that job_id so
// autofill in the new tab targets the exact right job with no fuzzy matching.
chrome.tabs.onCreated.addListener((tab) => {
  if (tab.openerTabId == null || tab.id == null) return;
  const opener = sessions.get(tab.openerTabId);
  if (!opener || !opener.jobId) return;
  const session = getOrCreateSession(tab.id);
  session.jobId = opener.jobId;
  session.capturedJob = opener.capturedJob;
  session.captureState = "captured";
  session.captureLabel = opener.captureLabel;
});

function urlOrigin(url) {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

// A tab navigating to a DIFFERENT origin means one of two things:
//   job board -> ATS apply page  (same job: keep the jobId pin)
//   anything else -> anywhere    (tab reused for a new job: reset the session
//                                 so stale jobId/questions don't bleed over)
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (!changeInfo.url) return;
  const session = sessions.get(tabId);
  if (!session || !session.url) return;
  const oldOrigin = urlOrigin(session.url);
  const newOrigin = urlOrigin(changeInfo.url);
  if (!oldOrigin || oldOrigin === newOrigin) return; // multi-page ATS flow etc.

  const keepJobPin = isJobBoardUrl(session.url) && session.jobId;
  sessions.delete(tabId);
  const fresh = getOrCreateSession(tabId);
  if (keepJobPin) {
    fresh.jobId = session.jobId;
    fresh.capturedJob = session.capturedJob;
    fresh.captureState = "captured";
    fresh.captureLabel = session.captureLabel;
  }
  broadcastSession(tabId);
});

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

chrome.runtime.onInstalled.addListener(() => refreshCaches());
chrome.runtime.onStartup.addListener(() => refreshCaches());

async function refreshCaches() {
  try {
    const [profile, fieldAliases] = await Promise.all([api.getProfile(), api.getFieldAliases()]);
    await chrome.storage.local.set({ profile, fieldAliases });
  } catch (e) {
    console.warn("JAA: failed to refresh profile/alias caches from backend", e);
  }
}

// ─── Page Scan Handling ──────────────────────────────────────────────────────

async function matchJobForSession(tabId, payload) {
  const session = getOrCreateSession(tabId);

  // Captured (or inherited) job pin wins: exact lookup, no fuzzy matching.
  if (session.jobId) {
    try {
      const match = await api.getJobById(session.jobId);
      updateSession(tabId, { jobMatch: match, matchCandidates: [match] });
      return;
    } catch (e) {
      console.warn("JAA: pinned job lookup failed, falling back to fuzzy match", e);
    }
  }

  try {
    const result = await api.matchJob({
      url: payload.url || session.url,
      company: payload.companyGuess || session.companyGuess,
      title: payload.titleGuess || session.titleGuess,
    });
    const best = result.matches.find((m) => m.job_id === result.best_match_job_id) || null;
    updateSession(tabId, { jobMatch: best, matchCandidates: result.matches });
  } catch (e) {
    console.warn("JAA: match-job failed", e);
  }
}

// ─── Capture Handling ────────────────────────────────────────────────────────

async function handleCaptureJob(tabId) {
  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    return { ok: false, error: "tab no longer exists" };
  }
  if (tab.url && /^(chrome|edge|about):/.test(tab.url)) {
    return { ok: false, error: "Cannot capture browser internal pages." };
  }

  updateSession(tabId, { captureState: "capturing", captureLabel: "Starting…" });
  try {
    const job = await captureJob(tab, (stage) => updateSession(tabId, { captureLabel: stage }));
    updateSession(tabId, {
      captureState: "captured",
      captureLabel: [job.company, job.role].filter(Boolean).join(" — ") || "Captured",
      jobId: job.id,
      capturedJob: { id: job.id, company: job.company, role: job.role, location: job.location },
    });
    // Refresh the resume match now that we know the exact job.
    await matchJobForSession(tabId, {});
    return { ok: true, job };
  } catch (e) {
    updateSession(tabId, { captureState: "capture_failed", captureLabel: String(e.message || e) });
    return { ok: false, error: String(e.message || e) };
  }
}

// After tailoring starts, poll the ACTUAL task status (not just "does the
// file exist yet") until it's done or errors, and mirror that into
// session.tailorResume / session.tailorCoverLetter for the side panel to
// render. This is what makes "capture -> tailor -> autofill" work without
// the user having to remember to click Refresh Match once the pipeline
// finishes — and, just as importantly, surfaces a tailoring failure instead
// of leaving the panel silently stuck on "tailoring…" forever.
const TAILOR_STATUS_KEY = { resume: "tailorResume", cover_letter: "tailorCoverLetter" };

async function pollTailorTask(tabId, jobId, taskId, kind, timeoutMs = 600000, intervalMs = 3000) {
  const statusKey = TAILOR_STATUS_KEY[kind];
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!sessions.has(tabId) || sessions.get(tabId).jobId !== jobId) return; // tab closed/reused/re-pinned
    try {
      const tasks = await api.getJobTasks(jobId);
      const task = tasks.find((t) => t.id === taskId);
      if (task) {
        if (task.status === "done") {
          const match = await api.getJobById(jobId);
          updateSession(tabId, { jobMatch: match, matchCandidates: [match], [statusKey]: { status: "done" } });
          return;
        }
        if (task.status === "error") {
          updateSession(tabId, { [statusKey]: { status: "error", error: task.error_msg || "Tailoring failed." } });
          return;
        }
        updateSession(tabId, { [statusKey]: { status: "running", stage: task.stage, pct: task.stage_pct } });
      }
    } catch {
      /* transient fetch error — keep polling */
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  updateSession(tabId, { [statusKey]: { status: "timed_out" } });
}

async function handleTailorResume(tabId) {
  const session = sessions.get(tabId);
  if (!session || !session.jobId) return { ok: false, error: "no job linked to this tab" };
  try {
    const res = await api.startResumeTailoring(session.jobId);
    updateSession(tabId, { tailorResume: { status: "running", stage: "Starting…", pct: 0 } });
    pollTailorTask(tabId, session.jobId, res.task_id, "resume"); // detached — updates the session as it lands
    return { ok: true, taskId: res.task_id };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

async function handleTailorCoverLetter(tabId) {
  const session = sessions.get(tabId);
  if (!session || !session.jobId) return { ok: false, error: "no job linked to this tab" };
  try {
    const res = await api.startCoverLetterTailoring(session.jobId);
    updateSession(tabId, { tailorCoverLetter: { status: "running", stage: "Starting…", pct: 0 } });
    pollTailorTask(tabId, session.jobId, res.task_id, "cover_letter"); // detached
    return { ok: true, taskId: res.task_id };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

// Persist a user-taught constant answer into profile.custom_answers (the
// "Others" section). Fetches the authoritative profile from the backend
// first so a stale/empty local cache can't clobber the real profile on the
// round-trip PUT, dedups by case-insensitive label (re-teaching updates the
// answer instead of duplicating), then re-caches the saved profile so the
// content script's fast path picks it up immediately.
async function appendCustomAnswer(label, answer) {
  const trimmedLabel = (label || "").trim();
  const trimmedAnswer = (answer || "").trim();
  if (!trimmedLabel || !trimmedAnswer) throw new Error("question and answer are required");

  let base;
  try {
    base = await api.getProfile();
  } catch {
    const { profile } = await chrome.storage.local.get("profile");
    base = profile || {};
  }

  const existing = Array.isArray(base.custom_answers) ? base.custom_answers.slice() : [];
  const idx = existing.findIndex(
    (e) => (e.label || "").trim().toLowerCase() === trimmedLabel.toLowerCase()
  );
  if (idx >= 0) existing[idx] = { label: trimmedLabel, answer: trimmedAnswer };
  else existing.push({ label: trimmedLabel, answer: trimmedAnswer });

  const saved = await api.putProfile({ ...base, custom_answers: existing });
  await chrome.storage.local.set({ profile: saved });
  return saved;
}

async function handleAddProfileAnswer({ question, answer }) {
  try {
    await appendCustomAnswer(question, answer);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
}

async function handlePageScanned(tabId, payload) {
  updateSession(tabId, {
    url: payload.url,
    ats: payload.ats,
    status: "matching",
    companyGuess: payload.companyGuess,
    titleGuess: payload.titleGuess,
  });
  const matchPromise = matchJobForSession(tabId, payload);

  if (!payload.fields || payload.fields.length === 0) {
    await matchPromise;
    updateSession(tabId, { status: "ready_to_fill" });
    return;
  }

  try {
    const strippedFields = payload.fields.map(({ id, ...f }) => f);
    const plan = await api.fillPlan(payload.ats, strippedFields);
    const { profile } = await chrome.storage.local.get("profile");

    await matchPromise; // need jobMatch resolved before qa answer calls use job_id context
    const session = sessions.get(tabId);
    const jobId = session && session.jobMatch ? session.jobMatch.job_id : "";

    const instructions = [];
    const qaFields = [];

    for (let i = 0; i < plan.length; i++) {
      const entry = plan[i];
      const fieldId = payload.fields[i].id;

      if (entry.action === "profile" && profile) {
        const value = getNestedValue(profile, entry.profile_path);
        if (value !== null && value !== undefined && value !== "") {
          instructions.push({ id: fieldId, action: "value", value, path: entry.profile_path });
          continue;
        }
      } else if (entry.action === "static") {
        if (entry.static_value && entry.static_value.startsWith("file_upload:")) continue;
        instructions.push({ id: fieldId, action: "value", value: entry.static_value === "true" });
        continue;
      } else if (entry.action === "qa") {
        qaFields.push({ fieldId, entry, sourceField: payload.fields[i] || {} });
        continue;
      }
      // action === "skip" (or unresolved profile path) -> no instruction
    }

    // Deterministic (profile/static) values fill immediately — don't hold
    // them hostage to the LLM-answered questions below.
    chrome.tabs.sendMessage(tabId, { type: "BG_FILL_INSTRUCTIONS", payload: { instructions } });

    // Answer LLM questions one at a time in page order, filling each field
    // the moment its answer arrives, so the form visibly fills top-to-bottom
    // instead of sitting untouched until every answer is back. Questions the
    // backend skips (personal info not in the resume, salary not stated in
    // the JD) are left empty and listed in the side panel for optional
    // manual answering — they never block the rest of the form.
    const pendingQuestions = [];
    for (const { fieldId, entry, sourceField } of qaFields) {
      try {
        const answer = await api.answerQuestion(entry.question, jobId, sourceField.field_type, sourceField.options);
        if (answer.tier === "llm_assisted" && answer.answer) {
          chrome.tabs.sendMessage(tabId, {
            type: "BG_FILL_INSTRUCTIONS",
            payload: { instructions: [{ id: fieldId, action: "value", value: answer.answer }] },
          });
        } else {
          pendingQuestions.push({ id: fieldId, question: entry.question, suggested: "", tier: answer.tier });
        }
      } catch (e) {
        // One failed question shouldn't abort the rest of the form.
        pendingQuestions.push({ id: fieldId, question: entry.question, suggested: "", tier: "skip" });
      }
    }

    const priorPending = (sessions.get(tabId).pendingQuestions || []).filter(
      (q) => !pendingQuestions.some((p) => p.id === q.id) && !instructions.some((i) => i.id === q.id)
    );
    updateSession(tabId, {
      pendingQuestions: [...priorPending, ...pendingQuestions],
      status: pendingQuestions.length ? "awaiting_answers" : "ready_to_fill",
    });
  } catch (e) {
    updateSession(tabId, { status: "error", lastError: String(e) });
  }
}

// ─── File Upload Handling ────────────────────────────────────────────────────

function arrayBufferToBase64(buffer) {
  let binary = "";
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function handleFileRequest(tabId, { uploadType }) {
  const session = sessions.get(tabId);
  const jobMatch = session && session.jobMatch;
  if (!jobMatch) return { error: "no job match resolved for this tab yet" };
  const relUrl = uploadType === "cover_letter" ? jobMatch.cover_letter_url : jobMatch.resume_pdf_url;
  if (!relUrl) return { error: `no ${uploadType} file available for this job` };

  try {
    const base = await api.getBaseUrl();
    const resp = await fetch(`${base}${relUrl}`);
    if (!resp.ok) return { error: `file fetch failed: ${resp.status}` };
    const buffer = await resp.arrayBuffer();
    return {
      base64: arrayBufferToBase64(buffer),
      fileName: relUrl.split("/").pop(),
      mimeType: resp.headers.get("content-type") || "application/pdf",
    };
  } catch (e) {
    // Network error (e.g. backend offline) — return an error object instead
    // of letting the rejection propagate, so the message channel always gets
    // a response.
    return { error: String(e.message || e) };
  }
}

// ─── Side Panel Handlers ─────────────────────────────────────────────────────

async function handleOverrideJob(tabId, jobId) {
  // Manual override pins the tab to the chosen job, same as a capture would.
  try {
    const match = await api.getJobById(jobId);
    updateSession(tabId, { jobId, jobMatch: match, matchCandidates: [match] });
  } catch (e) {
    const session = sessions.get(tabId);
    const match = (session?.matchCandidates || []).find((m) => m.job_id === jobId) || null;
    updateSession(tabId, { jobId, jobMatch: match });
  }
  return { ok: true };
}

async function handleSubmitAnswer({ tabId, id, question, answer, save }) {
  try {
    if (save && answer && answer.trim()) {
      // "Save & Fill" teaches this as a constant answer in the profile
      // (custom_answers), matched locally on future applications — not RAG.
      await appendCustomAnswer(question, answer);
    }
  } catch (e) {
    // Saving to the profile failed (e.g. backend offline) — still fill the
    // field with what the user typed, just don't pretend it was remembered.
    console.warn("JAA: save-to-profile failed", e);
  }
  chrome.tabs.sendMessage(tabId, { type: "BG_ANSWER_RESOLVED", payload: { id, value: answer } });
  const session = sessions.get(tabId);
  if (session) {
    updateSession(tabId, { pendingQuestions: (session.pendingQuestions || []).filter((q) => q.id !== id) });
  }
  return { ok: true };
}

// ─── Message Router ──────────────────────────────────────────────────────────

// Every case that returns `true` MUST call sendResponse exactly once, even on
// failure — otherwise Chrome logs "message channel closed before a response
// was received" once the (invisible, 5-minute) response timeout fires. Route
// all async handlers through this so a forgotten .catch() can't reintroduce
// that bug.
function respondSafely(promise, sendResponse) {
  promise.then(sendResponse).catch((e) => sendResponse({ ok: false, error: String(e && e.message || e) }));
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.type) return;
  const senderTabId = sender.tab ? sender.tab.id : null;

  switch (message.type) {
    case "CS_PAGE_SCANNED":
      handlePageScanned(senderTabId, message.payload);
      return false;

    case "CS_REQUEST_FILE":
      respondSafely(handleFileRequest(senderTabId, message.payload), sendResponse);
      return true;

    case "CS_FILL_PROGRESS":
      updateSession(senderTabId, {
        fieldsTotal: message.payload.total,
        fieldsResolved: message.payload.filled,
        status: message.payload.filled >= message.payload.total ? "done" : "filling",
      });
      return false;

    case "SP_GET_SESSION":
      sendResponse({ session: sessions.get(message.payload.tabId) || null });
      return true;

    case "SP_LIST_SESSIONS":
      sendResponse({ sessions: Array.from(sessions.values()) });
      return true;

    case "SP_OVERRIDE_JOB":
      respondSafely(handleOverrideJob(message.payload.tabId, message.payload.jobId), sendResponse);
      return true;

    case "SP_CAPTURE_JOB":
      respondSafely(handleCaptureJob(message.payload.tabId), sendResponse);
      return true;

    case "SP_TAILOR_RESUME":
      respondSafely(handleTailorResume(message.payload.tabId), sendResponse);
      return true;

    case "SP_TAILOR_COVER_LETTER":
      respondSafely(handleTailorCoverLetter(message.payload.tabId), sendResponse);
      return true;

    case "SP_START_AUTOFILL":
      chrome.tabs.sendMessage(message.payload.tabId, { type: "BG_START_AUTOFILL" });
      updateSession(message.payload.tabId, { autofillActive: true });
      sendResponse({ ok: true });
      return true;

    case "SP_STOP_AUTOFILL":
      chrome.tabs.sendMessage(message.payload.tabId, { type: "BG_STOP_AUTOFILL" });
      updateSession(message.payload.tabId, { autofillActive: false });
      sendResponse({ ok: true });
      return true;

    case "SP_ADD_PROFILE_ANSWER":
      respondSafely(handleAddProfileAnswer(message.payload), sendResponse);
      return true;

    case "SP_REFRESH_MATCH":
      respondSafely(matchJobForSession(message.payload.tabId, {}).then(() => ({ ok: true })), sendResponse);
      return true;

    case "SP_SUBMIT_ANSWER":
      respondSafely(handleSubmitAnswer(message.payload), sendResponse);
      return true;

    case "SP_RESCAN":
      chrome.tabs.sendMessage(message.payload.tabId, { type: "BG_TRIGGER_RESCAN" });
      updateSession(message.payload.tabId, { autofillActive: true });
      return false;

    case "SP_CLICK_NEXT":
      chrome.tabs.sendMessage(message.payload.tabId, { type: "BG_CLICK_NEXT" }, sendResponse);
      return true;

    case "SP_LIST_JOBS":
      respondSafely(api.listJobs(message.payload.search), sendResponse);
      return true;

    case "SP_REFRESH_CACHES":
      respondSafely(refreshCaches().then(() => ({ ok: true })), sendResponse);
      return true;

    case "SP_SAVE_PROFILE":
      respondSafely(
        api.putProfile(message.payload.profile).then(async (saved) => {
          await chrome.storage.local.set({ profile: saved });
          return { ok: true, profile: saved };
        }),
        sendResponse
      );
      return true;

    default:
      return false;
  }
});
