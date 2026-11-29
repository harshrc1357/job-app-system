// Ashby adapter. Ashby's application form is single-page and heavily uses
// `data-testid` attributes plus React comboboxes for location/school fields
// (handled generically by fill_engine's combobox path).
(function (root) {
  "use strict";

  const JAA = root.JAA || (root.JAA = {});
  JAA.ats = JAA.ats || {};

  const RESUME_SELECTORS = [
    '[data-testid="resume-upload"] input[type="file"]',
    'input[name="resume"]',
    'input[id*="resume" i][type="file"]',
  ];
  const COVER_LETTER_SELECTORS = [
    '[data-testid="cover-letter-upload"] input[type="file"]',
    'input[id*="cover" i][type="file"]',
  ];

  function findFileInputs(doc) {
    const document_ = doc || root.document;
    const query = (selectors) => {
      for (const sel of selectors) {
        const el = document_.querySelector(sel);
        if (el) return el;
      }
      return null;
    };
    return { resume: query(RESUME_SELECTORS), coverLetter: query(COVER_LETTER_SELECTORS) };
  }

  function isMultiPage() {
    return false;
  }

  JAA.ats.ashby = { id: "ashby", findFileInputs, isMultiPage };
})(typeof window !== "undefined" ? window : globalThis);
