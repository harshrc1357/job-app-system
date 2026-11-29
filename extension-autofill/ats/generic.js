// Fallback adapter for any ATS without a dedicated module above. Relies
// entirely on the generic field_extractor + backend fill-plan classification
// — no targeted selectors, no multi-page assumptions.
(function (root) {
  "use strict";

  const JAA = root.JAA || (root.JAA = {});
  JAA.ats = JAA.ats || {};

  function findFileInputs(doc) {
    const document_ = doc || root.document;
    const fileInputs = Array.from(document_.querySelectorAll('input[type="file"]')).filter(JAA.isVisible);
    const byKeyword = (keywords) =>
      fileInputs.find((el) => {
        const text = ((el.id || "") + " " + (el.name || "") + " " + JAA.findLabelText(el, document_)).toLowerCase();
        return keywords.some((k) => text.includes(k));
      });
    return {
      resume: byKeyword(["resume", "cv", "curriculum"]) || null,
      coverLetter: byKeyword(["cover letter", "cover_letter", "coverletter"]) || null,
    };
  }

  function isMultiPage() {
    return false;
  }

  JAA.ats.generic = { id: "generic", findFileInputs, isMultiPage };
})(typeof window !== "undefined" ? window : globalThis);
