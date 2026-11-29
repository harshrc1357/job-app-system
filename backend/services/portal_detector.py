"""
Portal Detector — identifies which ATS/portal the agent is on.

Two-phase detection:
  Phase 1: URL pattern matching (fast, covers 90% of cases)
  Phase 2: DOM signature inspection (for white-label/custom domains)
"""
from __future__ import annotations

import logging
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from playwright.async_api import Page

logger = logging.getLogger(__name__)

# ─── Portal Signatures ────────────────────────────────────────────────────────

_PORTAL_SIGNATURES: dict[str, dict] = {
    "greenhouse": {
        "url_patterns": [
            "boards.greenhouse.io",
            "greenhouse.io/",
        ],
        "dom_selectors": [
            "#application-form",
            "[data-greenhouse]",
            "form#application",
        ],
    },
    "lever": {
        "url_patterns": [
            "jobs.lever.co",
            "lever.co/",
        ],
        "dom_selectors": [
            ".posting-page",
            "[data-qa='posting-name']",
            ".lever-job-posting",
        ],
    },
    "workday": {
        "url_patterns": [
            "myworkdayjobs.com",
            ".wd5.myworkdayjobs.com",
            ".wd1.myworkdayjobs.com",
            ".wd3.myworkdayjobs.com",
        ],
        "dom_selectors": [
            "[data-automation-id='jobPostingHeader']",
            "[data-automation-id='Application']",
            ".WDCM",
            "#mainContent [data-automation-id]",
        ],
    },
    "icims": {
        "url_patterns": [
            "icims.com",
            ".iCIMS.",
        ],
        "dom_selectors": [
            ".iCIMS_MainWrapper",
            "#iCIMS_Content",
            ".icims-NavBar",
        ],
    },
    "linkedin": {
        "url_patterns": [
            "linkedin.com/jobs",
        ],
        "dom_selectors": [
            ".jobs-easy-apply-content",
            "button.jobs-apply-button",
            ".job-apply-button",
        ],
    },
    "indeed": {
        "url_patterns": [
            "indeed.com/viewjob",
            "indeed.com/applystart",
            "indeed.com/apply",
            "smartapply.indeed.com",
        ],
        "dom_selectors": [
            ".ia-BasePage",
            "#jobsearch-ViewjobPaneWrapper",
            "[data-tn-component='jobsearch-JobInfoHeader']",
        ],
    },
    "ashby": {
        "url_patterns": [
            "jobs.ashbyhq.com",
        ],
        "dom_selectors": [
            "[data-testid='application-form']",
            ".ashby-application-form",
            "[data-testid='job-posting']",
        ],
    },
    "smartrecruiters": {
        "url_patterns": [
            "jobs.smartrecruiters.com",
            "smartrecruiters.com/",
        ],
        "dom_selectors": [
            ".js-application-form",
            ".smrt-apply",
            "[data-component='job-apply']",
        ],
    },
    "wellfound": {
        "url_patterns": [
            "wellfound.com/jobs",
            "angel.co/jobs",
        ],
        "dom_selectors": [
            "[data-test='JobApplicationForm']",
            ".job-application-form",
        ],
    },
    "dice": {
        "url_patterns": [
            "dice.com/apply",
            "dice.com/job-detail",
        ],
        "dom_selectors": [
            "[data-cy='apply-button']",
            ".application-container",
        ],
    },
    "workable": {
        "url_patterns": [
            "apply.workable.com",
            ".workable.com/",
        ],
        "dom_selectors": [
            "[data-ui='apply-form']",
            ".wui-application-form",
        ],
    },
    "bamboohr": {
        "url_patterns": [
            ".bamboohr.com/careers",
            "bamboohr.com/jobs",
        ],
        "dom_selectors": [
            "#BambooHR-ATS",
            ".BambooHR-ATS",
        ],
    },
}


async def detect_portal(page: "Page", url: str) -> str:
    """
    Detect which ATS/portal the page belongs to.
    Returns portal name string or "generic" if unknown.
    """
    url_lower = url.lower()

    # Phase 1: URL pattern matching
    for portal, sigs in _PORTAL_SIGNATURES.items():
        for pattern in sigs["url_patterns"]:
            if pattern in url_lower:
                logger.info("Portal detected via URL: %s (pattern: %s)", portal, pattern)
                return portal

    # Phase 2: DOM inspection
    for portal, sigs in _PORTAL_SIGNATURES.items():
        for selector in sigs["dom_selectors"]:
            try:
                el = await page.query_selector(selector)
                if el:
                    logger.info("Portal detected via DOM: %s (selector: %s)", portal, selector)
                    return portal
            except Exception:
                continue

    logger.info("Portal not identified — using generic handler (URL: %s)", url[:80])
    return "generic"
