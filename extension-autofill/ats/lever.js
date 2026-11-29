// Lever adapter. Lever's posting form (`.application-form`) is single-page;
// resume/cover-letter inputs use predictable `name` attributes.
(function (root) {
  "use strict";

  const JAA = root.JAA || (root.JAA = {});
  JAA.ats = JAA.ats || {};

  const RESUME_SELECTORS = ['input[name="resume"]', 'input[name="resumeFile"]', 'input[id*="resume" i][type="file"]'];
  const COVER_LETTER_SELECTORS = ['input[name="coverLetter"]', 'input[id*="cover" i][type="file"]'];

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

  JAA.ats.lever = { id: "lever", findFileInputs, isMultiPage };
})(typeof window !== "undefined" ? window : globalThis);
