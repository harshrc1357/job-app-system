// Portal/ATS detector — JS port of backend/services/portal_detector.py's
// signature table (URL patterns checked first, then DOM selectors as a
// fallback for white-labelled/custom domains).
(function (root) {
  "use strict";

  const JAA = root.JAA || (root.JAA = {});

  const PORTAL_SIGNATURES = {
    greenhouse: {
      urlPatterns: ["boards.greenhouse.io", "greenhouse.io/"],
      domSelectors: ["#application-form", "[data-greenhouse]", "form#application"],
    },
    lever: {
      urlPatterns: ["jobs.lever.co", "lever.co/"],
      domSelectors: [".posting-page", "[data-qa='posting-name']", ".lever-job-posting"],
    },
    workday: {
      urlPatterns: ["myworkdayjobs.com", ".wd5.myworkdayjobs.com", ".wd1.myworkdayjobs.com", ".wd3.myworkdayjobs.com"],
      domSelectors: [
        "[data-automation-id='jobPostingHeader']",
        "[data-automation-id='Application']",
        ".WDCM",
        "#mainContent [data-automation-id]",
      ],
    },
    ashby: {
      urlPatterns: ["jobs.ashbyhq.com"],
      domSelectors: ["[data-testid='application-form']", ".ashby-application-form", "[data-testid='job-posting']"],
    },
    icims: {
      urlPatterns: ["icims.com", ".iCIMS."],
      domSelectors: [".iCIMS_MainWrapper", "#iCIMS_Content", ".icims-NavBar"],
    },
    smartrecruiters: {
      urlPatterns: ["jobs.smartrecruiters.com", "smartrecruiters.com/"],
      domSelectors: [".js-application-form", ".smrt-apply", "[data-component='job-apply']"],
    },
    workable: {
      urlPatterns: ["apply.workable.com", ".workable.com/"],
      domSelectors: ["[data-ui='apply-form']", ".wui-application-form"],
    },
    bamboohr: {
      urlPatterns: [".bamboohr.com/careers", "bamboohr.com/jobs"],
      domSelectors: ["#BambooHR-ATS", ".BambooHR-ATS"],
    },
  };

  function detectPortal(url, doc) {
    const urlLower = (url || "").toLowerCase();
    for (const [portal, sig] of Object.entries(PORTAL_SIGNATURES)) {
      if (sig.urlPatterns.some((p) => urlLower.includes(p))) return portal;
    }
    const document_ = doc || root.document;
    for (const [portal, sig] of Object.entries(PORTAL_SIGNATURES)) {
      if (sig.domSelectors.some((sel) => {
        try { return !!document_.querySelector(sel); } catch (e) { return false; }
      })) return portal;
    }
    return "generic";
  }

  Object.assign(JAA, { PORTAL_SIGNATURES, detectPortal });
})(typeof window !== "undefined" ? window : globalThis);
