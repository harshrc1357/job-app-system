// Greenhouse adapter. Greenhouse's standard embedded application form is a
// single page (`#application_form` / `#application-form`), so no multi-page
// state machine is needed — this adapter's job is mostly targeted selectors
// for the file-upload inputs, which Greenhouse names predictably.
(function (root) {
  "use strict";

  const JAA = root.JAA || (root.JAA = {});
  JAA.ats = JAA.ats || {};

  const RESUME_SELECTORS = ['input#resume', 'input[name="resume"]', 'input[id*="resume" i][type="file"]'];
  const COVER_LETTER_SELECTORS = [
    'input#cover_letter', 'input[name="cover_letter"]', 'input[id*="cover" i][type="file"]',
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

  JAA.ats.greenhouse = { id: "greenhouse", findFileInputs, isMultiPage };
})(typeof window !== "undefined" ? window : globalThis);
