// Orchestrates a single frame's autofill session: detect ATS, extract
// fields, resolve what can be resolved deterministically (fast path), hand
// the rest to the background service worker (profile/RAG/LLM "brain"), apply
// results, and keep watching for dynamically-revealed fields.
//
// Runs in every frame (manifest `all_frames: true`) so same-origin AND
// cross-origin iframes (e.g. an embedded Greenhouse widget on a company
// careers page) each independently scan + fill their own document — no
// manual iframe-reaching-in required.
(function (root) {
  "use strict";

  if (typeof chrome === "undefined" || !chrome.runtime || !chrome.runtime.sendMessage) return;

  const JAA = root.JAA;
  const state = {
    ats: "generic",
    records: [],       // extracted field records, each with a stable __id
    seenSignatures: new Set(),
    nextId: 0,
    profile: null,
    filledCount: 0,
    // Autofill only ever runs when explicitly triggered (side panel button
    // or Rescan) — this frame does NOT extract/fill fields on every page
    // load, only on install-idle detection for capture/match purposes.
    started: false,
    autofillActive: false,
    mutationObserver: null,
  };

  function fieldSignature(record) {
    return [JAA.normalizeLabel(record.label), record.field_type, record.name].join("|");
  }

  function detectFileUploadType(record) {
    if (record.field_type !== "file") return null;
    const text = (record.label + " " + record.surrounding_context).toLowerCase();
    if (["resume", "cv", "curriculum"].some((k) => text.includes(k))) return "resume";
    if (["cover letter", "cover_letter", "coverletter"].some((k) => text.includes(k))) return "cover_letter";
    return "other";
  }

  function guessCompanyAndTitle() {
    const title = root.document.title || "";
    const parts = title.split(/ at | - | \| /i).map((s) => s.trim()).filter(Boolean);
    let titleGuess = parts[0] || "";
    let companyGuess = parts.length > 1 ? parts[parts.length - 1] : "";

    const h1 = root.document.querySelector("h1");
    if (h1 && h1.textContent.trim() && !titleGuess) titleGuess = h1.textContent.trim();

    const ogSite = root.document.querySelector('meta[property="og:site_name"]');
    if (ogSite && ogSite.content && !companyGuess) companyGuess = ogSite.content.trim();

    return { companyGuess, titleGuess };
  }

  async function fillResumeUpload(record, uploadType) {
    const response = await chrome.runtime.sendMessage({
      type: "CS_REQUEST_FILE",
      payload: { uploadType },
    });
    if (!response || !response.base64) return { ok: false, reason: "no file available" };
    return JAA.fillField(record, response, undefined);
  }

  async function resolveDeterministic(records) {
    const unresolved = [];
    for (const record of records) {
      record.__id = state.nextId++;

      if (record.field_type === "file") {
        const uploadType = detectFileUploadType(record);
        if (uploadType && uploadType !== "other") {
          const result = await fillResumeUpload(record, uploadType);
          if (result.ok) {
            state.filledCount++;
            continue;
          }
        }
        unresolved.push(record);
        continue;
      }

      const match = JAA.matchFieldToProfilePath(record.label, record.name, record.field_id);
      if (match && state.profile) {
        const value = JAA.getProfileValue(state.profile, match.path);
        if (value !== null && value !== undefined && value !== "") {
          const result = await JAA.fillField(record, value, { semanticPath: match.path });
          if (result.ok) {
            state.filledCount++;
            continue;
          }
        }
      }

      // Fall back to user-taught constant answers (profile.custom_answers)
      // before punting to the backend — a locally-matched saved answer fills
      // deterministically and for free, and takes precedence over the
      // qa/RAG path (which only runs on fields we send as unresolved).
      const customAnswers = state.profile && state.profile.custom_answers;
      const custom = JAA.matchCustomAnswer(record.label, record.name, record.field_id, customAnswers);
      if (custom) {
        const result = await JAA.fillField(record, custom.answer);
        if (result.ok) {
          state.filledCount++;
          continue;
        }
      }
      unresolved.push(record);
    }
    return unresolved;
  }

  async function sendUnresolvedToBackground(unresolved) {
    // Always messages background — even with zero unresolved fields — so
    // job-matching (which is triggered by this message) still runs on pages
    // where every field happened to resolve deterministically.
    const { companyGuess, titleGuess } = guessCompanyAndTitle();
    chrome.runtime.sendMessage({
      type: "CS_PAGE_SCANNED",
      payload: {
        url: root.location.href,
        ats: state.ats,
        companyGuess,
        titleGuess,
        fields: unresolved.map((r) => ({ id: r.__id, ...JAA.toExtensionField(r) })),
      },
    });
  }

  // Lightweight, side-effect-free page announcement sent on every page load
  // (job-board browsing included) so the background worker can run resume
  // matching and know this tab exists — WITHOUT touching the DOM. Real field
  // extraction/filling only happens once the user explicitly starts autofill
  // (see startAutofill()); `handlePageScanned` in the background worker
  // short-circuits to "no fields" the same way it always has when the fields
  // array is empty, so this never triggers a fill-plan classification or
  // instructions push.
  function sendPageDetected() {
    const { companyGuess, titleGuess } = guessCompanyAndTitle();
    chrome.runtime.sendMessage({
      type: "CS_PAGE_SCANNED",
      payload: { url: root.location.href, ats: state.ats, companyGuess, titleGuess, fields: [] },
    });
  }

  function applyInstructions(instructions) {
    for (const instr of instructions) {
      const record = state.records.find((r) => r.__id === instr.id);
      if (!record) continue;
      if (instr.action === "value" && instr.value !== undefined && instr.value !== null && instr.value !== "") {
        JAA.fillField(record, instr.value, { semanticPath: instr.path }).then((res) => {
          if (res.ok) {
            state.filledCount++;
            chrome.runtime.sendMessage({
              type: "CS_FILL_PROGRESS",
              payload: { filled: state.filledCount, total: state.records.length },
            });
          }
        });
      }
      // action === "ask_user" -> left untouched; side panel will resolve later
      // via BG_ANSWER_RESOLVED, action === "skip" -> intentionally untouched.
    }
  }

  async function scan(rootNode) {
    const newRecords = JAA.extractFields(rootNode || root.document);
    const fresh = newRecords.filter((r) => {
      const sig = fieldSignature(r);
      if (state.seenSignatures.has(sig)) return false;
      state.seenSignatures.add(sig);
      return true;
    });
    if (fresh.length === 0) return;

    state.records.push(...fresh);
    const unresolved = await resolveDeterministic(fresh);
    await sendUnresolvedToBackground(unresolved);

    chrome.runtime.sendMessage({
      type: "CS_FILL_PROGRESS",
      payload: { filled: state.filledCount, total: state.records.length },
    });
  }

  // First trigger (side panel "Start Autofill" button, or Rescan) scans and
  // fills once, then starts watching for dynamically-revealed fields so the
  // rest of a multi-step form keeps filling without a second click.
  // Idempotent — a second BG_START_AUTOFILL (e.g. Rescan after the first
  // fill) just re-scans; it does not start a second observer.
  async function startAutofill() {
    state.started = true;
    state.autofillActive = true;
    await scan(root.document);
    if (!state.mutationObserver) {
      state.mutationObserver = JAA.observeMutations(root.document.body, () => {
        if (state.autofillActive) scan(root.document);
      }, 500);
    }
  }

  // Halts further scanning/filling — the "Stop Autofill" button. Stops the
  // mutation observer outright (rather than just flipping the flag it
  // checks) so a page with a busy DOM doesn't keep the debounce timer
  // running for no reason. Deliberately does NOT block BG_ANSWER_RESOLVED —
  // manually approving a single pending question from the side panel should
  // still fill that one field even while autofill is stopped.
  function stopAutofill() {
    state.autofillActive = false;
    if (state.mutationObserver) {
      state.mutationObserver.disconnect();
      state.mutationObserver = null;
    }
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || !message.type) return;
    switch (message.type) {
      case "BG_FILL_INSTRUCTIONS":
        if (state.autofillActive) applyInstructions(message.payload.instructions || []);
        break;
      case "BG_ANSWER_RESOLVED":
        applyInstructions([{ id: message.payload.id, action: "value", value: message.payload.value }]);
        break;
      case "BG_START_AUTOFILL":
      case "BG_TRIGGER_RESCAN":
        startAutofill();
        break;
      case "BG_STOP_AUTOFILL":
        stopAutofill();
        break;
      case "BG_CLICK_NEXT": {
        const adapter = JAA.ats[state.ats];
        const clicked = adapter && adapter.clickNext ? adapter.clickNext(root.document) : false;
        sendResponse({ clicked: !!clicked });
        break;
      }
      default:
        break;
    }
    return true;
  });

  async function init() {
    state.ats = JAA.detectPortal(root.location.href, root.document);
    await JAA.loadFieldAliasesFromStorage();

    if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
      const { profile } = await chrome.storage.local.get("profile");
      state.profile = profile || null;
    }

    sendPageDetected();
  }

  init();
})(typeof window !== "undefined" ? window : globalThis);
