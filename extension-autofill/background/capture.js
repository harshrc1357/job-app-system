// Job-capture logic, ported from the standalone "Job Capture" extension's
// popup.js into the background worker so it (a) survives the side panel
// closing mid-capture and (b) runs per-tab: each capture writes only to its
// own tab's session, so several tabs can capture simultaneously.
import * as api from "./api_client.js";

// Known job-board domains — identifies the "source" platform. Keep in sync
// with PLATFORM_MAP in backend/routes/capture.py.
export const JOB_BOARD_DOMAINS = [
  "linkedin.com", "indeed.com", "glassdoor.com", "ziprecruiter.com", "monster.com",
  "dice.com", "simplyhired.com", "careerbuilder.com", "wellfound.com", "angel.co",
  "workatastartup.com", "startups.gallery", "hiring.cafe", "miserablyunemployed.com",
  "jobright.ai", "portfoliojobs.a16z.com", "jobs.a16z.com", "ycombinator.com",
  "hacker.news", "news.ycombinator.com", "remoteok.com", "remoteok.io",
  "weworkremotely.com", "builtin.com", "levels.fyi", "getwork.com",
  "jora.com", "jobscan.co", "flexjobs.com", "talent.com",
];

export function isJobBoardUrl(url) {
  if (!url) return false;
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    return JOB_BOARD_DOMAINS.some((d) => host === d || host.endsWith("." + d));
  } catch {
    return false;
  }
}

/**
 * Four-layer strategy to find the job-board URL the user navigated FROM:
 *   0. tab.openerTabId  — "Apply" opened in a new tab (most common)
 *   1. document.referrer — same-tab navigation
 *   2. chrome.history    — redirect chains / opener unavailable
 *   3. current URL       — fallback
 */
export async function detectSourceUrl(tab, currentUrl, referrer) {
  if (tab.openerTabId != null) {
    try {
      const openerTab = await chrome.tabs.get(tab.openerTabId);
      if (openerTab?.url && isJobBoardUrl(openerTab.url)) return openerTab.url;
    } catch {
      /* opener tab closed */
    }
  }
  if (referrer && isJobBoardUrl(referrer)) return referrer;
  try {
    const items = await chrome.history.search({
      text: "", startTime: Date.now() - 3600000, maxResults: 30,
    });
    items.sort((a, b) => (b.lastVisitTime || 0) - (a.lastVisitTime || 0));
    for (const item of items) {
      if (!item.url || item.url === currentUrl) continue;
      if (isJobBoardUrl(item.url)) return item.url;
    }
  } catch {
    /* history permission denied or unavailable */
  }
  return currentUrl;
}

/** Read page text + apply links from a tab via on-demand script injection. */
export async function scrapePage(tabId) {
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => {
      const links = Array.from(document.querySelectorAll("a"))
        .filter((a) => {
          const t = a.innerText.toLowerCase();
          return a.href && (t.includes("apply") || t.includes("view") || t.includes("role") || t.includes("external"));
        })
        .map((a) => a.href);
      return {
        url: location.href,
        title: document.title,
        text: document.body.innerText,
        apply_links: [...new Set(links)],
        referrer: document.referrer,
      };
    },
  });
  return result;
}

/**
 * Poll /api/capture/recent until a job created after `captureTimeUtcMs`
 * appears. Backend stores created_at as UTC ISO without a trailing Z.
 */
export async function pollForNewJob(captureTimeUtcMs, timeoutMs = 120000, intervalMs = 2500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const jobs = await api.getRecentCaptures();
      const found = jobs.find((j) => {
        if (!j.created_at) return false;
        const iso = j.created_at.endsWith("Z") ? j.created_at : j.created_at + "Z";
        return new Date(iso).getTime() >= captureTimeUtcMs;
      });
      if (found) return found;
    } catch {
      /* transient fetch error — keep polling */
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error("Timed out waiting for extraction");
}

/**
 * Full capture flow for one tab. Returns the extracted job row.
 * `onProgress(stageText)` is called at each phase so the caller can mirror
 * progress into the tab's session.
 */
export async function captureJob(tab, onProgress = () => {}) {
  onProgress("Reading page…");
  const page = await scrapePage(tab.id);
  if (!page?.text) throw new Error("Could not read page content.");

  onProgress("Detecting source…");
  const sourceUrl = await detectSourceUrl(tab, page.url, page.referrer);

  const now = new Date();
  const localDate = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().split("T")[0];
  const captureTime = Date.now();

  onProgress("Sending to backend…");
  await api.postCapture({
    url: page.url,
    page_title: page.title,
    page_text: page.text,
    apply_links: page.apply_links,
    local_date: localDate,
    source_url: sourceUrl,
  });

  onProgress("Extracting job details…");
  return pollForNewJob(captureTime);
}
