// Side panel controller. Always reflects the currently active tab's
// independent session (tabId-keyed in the background), so switching tabs
// switches which application's state is shown — no cross-tab bleed.
let activeTabId = null;
let backendBaseUrl = "http://localhost:8000";
chrome.storage.local.get("backendBaseUrl").then(({ backendBaseUrl: v }) => {
  if (v) backendBaseUrl = v;
});

const els = {
  captureCard: document.getElementById("captureCard"),
  captureBtn: document.getElementById("captureBtn"),
  autofillStartBtn: document.getElementById("autofillStartBtn"),
  autofillStopBtn: document.getElementById("autofillStopBtn"),
  autofillHint: document.getElementById("autofillHint"),
  tailorBtn: document.getElementById("tailorBtn"),
  tailorResumeStatus: document.getElementById("tailorResumeStatus"),
  tailorCoverLetterBtn: document.getElementById("tailorCoverLetterBtn"),
  tailorCoverLetterStatus: document.getElementById("tailorCoverLetterStatus"),
  refreshMatchBtn: document.getElementById("refreshMatchBtn"),
  atsBadge: document.getElementById("atsBadge"),
  statusText: document.getElementById("statusText"),
  progressFill: document.getElementById("progressFill"),
  progressText: document.getElementById("progressText"),
  clickNextBtn: document.getElementById("clickNextBtn"),
  matchCard: document.getElementById("matchCard"),
  overridePickerBtn: document.getElementById("overridePickerBtn"),
  overridePicker: document.getElementById("overridePicker"),
  overrideSearch: document.getElementById("overrideSearch"),
  overrideList: document.getElementById("overrideList"),
  questionsList: document.getElementById("questionsList"),
  noQuestions: document.getElementById("noQuestions"),
  sessionsStrip: document.getElementById("sessionsStrip"),
  rescanBtn: document.getElementById("rescanBtn"),
  optionsBtn: document.getElementById("optionsBtn"),
  qaQuestion: document.getElementById("qaQuestion"),
  qaAnswer: document.getElementById("qaAnswer"),
  qaAddBtn: document.getElementById("qaAddBtn"),
  qaKbStatus: document.getElementById("qaKbStatus"),
};

