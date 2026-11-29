// Tests the background worker's message router and per-tab session logic
// against a mocked `chrome` global and mocked backend API — this is the
// chrome-API glue layer that jsdom fixture tests can't reach.
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";

vi.mock("../../background/api_client.js", () => ({
  getBaseUrl: vi.fn(async () => "http://localhost:8000"),
  getProfile: vi.fn(async () => ({ identity: { first_name: "Alex" } })),
  putProfile: vi.fn(async (p) => p),
  getFieldAliases: vi.fn(async () => []),
  matchJob: vi.fn(async () => ({ matches: [], best_match_job_id: null })),
  getJobById: vi.fn(),
  listJobs: vi.fn(async () => []),
  answerQuestion: vi.fn(),
  saveAnswer: vi.fn(async () => ({ doc_id: "d1" })),
  fillPlan: vi.fn(async () => []),
  postCapture: vi.fn(async () => ({ success: true })),
  getRecentCaptures: vi.fn(async () => []),
  startResumeTailoring: vi.fn(async () => ({ task_id: "t1" })),
  startCoverLetterTailoring: vi.fn(async () => ({ task_id: "t2" })),
  getJobTasks: vi.fn(async () => []),
}));

vi.mock("../../background/capture.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, captureJob: vi.fn() };
});

import * as api from "../../background/api_client.js";
import { captureJob } from "../../background/capture.js";

const listeners = {};

function makeEvent(name) {
  return { addListener: (fn) => { listeners[name] = fn; } };
}

const chromeMock = {
  runtime: {
    onMessage: makeEvent("message"),
    onInstalled: makeEvent("installed"),
    onStartup: makeEvent("startup"),
    sendMessage: vi.fn(() => Promise.resolve()),
  },
  tabs: {
    onRemoved: makeEvent("tabRemoved"),
    onCreated: makeEvent("tabCreated"),
    onUpdated: makeEvent("tabUpdated"),
    get: vi.fn(async (tabId) => ({ id: tabId, url: "https://boards.greenhouse.io/acme/jobs/1" })),
    sendMessage: vi.fn(),
  },
  storage: {
    local: {
      get: vi.fn(async () => ({ profile: { identity: { first_name: "Alex", email: "alex@example.com" } } })),
      set: vi.fn(async () => {}),
    },
  },
  sidePanel: { setPanelBehavior: vi.fn(() => Promise.resolve()) },
};

/** Dispatch a message through the worker's router; resolves with sendResponse's value. */
function dispatch(message, sender = {}) {
  return new Promise((resolve) => {
    const returned = listeners.message(message, sender, resolve);
    if (returned !== true) resolve(undefined);
  });
}

function getSession(tabId) {
  return dispatch({ type: "SP_GET_SESSION", payload: { tabId } }).then((r) => r.session);
}

async function waitFor(predicate, timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error("waitFor timed out");
}

beforeAll(async () => {
  globalThis.chrome = chromeMock;
  await import("../../background/service_worker.js");
});

beforeEach(async () => {
  vi.clearAllMocks();
  // Reset sessions between tests by closing every known tab.
  const { sessions } = await dispatch({ type: "SP_LIST_SESSIONS" });
  for (const s of sessions) listeners.tabRemoved(s.tabId);
});

describe("message router basics", () => {
  it("SP_GET_SESSION returns null for an unknown tab", async () => {
    expect(await getSession(999)).toBeNull();
  });

  it("CS_FILL_PROGRESS creates and updates the sender tab's session", async () => {
    await dispatch({ type: "CS_FILL_PROGRESS", payload: { filled: 3, total: 10 } }, { tab: { id: 7 } });
    const session = await getSession(7);
    expect(session.fieldsResolved).toBe(3);
    expect(session.fieldsTotal).toBe(10);
    expect(session.status).toBe("filling");
  });

  it("SP_LIST_SESSIONS lists every tab's session independently", async () => {
    await dispatch({ type: "CS_FILL_PROGRESS", payload: { filled: 1, total: 2 } }, { tab: { id: 1 } });
    await dispatch({ type: "CS_FILL_PROGRESS", payload: { filled: 2, total: 2 } }, { tab: { id: 2 } });
    const { sessions } = await dispatch({ type: "SP_LIST_SESSIONS" });
    expect(sessions.map((s) => s.tabId).sort()).toEqual([1, 2]);
    expect(sessions.find((s) => s.tabId === 1).status).toBe("filling");
    expect(sessions.find((s) => s.tabId === 2).status).toBe("done");
  });
});

