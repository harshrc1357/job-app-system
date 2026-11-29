// Workday adapter — the one ATS in scope that's genuinely multi-page (My
// Information -> My Experience -> Application Questions -> Voluntary
// Disclosures -> Review, each its own URL step with its own "Next" button).
//
// Design choice: the extension fills whatever fields are on the CURRENT page
// and stops — it does not auto-click "Next", matching the project's "user
// reviews before submit" principle extended to "user reviews before
// advancing." clickNext() is exposed so the side panel's "Fill & Advance"
// button can trigger it explicitly.
//
// Repeatable "Add Another Work Experience / Education" sections are filled
// for the FIRST (most recent) entry only — profile.work_history[0] /
// profile.education[0]. Filling every entry in an indefinitely-repeatable,
// per-tenant-customized section is out of scope; the user adds older entries
// manually, which is the common real-world flow anyway.
(function (root) {
  "use strict";

  const JAA = root.JAA || (root.JAA = {});
  JAA.ats = JAA.ats || {};

  const NEXT_BUTTON_SELECTORS = [
    'button[data-automation-id="bottom-navigation-next-button"]',
    'button[data-automation-id="next"]',
    'button[aria-label="Next"]',
  ];

  const ADD_SECTION_KEYWORDS = ["add work experience", "add education", "add another"];

  function findNextButton(doc) {
    const document_ = doc || root.document;
    for (const sel of NEXT_BUTTON_SELECTORS) {
      const el = document_.querySelector(sel);
      if (el && JAA.isVisible(el)) return el;
    }
    return null;
  }

  function clickNext(doc) {
    const btn = findNextButton(doc);
    if (!btn) return false;
    JAA.simulateClick(btn);
    return true;
  }

  function findAddSectionButtons(doc) {
    const document_ = doc || root.document;
    const buttons = Array.from(document_.querySelectorAll("button"));
    return buttons.filter((b) => {
      const text = (b.textContent || "").trim().toLowerCase();
      return ADD_SECTION_KEYWORDS.some((kw) => text.includes(kw));
    });
  }

  function isMultiPage() {
    return true;
  }

  JAA.ats.workday = { id: "workday", findNextButton, clickNext, findAddSectionButtons, isMultiPage };
})(typeof window !== "undefined" ? window : globalThis);