function sendMessage(message) {
  return chrome.runtime.sendMessage(message);
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function refreshForActiveTab() {
  const tab = await getActiveTab();
  if (!tab) return;
  activeTabId = tab.id;
  const { session } = await sendMessage({ type: "SP_GET_SESSION", payload: { tabId: activeTabId } });
  renderSession(session);
  renderSessionsStrip();
}

function renderSession(session) {
  if (!session) {
    renderCapture(null);
    els.atsBadge.textContent = "—";
    els.statusText.textContent = "no session on this tab";
    els.progressFill.style.width = "0%";
    els.progressText.textContent = "0 / 0";
    els.matchCard.innerHTML = '<p class="muted">Navigate to a job page to capture it, or an application page to fill it.</p>';
    els.clickNextBtn.classList.add("hidden");
    els.tailorBtn.classList.add("hidden");
    els.tailorCoverLetterBtn.classList.add("hidden");
    els.refreshMatchBtn.classList.add("hidden");
    els.autofillStartBtn.classList.remove("hidden");
    els.autofillStartBtn.disabled = true;
    els.autofillStopBtn.classList.add("hidden");
    els.autofillHint.textContent = "";
    els.tailorResumeStatus.textContent = "";
    els.tailorCoverLetterStatus.textContent = "";
    renderQuestions([]);
    return;
  }

  renderCapture(session);
  els.atsBadge.textContent = session.ats || "generic";
  els.statusText.textContent = (session.status || "idle").replace(/_/g, " ");

  const pct = session.fieldsTotal ? Math.round((session.fieldsResolved / session.fieldsTotal) * 100) : 0;
  els.progressFill.style.width = `${pct}%`;
  els.progressText.textContent = `${session.fieldsResolved || 0} / ${session.fieldsTotal || 0}`;

  els.clickNextBtn.classList.toggle("hidden", session.ats !== "workday");

  renderMatch(session);
  renderQuestions(session.pendingQuestions || []);
}

function renderCapture(session) {
  const state = session ? session.captureState : "none";
  els.captureBtn.disabled = state === "capturing";

  if (state === "capturing") {
    els.captureBtn.textContent = "Capturing…";
    els.captureCard.innerHTML = `<p class="muted">⏳ ${escapeHtml(session.captureLabel || "Working…")}</p>`;
  } else if (state === "captured") {
    els.captureBtn.textContent = "Capture again";
    const job = session.capturedJob;
    els.captureCard.innerHTML = job
      ? `<div class="company">✅ ${escapeHtml(job.company || "?")} — ${escapeHtml(job.role || "?")}</div>
         <div class="confidence">${escapeHtml(job.location || "")} · pinned to this tab</div>`
      : `<p class="muted">✅ ${escapeHtml(session.captureLabel || "Captured")}</p>`;
  } else if (state === "capture_failed") {
    els.captureBtn.textContent = "Retry capture";
    els.captureCard.innerHTML = `<p class="muted">❌ ${escapeHtml(session.captureLabel || "Capture failed")}</p>`;
  } else {
    els.captureBtn.textContent = "Capture this job";
    els.captureCard.innerHTML = '<p class="muted">Capture this page into your job tracker.</p>';
  }
}

function renderMatch(session) {
  const match = session.jobMatch;
  const pinnedWithoutResume = match && session.jobId && !match.resume_pdf_url;
  const resumeReady = !!(match && match.resume_pdf_url);

  // Tailor + refresh only make sense for a pinned job that has no resume yet.
  els.tailorBtn.classList.toggle("hidden", !pinnedWithoutResume);
  els.refreshMatchBtn.classList.toggle("hidden", !pinnedWithoutResume);
  // Cover letter is independent of resume readiness — offer it any time a
  // job is pinned, whether or not the resume itself is ready yet.
  els.tailorCoverLetterBtn.classList.toggle("hidden", !session.jobId);

  // Button labels always stay "Tailor Resume" / "Tailor Cover Letter" — real
  // progress goes in the status line below each button instead, driven by
  // the worker's task-status poll (running/done/error/timed_out), not by a
  // one-shot message overwritten on the button itself.
  els.tailorBtn.disabled = session.tailorResume?.status === "running";
  els.tailorCoverLetterBtn.disabled = session.tailorCoverLetter?.status === "running";
  renderTailorStatus(els.tailorResumeStatus, session.tailorResume);
  renderTailorStatus(els.tailorCoverLetterStatus, session.tailorCoverLetter);

  // Autofill is gated on a tailored resume being ready — this is what makes
  // "capture -> tailor -> autofill" work without a manual resume swap.
  // While active, Stop replaces Start; Start reappears once stopped.
  const autofillActive = !!session.autofillActive;
  els.autofillStartBtn.classList.toggle("hidden", autofillActive);
  els.autofillStopBtn.classList.toggle("hidden", !autofillActive);
  els.autofillStartBtn.disabled = !resumeReady;

  if (autofillActive) {
    els.autofillHint.textContent = "Autofill is running — watching for new fields as the form changes.";
  } else if (resumeReady) {
    els.autofillHint.textContent = "";
  } else if (session.jobId) {
    els.autofillHint.textContent = "Tailor a resume for this job before autofilling.";
  } else {
    els.autofillHint.textContent = "Capture this job (or choose a resume manually) before autofilling.";
  }

  if (!match) {
    const guess = session.companyGuess || session.titleGuess
      ? ` (detected: ${session.companyGuess || "?"} — ${session.titleGuess || "?"})`
      : "";
    els.matchCard.innerHTML = `<p class="muted">No confident resume match found${guess}. Pick one manually below.</p>`;
    return;
  }

  const pinNote = session.jobId ? " · pinned" : ` · confidence ${(match.confidence * 100).toFixed(0)}%`;
  els.matchCard.innerHTML = `
    <div class="company">${escapeHtml(match.company)} — ${escapeHtml(match.role)}</div>
    <div class="confidence">${match.resume_pdf_url ? "resume ready" : "no tailored resume yet"}${pinNote}</div>
    ${match.resume_pdf_url ? `<div><a href="${escapeAttr(backendBaseUrl + match.resume_pdf_url)}" target="_blank">View resume</a></div>` : ""}
    ${match.cover_letter_url ? `<div><a href="${escapeAttr(backendBaseUrl + match.cover_letter_url)}" target="_blank">View cover letter</a></div>` : ""}
  `;
}

function renderTailorStatus(el, status) {
  if (!status) {
    el.textContent = "";
    return;
  }
  if (status.status === "running") {
    el.textContent = `⏳ ${status.stage || "Tailoring…"}${status.pct ? ` (${status.pct}%)` : ""}`;
  } else if (status.status === "done") {
    el.textContent = "✅ Done.";
  } else if (status.status === "error") {
    el.textContent = `❌ ${status.error || "Tailoring failed."}`;
  } else if (status.status === "timed_out") {
    el.textContent = "⚠️ Taking longer than expected — check the dashboard.";
  } else {
    el.textContent = "";
  }
}

function renderQuestions(questions) {
  els.questionsList.innerHTML = "";
  els.noQuestions.classList.toggle("hidden", questions.length > 0);

  for (const q of questions) {
    const li = document.createElement("li");
    li.className = "question-card";
    li.innerHTML = `
      <div class="q-text">${escapeHtml(q.question)}</div>
      <textarea data-id="${q.id}">${escapeHtml(q.suggested || "")}</textarea>
      <div class="q-actions">
        <button class="save-btn" data-id="${q.id}" data-question="${escapeAttr(q.question)}">Save to Profile &amp; Fill</button>
        <button class="fill-btn" data-id="${q.id}" data-question="${escapeAttr(q.question)}">Fill only</button>
      </div>
    `;
    els.questionsList.appendChild(li);
  }

  els.questionsList.querySelectorAll(".save-btn, .fill-btn").forEach((btn) => {
    btn.addEventListener("click", onSubmitAnswer);
  });
}

async function onSubmitAnswer(e) {
  const btn = e.currentTarget;
  const id = Number(btn.dataset.id);
  const question = btn.dataset.question;
  const save = btn.classList.contains("save-btn");
  const textarea = els.questionsList.querySelector(`textarea[data-id="${id}"]`);
  const answer = textarea ? textarea.value.trim() : "";
  if (!answer) return;

  btn.disabled = true;
  await sendMessage({ type: "SP_SUBMIT_ANSWER", payload: { tabId: activeTabId, id, question, answer, save } });
  await refreshForActiveTab();
}

function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = text ?? "";
  return div.innerHTML;
}