describe("autofill start/stop", () => {
  it("SP_START_AUTOFILL tells the tab to start and marks the session active", async () => {
    const result = await dispatch({ type: "SP_START_AUTOFILL", payload: { tabId: 50 } });
    expect(result.ok).toBe(true);
    expect(chromeMock.tabs.sendMessage).toHaveBeenCalledWith(50, { type: "BG_START_AUTOFILL" });
    const session = await getSession(50);
    expect(session.autofillActive).toBe(true);
  });

  it("SP_STOP_AUTOFILL tells the tab to stop and marks the session inactive", async () => {
    await dispatch({ type: "SP_START_AUTOFILL", payload: { tabId: 51 } });
    const result = await dispatch({ type: "SP_STOP_AUTOFILL", payload: { tabId: 51 } });
    expect(result.ok).toBe(true);
    expect(chromeMock.tabs.sendMessage).toHaveBeenCalledWith(51, { type: "BG_STOP_AUTOFILL" });
    const session = await getSession(51);
    expect(session.autofillActive).toBe(false);
  });

  it("a new session starts with autofillActive false", async () => {
    const session = await getSession(52); // triggers getOrCreateSession via SP_GET_SESSION? no — use CS_FILL_PROGRESS
    expect(session).toBeNull(); // SP_GET_SESSION doesn't create a session
    await dispatch({ type: "CS_FILL_PROGRESS", payload: { filled: 0, total: 0 } }, { tab: { id: 52 } });
    expect((await getSession(52)).autofillActive).toBe(false);
  });
});

describe("capture flow", () => {
  it("SP_CAPTURE_JOB pins the extracted job to the tab's session", async () => {
    captureJob.mockResolvedValue({ id: "job-1", company: "Acme", role: "AI Engineer", location: "Austin" });
    api.getJobById.mockResolvedValue({
      job_id: "job-1", company: "Acme", role: "AI Engineer", confidence: 1.0,
      resume_pdf_url: null, has_tailored_resume: false,
    });

    const result = await dispatch({ type: "SP_CAPTURE_JOB", payload: { tabId: 5 } });
    expect(result.ok).toBe(true);

    const session = await getSession(5);
    expect(session.jobId).toBe("job-1");
    expect(session.captureState).toBe("captured");
    expect(session.capturedJob.company).toBe("Acme");
    // Pinned lookup was used to refresh the match — not fuzzy matchJob.
    expect(api.getJobById).toHaveBeenCalledWith("job-1");
    expect(api.matchJob).not.toHaveBeenCalled();
  });

  it("capture failure marks the session capture_failed without touching jobId", async () => {
    captureJob.mockRejectedValue(new Error("Timed out waiting for extraction"));
    const result = await dispatch({ type: "SP_CAPTURE_JOB", payload: { tabId: 6 } });
    expect(result.ok).toBe(false);
    const session = await getSession(6);
    expect(session.captureState).toBe("capture_failed");
    expect(session.jobId).toBeNull();
  });

  it("two tabs capturing simultaneously stay fully independent", async () => {
    let resolveA, resolveB;
    captureJob
      .mockImplementationOnce(() => new Promise((r) => (resolveA = r)))
      .mockImplementationOnce(() => new Promise((r) => (resolveB = r)));
    api.getJobById.mockImplementation(async (id) => ({ job_id: id, company: id, role: "r", confidence: 1.0 }));

    const pA = dispatch({ type: "SP_CAPTURE_JOB", payload: { tabId: 11 } });
    const pB = dispatch({ type: "SP_CAPTURE_JOB", payload: { tabId: 22 } });
    await waitFor(async () => (await getSession(11))?.captureState === "capturing");
    await waitFor(async () => (await getSession(22))?.captureState === "capturing");

    // B finishes first, then A — each must land on its own session.
    resolveB({ id: "job-B", company: "BetaCorp", role: "r" });
    await pB;
    resolveA({ id: "job-A", company: "AlphaCorp", role: "r" });
    await pA;

    const a = await getSession(11);
    const b = await getSession(22);
    expect(a.jobId).toBe("job-A");
    expect(b.jobId).toBe("job-B");
    expect(a.capturedJob.company).toBe("AlphaCorp");
    expect(b.capturedJob.company).toBe("BetaCorp");
  });
});

