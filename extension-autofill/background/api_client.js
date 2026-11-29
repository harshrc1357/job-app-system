// Thin fetch wrapper around the backend's /api/extension/* endpoints. Runs
// only in the background service worker (an ES module) — content scripts
// never call the backend directly, avoiding page-CSP interference and
// keeping all network access in one auditable place.
const DEFAULT_BASE_URL = "http://localhost:8000";

export async function getBaseUrl() {
  const { backendBaseUrl } = await chrome.storage.local.get("backendBaseUrl");
  return backendBaseUrl || DEFAULT_BASE_URL;
}

async function apiFetch(path, options = {}) {
  const base = await getBaseUrl();
  const resp = await fetch(`${base}${path}`, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  if (!resp.ok) {
    const text = await resp.text().catch(() => "");
    throw new Error(`API ${path} failed: ${resp.status} ${text}`);
  }
  return resp.json();
}

export function getProfile() {
  return apiFetch("/api/extension/profile");
}

export function putProfile(profile) {
  return apiFetch("/api/extension/profile", { method: "PUT", body: JSON.stringify(profile) });
}

export function getFieldAliases() {
  return apiFetch("/api/extension/field-aliases");
}

export function matchJob({ url, company, title }) {
  return apiFetch("/api/extension/match-job", {
    method: "POST",
    body: JSON.stringify({ url: url || "", company: company || "", title: title || "" }),
  });
}

export function listJobs(search = "") {
  return apiFetch(`/api/extension/jobs?search=${encodeURIComponent(search)}`);
}

export function answerQuestion(question, jobId, fieldType, options) {
  return apiFetch("/api/extension/answer", {
    method: "POST",
    body: JSON.stringify({
      question,
      job_id: jobId || "",
      field_type: fieldType || "text",
      options: options || null,
    }),
  });
}

export function saveAnswer(question, answer, category, company) {
  return apiFetch("/api/extension/save-answer", {
    method: "POST",
    body: JSON.stringify({ question, answer, category: category || "open_ended", company: company || "" }),
  });
}

export function fillPlan(ats, fields) {
  return apiFetch("/api/extension/fill-plan", {
    method: "POST",
    body: JSON.stringify({ ats, fields }),
  });
}

export function getJobById(jobId) {
  return apiFetch(`/api/extension/jobs/${encodeURIComponent(jobId)}`);
}

export function postCapture(payload) {
  return apiFetch("/api/capture", { method: "POST", body: JSON.stringify(payload) });
}

export function getRecentCaptures() {
  return apiFetch("/api/capture/recent");
}

export function startResumeTailoring(jobId) {
  return apiFetch(`/api/tailor/${encodeURIComponent(jobId)}/resume`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export function startCoverLetterTailoring(jobId) {
  return apiFetch(`/api/tailor/${encodeURIComponent(jobId)}/cover-letter`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

// Real task status (running/done/error + stage/pct) — used to poll a
// tailoring task to actual completion instead of guessing from file
// presence alone, so a failed task surfaces an error instead of silently
// never updating.
export function getJobTasks(jobId) {
  return apiFetch(`/api/tailor/job/${encodeURIComponent(jobId)}/tasks`);
}

export { DEFAULT_BASE_URL };