function escapeAttr(text) {
  return escapeHtml(text).replace(/"/g, "&quot;");
}

// ─── Override Picker ──────────────────────────────────────────────────────

els.overridePickerBtn.addEventListener("click", async () => {
  els.overridePicker.classList.toggle("hidden");
  if (!els.overridePicker.classList.contains("hidden")) {
    await loadOverrideList("");
  }
});

let overrideDebounce = null;
els.overrideSearch.addEventListener("input", () => {
  if (overrideDebounce) clearTimeout(overrideDebounce);
  overrideDebounce = setTimeout(() => loadOverrideList(els.overrideSearch.value), 250);
});

async function loadOverrideList(search) {
  const response = await sendMessage({ type: "SP_LIST_JOBS", payload: { search } });
  const jobs = response.jobs || response || [];
  els.overrideList.innerHTML = "";
  for (const job of Array.isArray(jobs) ? jobs : []) {
    const li = document.createElement("li");
    li.textContent = `${job.company} — ${job.role}`;
    li.addEventListener("click", async () => {
      await sendMessage({ type: "SP_OVERRIDE_JOB", payload: { tabId: activeTabId, jobId: job.job_id } });
      els.overridePicker.classList.add("hidden");
      await refreshForActiveTab();
    });
    els.overrideList.appendChild(li);
  }
}

// ─── Sessions Strip (per-tab visibility) ────────────────────────────────────

async function renderSessionsStrip() {
  const { sessions } = await sendMessage({ type: "SP_LIST_SESSIONS" });
  els.sessionsStrip.innerHTML = "";
  for (const s of sessions || []) {
    const chip = document.createElement("span");
    chip.className = "session-chip" + (s.tabId === activeTabId ? " active" : "");
    const label =
      (s.capturedJob && s.capturedJob.company) ||
      (s.jobMatch && s.jobMatch.company) ||
      s.companyGuess || s.ats || "tab";
    const stage = s.captureState === "capturing" ? "capturing" : s.status;
    chip.textContent = `${label} (${stage})`;
    chip.title = s.url || "";
    chip.addEventListener("click", async () => {
      try {
        await chrome.tabs.update(s.tabId, { active: true });
      } catch (e) {
        /* tab may have closed */
      }
    });
    els.sessionsStrip.appendChild(chip);
  }
}

// ─── Controls ────────────────────────────────────────────────────────────────

els.rescanBtn.addEventListener("click", () => sendMessage({ type: "SP_RESCAN", payload: { tabId: activeTabId } }));
els.optionsBtn.addEventListener("click", () => chrome.runtime.openOptionsPage());
els.clickNextBtn.addEventListener("click", () => sendMessage({ type: "SP_CLICK_NEXT", payload: { tabId: activeTabId } }));

els.captureBtn.addEventListener("click", async () => {
  els.captureBtn.disabled = true;
  // The worker owns the capture and streams progress via BG_SESSION_UPDATED,
  // so this response only matters for the failure toast.
  const result = await sendMessage({ type: "SP_CAPTURE_JOB", payload: { tabId: activeTabId } });
  if (result && !result.ok) await refreshForActiveTab();
});

els.tailorBtn.addEventListener("click", async () => {
  els.tailorBtn.disabled = true;
  const result = await sendMessage({ type: "SP_TAILOR_RESUME", payload: { tabId: activeTabId } });
  if (!result || !result.ok) {
    els.tailorBtn.disabled = false;
    els.tailorResumeStatus.textContent = `❌ ${(result && result.error) || "unknown error"}`;
  }
  await refreshForActiveTab();
});

els.tailorCoverLetterBtn.addEventListener("click", async () => {
  els.tailorCoverLetterBtn.disabled = true;
  const result = await sendMessage({ type: "SP_TAILOR_COVER_LETTER", payload: { tabId: activeTabId } });
  if (!result || !result.ok) {
    els.tailorCoverLetterBtn.disabled = false;
    els.tailorCoverLetterStatus.textContent = `❌ ${(result && result.error) || "unknown error"}`;
  }
  await refreshForActiveTab();
});

els.refreshMatchBtn.addEventListener("click", async () => {
  els.refreshMatchBtn.disabled = true;
  await sendMessage({ type: "SP_REFRESH_MATCH", payload: { tabId: activeTabId } });
  els.refreshMatchBtn.disabled = false;
  await refreshForActiveTab();
});

els.autofillStartBtn.addEventListener("click", async () => {
  await sendMessage({ type: "SP_START_AUTOFILL", payload: { tabId: activeTabId } });
  await refreshForActiveTab();
});

els.autofillStopBtn.addEventListener("click", async () => {
  await sendMessage({ type: "SP_STOP_AUTOFILL", payload: { tabId: activeTabId } });
  await refreshForActiveTab();
});

els.qaAddBtn.addEventListener("click", async () => {
  const question = els.qaQuestion.value.trim();
  const answer = els.qaAnswer.value.trim();
  if (!question || !answer) {
    els.qaKbStatus.textContent = "Both question and answer are required.";
    return;
  }
  els.qaAddBtn.disabled = true;
  const result = await sendMessage({ type: "SP_ADD_PROFILE_ANSWER", payload: { question, answer } });
  els.qaAddBtn.disabled = false;
  if (result && result.ok) {
    els.qaQuestion.value = "";
    els.qaAnswer.value = "";
    els.qaKbStatus.textContent = "Saved to profile.";
  } else {
    els.qaKbStatus.textContent = `Error: ${(result && result.error) || "unknown"}`;
  }
  setTimeout(() => (els.qaKbStatus.textContent = ""), 3000);
});

// ─── Live Updates ────────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((message) => {
  if (message.type === "BG_SESSION_UPDATED" && message.payload.tabId === activeTabId) {
    renderSession(message.payload.session);
    renderSessionsStrip();
  }
});

chrome.tabs.onActivated.addListener(refreshForActiveTab);
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (tabId === activeTabId && changeInfo.status === "loading") refreshForActiveTab();
});

refreshForActiveTab();