describe("page scan and matching", () => {
  it("uses fuzzy matchJob when the tab has no pinned job", async () => {
    api.matchJob.mockResolvedValue({
      matches: [{ job_id: "fuzzy-1", company: "Acme", role: "Eng", confidence: 0.8 }],
      best_match_job_id: "fuzzy-1",
    });
    await dispatch(
      { type: "CS_PAGE_SCANNED", payload: { url: "https://a.com", ats: "generic", companyGuess: "Acme", titleGuess: "Eng", fields: [] } },
      { tab: { id: 30 } }
    );
    await waitFor(async () => (await getSession(30))?.jobMatch != null);
    const session = await getSession(30);
    expect(session.jobMatch.job_id).toBe("fuzzy-1");
    expect(api.matchJob).toHaveBeenCalled();
  });

  it("uses the pinned jobId (no fuzzy match) when the tab captured a job", async () => {
    captureJob.mockResolvedValue({ id: "pinned-1", company: "Acme", role: "Eng" });
    api.getJobById.mockResolvedValue({ job_id: "pinned-1", company: "Acme", role: "Eng", confidence: 1.0 });
    await dispatch({ type: "SP_CAPTURE_JOB", payload: { tabId: 31 } });
    vi.clearAllMocks();
    api.getJobById.mockResolvedValue({ job_id: "pinned-1", company: "Acme", role: "Eng", confidence: 1.0 });

    await dispatch(
      { type: "CS_PAGE_SCANNED", payload: { url: "https://apply.acme.com", ats: "greenhouse", fields: [] } },
      { tab: { id: 31 } }
    );
    await waitFor(async () => (await getSession(31))?.jobMatch != null);
    expect(api.getJobById).toHaveBeenCalledWith("pinned-1");
    expect(api.matchJob).not.toHaveBeenCalled();
  });

  it("routes plan entries: profile fill, ask_user question, and skip", async () => {
    api.fillPlan.mockResolvedValue([
      { label: "First Name", action: "profile", profile_path: "identity.first_name" },
      { label: "Why us?", action: "qa", question: "Why us?" },
      { label: "decoration", action: "skip" },
    ]);
    api.answerQuestion.mockResolvedValue({ tier: "ask_user", answer: "" });

    await dispatch(
      {
        type: "CS_PAGE_SCANNED",
        payload: {
          url: "https://a.com", ats: "generic",
          fields: [
            { id: 0, label: "First Name", field_type: "text" },
            { id: 1, label: "Why us?", field_type: "textarea" },
            { id: 2, label: "decoration", field_type: "text" },
          ],
        },
      },
      { tab: { id: 40 } }
    );

    await waitFor(async () => (await getSession(40))?.status === "awaiting_answers");
    const session = await getSession(40);
    expect(session.pendingQuestions).toHaveLength(1);
    expect(session.pendingQuestions[0].question).toBe("Why us?");

    // The profile field became a fill instruction pushed to the tab, tagged
    // with its profile path so the content script can apply EEO-aware
    // polarity matching for sensitive fields.
    const call = chromeMock.tabs.sendMessage.mock.calls.find(([, m]) => m.type === "BG_FILL_INSTRUCTIONS");
    expect(call[1].payload.instructions).toEqual([
      { id: 0, action: "value", value: "Alex", path: "identity.first_name" },
    ]);
  });

  it("passes the source field's field_type/options through to answerQuestion for qa fields", async () => {
    api.matchJob.mockResolvedValue({ matches: [], best_match_job_id: null });
    api.fillPlan.mockResolvedValue([{ label: "Veteran status", action: "qa", question: "Veteran status" }]);
    api.answerQuestion.mockResolvedValue({ tier: "ask_user", answer: "" });

    const options = [{ value: "yes", text: "Yes" }, { value: "no", text: "No" }];
    await dispatch(
      {
        type: "CS_PAGE_SCANNED",
        payload: {
          url: "https://a.com", ats: "generic",
          fields: [{ id: 0, label: "Veteran status", field_type: "radio", options }],
        },
      },
      { tab: { id: 41 } }
    );

    await waitFor(() => api.answerQuestion.mock.calls.length > 0);
    expect(api.answerQuestion).toHaveBeenCalledWith("Veteran status", "", "radio", options);
  });

  it("SP_SUBMIT_ANSWER saves to the profile, notifies the tab, and clears the pending question", async () => {
    api.matchJob.mockResolvedValue({ matches: [], best_match_job_id: null });
    api.fillPlan.mockResolvedValue([{ label: "Q", action: "qa", question: "Q" }]);
    api.answerQuestion.mockResolvedValue({ tier: "ask_user", answer: "" });
    api.getProfile.mockResolvedValueOnce({ identity: { first_name: "Alex" } });
    await dispatch(
      { type: "CS_PAGE_SCANNED", payload: { url: "https://a.com", ats: "generic", fields: [{ id: 9, label: "Q", field_type: "text" }] } },
      { tab: { id: 41 } }
    );
    await waitFor(async () => (await getSession(41))?.pendingQuestions?.length === 1);

    await dispatch({ type: "SP_SUBMIT_ANSWER", payload: { tabId: 41, id: 9, question: "Q", answer: "my answer", save: true } });
    // "Save & Fill" now teaches a constant answer into profile.custom_answers, not RAG.
    expect(api.putProfile).toHaveBeenCalledWith({
      identity: { first_name: "Alex" },
      custom_answers: [{ label: "Q", answer: "my answer" }],
    });
    expect(chromeMock.tabs.sendMessage).toHaveBeenCalledWith(41, {
      type: "BG_ANSWER_RESOLVED", payload: { id: 9, value: "my answer" },
    });
    expect((await getSession(41)).pendingQuestions).toHaveLength(0);
  });

  it("SP_SUBMIT_ANSWER with save:false fills without writing to the profile", async () => {
    await dispatch({
      type: "SP_SUBMIT_ANSWER",
      payload: { tabId: 42, id: 3, question: "Q", answer: "one-off", save: false },
    });
    expect(api.putProfile).not.toHaveBeenCalled();
    expect(chromeMock.tabs.sendMessage).toHaveBeenCalledWith(42, {
      type: "BG_ANSWER_RESOLVED", payload: { id: 3, value: "one-off" },
    });
  });

  it("SP_ADD_PROFILE_ANSWER appends a deduped custom answer to the profile", async () => {
    api.getProfile.mockResolvedValueOnce({
      identity: { first_name: "Alex" },
      custom_answers: [{ label: "Are you 18 or older?", answer: "No (stale)" }],
    });
    const result = await dispatch({
      type: "SP_ADD_PROFILE_ANSWER",
      payload: { question: "are you 18 or older?", answer: "Yes" },
    });
    expect(result).toEqual({ ok: true });
    // Same question (case-insensitive) updates in place rather than duplicating.
    expect(api.putProfile).toHaveBeenCalledWith({
      identity: { first_name: "Alex" },
      custom_answers: [{ label: "are you 18 or older?", answer: "Yes" }],
    });
  });

  it("SP_ADD_PROFILE_ANSWER surfaces an error when the profile save fails", async () => {
    api.getProfile.mockResolvedValueOnce({ identity: {}, custom_answers: [] });
    api.putProfile.mockRejectedValueOnce(new Error("backend offline"));
    const result = await dispatch({
      type: "SP_ADD_PROFILE_ANSWER",
      payload: { question: "Q", answer: "A" },
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("backend offline");
  });
});

describe("message channel always responds (regression)", () => {
  // Chrome logs "message channel closed before a response was received" when
  // a listener returns `true` but the promise it's awaiting rejects and
  // nothing calls sendResponse. Every async case must resolve *some* response
  // even when the underlying backend call throws — these prove it.

  it("CS_REQUEST_FILE responds with an error object when the file fetch throws", async () => {
    await dispatch({ type: "SP_OVERRIDE_JOB", payload: { tabId: 100, jobId: "j1" } });
    api.getJobById.mockResolvedValue({ job_id: "j1", company: "C", role: "R", resume_pdf_url: "/resumes-files/x.pdf" });
    await dispatch({ type: "SP_OVERRIDE_JOB", payload: { tabId: 100, jobId: "j1" } });

    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(() => Promise.reject(new Error("network down")));
    try {
      const response = await dispatch(
        { type: "CS_REQUEST_FILE", payload: { uploadType: "resume" } },
        { tab: { id: 100 } }
      );
      expect(response).toEqual({ error: "network down" });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("SP_SUBMIT_ANSWER still responds ok when the profile save rejects", async () => {
    api.getProfile.mockResolvedValueOnce({ identity: {}, custom_answers: [] });
    api.putProfile.mockRejectedValueOnce(new Error("backend offline"));
    const response = await dispatch({
      type: "SP_SUBMIT_ANSWER",
      payload: { tabId: 101, id: 1, question: "Q?", answer: "A", save: true },
    });
    expect(response).toEqual({ ok: true });
    // The field still gets filled with the typed answer even though saving failed.
    expect(chromeMock.tabs.sendMessage).toHaveBeenCalledWith(101, {
      type: "BG_ANSWER_RESOLVED", payload: { id: 1, value: "A" },
    });
  });

  it("respondSafely's generic fallback catches an unexpected rejection from any handler", async () => {
    api.getJobById.mockRejectedValueOnce(new Error("boom"));
    api.matchJob.mockRejectedValueOnce(new Error("also boom"));
    // matchJobForSession swallows both internally, so SP_REFRESH_MATCH should
    // still resolve {ok:true} rather than hang even in a worst-case double failure.
    const response = await dispatch({ type: "SP_REFRESH_MATCH", payload: { tabId: 102 } });
    expect(response).toEqual({ ok: true });
  });
});

describe("session lifecycle", () => {
  it("a new tab inherits the opener tab's pinned job", async () => {
    captureJob.mockResolvedValue({ id: "job-X", company: "Xco", role: "Eng" });
    api.getJobById.mockResolvedValue({ job_id: "job-X", company: "Xco", role: "Eng", confidence: 1.0 });
    await dispatch({ type: "SP_CAPTURE_JOB", payload: { tabId: 50 } });

    listeners.tabCreated({ id: 51, openerTabId: 50 });
    const child = await getSession(51);
    expect(child.jobId).toBe("job-X");
    expect(child.captureState).toBe("captured");
  });

  it("new tab with no opener session inherits nothing", async () => {
    listeners.tabCreated({ id: 61, openerTabId: 60 });
    expect(await getSession(61)).toBeNull();
  });

  it("cross-origin navigation FROM a job board keeps the job pin", async () => {
    captureJob.mockResolvedValue({ id: "job-K", company: "Kco", role: "Eng" });
    api.getJobById.mockResolvedValue({ job_id: "job-K", company: "Kco", role: "Eng", confidence: 1.0 });
    await dispatch({ type: "SP_CAPTURE_JOB", payload: { tabId: 70 } });
    // Simulate the scan that recorded the job-board URL on the session.
    await dispatch(
      { type: "CS_PAGE_SCANNED", payload: { url: "https://www.linkedin.com/jobs/view/1", ats: "generic", fields: [] } },
      { tab: { id: 70 } }
    );
    await waitFor(async () => (await getSession(70))?.url !== "");

    listeners.tabUpdated(70, { url: "https://boards.greenhouse.io/kco/jobs/1" });
    const session = await getSession(70);
    expect(session.jobId).toBe("job-K");
    expect(session.captureState).toBe("captured");
    expect(session.pendingQuestions).toEqual([]); // rest of the session is fresh
  });

  it("cross-origin navigation from a NON-job-board page resets everything", async () => {
    captureJob.mockResolvedValue({ id: "job-Z", company: "Zco", role: "Eng" });
    api.getJobById.mockResolvedValue({ job_id: "job-Z", company: "Zco", role: "Eng", confidence: 1.0 });
    await dispatch({ type: "SP_CAPTURE_JOB", payload: { tabId: 71 } });
    await dispatch(
      { type: "CS_PAGE_SCANNED", payload: { url: "https://boards.greenhouse.io/zco/jobs/1", ats: "greenhouse", fields: [] } },
      { tab: { id: 71 } }
    );
    await waitFor(async () => (await getSession(71))?.url !== "");

    listeners.tabUpdated(71, { url: "https://jobs.lever.co/other-company/2" });
    const session = await getSession(71);
    expect(session.jobId).toBeNull();
    expect(session.captureState).toBe("none");
  });

  it("same-origin navigation (multi-page ATS flow) does not reset the session", async () => {
    await dispatch(
      { type: "CS_PAGE_SCANNED", payload: { url: "https://acme.wd5.myworkdayjobs.com/page1", ats: "workday", fields: [] } },
      { tab: { id: 72 } }
    );
    await waitFor(async () => (await getSession(72))?.url !== "");
    await dispatch({ type: "CS_FILL_PROGRESS", payload: { filled: 4, total: 9 } }, { tab: { id: 72 } });

    listeners.tabUpdated(72, { url: "https://acme.wd5.myworkdayjobs.com/page2" });
    const session = await getSession(72);
    expect(session.fieldsResolved).toBe(4);
  });

  it("closing a tab deletes its session", async () => {
    await dispatch({ type: "CS_FILL_PROGRESS", payload: { filled: 1, total: 1 } }, { tab: { id: 80 } });
    expect(await getSession(80)).not.toBeNull();
    listeners.tabRemoved(80);
    expect(await getSession(80)).toBeNull();
  });
});

describe("override and tailoring", () => {
  it("SP_OVERRIDE_JOB pins the chosen job", async () => {
    api.getJobById.mockResolvedValue({ job_id: "manual-1", company: "Chosen", role: "Eng", confidence: 1.0 });
    await dispatch({ type: "SP_OVERRIDE_JOB", payload: { tabId: 90, jobId: "manual-1" } });
    const session = await getSession(90);
    expect(session.jobId).toBe("manual-1");
    expect(session.jobMatch.company).toBe("Chosen");
  });

  it("SP_TAILOR_RESUME starts tailoring for the pinned job", async () => {
    api.getJobById.mockResolvedValue({ job_id: "manual-2", company: "C", role: "R", confidence: 1.0 });
    await dispatch({ type: "SP_OVERRIDE_JOB", payload: { tabId: 91, jobId: "manual-2" } });
    const result = await dispatch({ type: "SP_TAILOR_RESUME", payload: { tabId: 91 } });
    expect(result.ok).toBe(true);
    expect(api.startResumeTailoring).toHaveBeenCalledWith("manual-2");
  });

  it("SP_TAILOR_RESUME fails cleanly when no job is pinned", async () => {
    const result = await dispatch({ type: "SP_TAILOR_RESUME", payload: { tabId: 92 } });
    expect(result.ok).toBe(false);
  });

  it("SP_TAILOR_RESUME marks the session running immediately, independent of button labels", async () => {
    api.getJobById.mockResolvedValue({ job_id: "manual-6", company: "C", role: "R", confidence: 1.0 });
    await dispatch({ type: "SP_OVERRIDE_JOB", payload: { tabId: 96, jobId: "manual-6" } });
    api.getJobTasks.mockResolvedValue([]);

    const result = await dispatch({ type: "SP_TAILOR_RESUME", payload: { tabId: 96 } });
    expect(result.ok).toBe(true);
    expect((await getSession(96)).tailorResume).toEqual({ status: "running", stage: "Starting…", pct: 0 });
  });

  it("SP_TAILOR_RESUME polls the real task status through to done and refreshes the match", async () => {
    api.getJobById.mockResolvedValue({ job_id: "manual-3", company: "C", role: "R", confidence: 1.0 });
    await dispatch({ type: "SP_OVERRIDE_JOB", payload: { tabId: 93, jobId: "manual-3" } });

    api.startResumeTailoring.mockResolvedValue({ task_id: "task-r1" });
    api.getJobTasks.mockResolvedValue([{ id: "task-r1", status: "done" }]);
    api.getJobById.mockResolvedValue({
      job_id: "manual-3", company: "C", role: "R", confidence: 1.0,
      resume_pdf_url: "/resumes-files/manual-3/resume.pdf", has_tailored_resume: true,
    });

    await dispatch({ type: "SP_TAILOR_RESUME", payload: { tabId: 93 } });
    await waitFor(async () => (await getSession(93))?.tailorResume?.status === "done");
    const session = await getSession(93);
    expect(session.jobMatch.resume_pdf_url).toBe("/resumes-files/manual-3/resume.pdf");
  });

  it("surfaces a tailoring failure instead of leaving the status stuck on 'tailoring…'", async () => {
    api.getJobById.mockResolvedValue({ job_id: "manual-4", company: "C", role: "R", confidence: 1.0 });
    await dispatch({ type: "SP_OVERRIDE_JOB", payload: { tabId: 94, jobId: "manual-4" } });

    api.startResumeTailoring.mockResolvedValue({ task_id: "task-r2" });
    api.getJobTasks.mockResolvedValue([{ id: "task-r2", status: "error", error_msg: "pdflatex crashed" }]);

    await dispatch({ type: "SP_TAILOR_RESUME", payload: { tabId: 94 } });
    await waitFor(async () => (await getSession(94))?.tailorResume?.status === "error");
    const session = await getSession(94);
    expect(session.tailorResume.error).toBe("pdflatex crashed");
  });

  it("SP_TAILOR_COVER_LETTER polls its own task status through to done, independent of the resume's", async () => {
    api.getJobById.mockResolvedValue({ job_id: "manual-5", company: "C", role: "R", confidence: 1.0 });
    await dispatch({ type: "SP_OVERRIDE_JOB", payload: { tabId: 95, jobId: "manual-5" } });

    api.startCoverLetterTailoring.mockResolvedValue({ task_id: "task-c1" });
    api.getJobTasks.mockResolvedValue([{ id: "task-c1", status: "done" }]);
    api.getJobById.mockResolvedValue({
      job_id: "manual-5", company: "C", role: "R", confidence: 1.0,
      cover_letter_url: "/resumes-files/manual-5/cover_letter.pdf",
    });

    const result = await dispatch({ type: "SP_TAILOR_COVER_LETTER", payload: { tabId: 95 } });
    expect(result.ok).toBe(true);
    await waitFor(async () => (await getSession(95))?.tailorCoverLetter?.status === "done");
    const session = await getSession(95);
    expect(session.jobMatch.cover_letter_url).toBe("/resumes-files/manual-5/cover_letter.pdf");
  });
});
