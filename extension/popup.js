const API_BASE = 'http://localhost:8000';

// Known job-board domains — used to identify the "source" platform
// in both the extension and the backend. Keep in sync with PLATFORM_MAP in capture.py.
const JOB_BOARD_DOMAINS = [
  'linkedin.com',
  'indeed.com',
  'glassdoor.com',
  'ziprecruiter.com',
  'monster.com',
  'dice.com',
  'simplyhired.com',
  'careerbuilder.com',
  'wellfound.com',
  'angel.co',
  'workatastartup.com',
  'startups.gallery',
  'hiring.cafe',
  'miserablyunemployed.com',
  'jobright.ai',
  'portfoliojobs.a16z.com',
  'jobs.a16z.com',
  'ycombinator.com',
  'hacker.news',
  'news.ycombinator.com',
  'remoteok.com',
  'remoteok.io',
  'weworkremotely.com',
  'builtin.com',
  'levels.fyi',
  'getwork.com',
  'jora.com',
  'jobscan.co',
  'flexjobs.com',
  'talent.com',
];

/** Returns true if the given URL's hostname belongs to a known job board. */
function isJobBoardUrl(url) {
  if (!url) return false;
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
    return JOB_BOARD_DOMAINS.some(d => host === d || host.endsWith('.' + d));
  } catch {
    return false;
  }
}

/**
 * Four-layer strategy to find the job-board URL the user navigated FROM:
 *
 * Layer 0 — tab.openerTabId  ← handles new-tab clicks (the most common case)
 *   When the user clicks "Apply" and it opens in a new tab, Chrome stores the
 *   ID of the originating tab. We fetch that tab's URL — it's the job board.
 *
 * Layer 1 — document.referrer
 *   Works when navigating in the SAME tab. Empty for new-tab clicks.
 *
 * Layer 2 — chrome.history search
 *   Walk backwards through recent history to find the last job-board URL.
 *   Catches redirect chains and edge cases where openerTabId is unavailable.
 *
 * Layer 3 — Fallback to current tab URL
 */
async function detectSourceUrl(tab, currentUrl, referrer) {
  // ── Layer 0: opener tab (new-tab clicks) ─────────────────────────────────
  if (tab.openerTabId != null) {
    try {
      const openerTab = await chrome.tabs.get(tab.openerTabId);
      if (openerTab?.url && isJobBoardUrl(openerTab.url)) {
        return openerTab.url;
      }
    } catch (e) {
      console.warn('openerTabId lookup failed:', e);
    }
  }

  // ── Layer 1: referrer from inside the page ────────────────────────────────
  if (referrer && isJobBoardUrl(referrer)) {
    return referrer;
  }

  // ── Layer 2: chrome.history ───────────────────────────────────────────────
  try {
    const oneHourAgo = Date.now() - 60 * 60 * 1000;
    const items = await chrome.history.search({
      text: '',
      startTime: oneHourAgo,
      maxResults: 30,
    });
    items.sort((a, b) => (b.lastVisitTime || 0) - (a.lastVisitTime || 0));
    for (const item of items) {
      if (!item.url) continue;
      if (item.url === currentUrl) continue;
      if (isJobBoardUrl(item.url)) {
        return item.url;
      }
    }
  } catch (e) {
    console.warn('History lookup failed:', e);
  }

  // ── Layer 3: fallback — current page URL ─────────────────────────────────
  return currentUrl;
}

/**
 * Poll /api/capture/recent until a job newer than `captureTimeUtcMs` appears.
 * `captureTimeUtcMs` must be a UTC millisecond timestamp (Date.now() is fine
 * since JS Date.now() is always UTC epoch ms).
 *
 * The backend stores created_at as UTC ISO strings WITHOUT a trailing Z
 * (e.g. "2026-06-09T09:15:30.123456"), so we append 'Z' before parsing.
 */
async function pollForNewJob(captureTimeUtcMs, timeoutMs = 45000, intervalMs = 2500) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    async function attempt() {
      if (Date.now() > deadline) {
        reject(new Error('Timed out waiting for extraction'));
        return;
      }
      try {
        const res = await fetch(`${API_BASE}/api/capture/recent`, {
          signal: AbortSignal.timeout(4000),
        });
        if (res.ok) {
          const jobs = await res.json();
          const newJob = jobs.find(j => {
            if (!j.created_at) return false;
            // Append 'Z' so JS treats the string as UTC (SQLite omits timezone)
            const isoStr = j.created_at.endsWith('Z') ? j.created_at : j.created_at + 'Z';
            return new Date(isoStr).getTime() >= captureTimeUtcMs;
          });
          if (newJob) {
            resolve(newJob);
            return;
          }
        }
      } catch (e) {
        // transient fetch error — keep polling
      }
      setTimeout(attempt, intervalMs);
    }
    attempt();
  });
}

// ── Main ──────────────────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', async () => {
  const captureBtn   = document.getElementById('capture-btn');
  const btnText      = captureBtn.querySelector('.btn-text');
  const btnIcon      = captureBtn.querySelector('.btn-icon');
  const statusDot    = document.getElementById('status-dot');
  const urlDisplay   = document.getElementById('url-display');
  const loadingArea  = document.getElementById('loading-area');
  const successArea  = document.getElementById('success-area');
  const errorArea    = document.getElementById('error-area');
  const loadingTitle = document.getElementById('loading-title');
  const loadingSub   = document.getElementById('loading-sub');
  const progressBar  = document.getElementById('progress-bar');

  // ── Get current tab ──────────────────────────────
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.url) {
    urlDisplay.textContent = tab.url.length > 50
      ? tab.url.substring(0, 50) + '…'
      : tab.url;
    urlDisplay.title = tab.url;
  } else {
    urlDisplay.textContent = 'No active tab';
  }

  // ── Check backend health ─────────────────────────
  try {
    const res = await fetch(`${API_BASE}/api/debug`, {
      signal: AbortSignal.timeout(3000),
    });
    if (res.ok) {
      statusDot.classList.add('online');
      statusDot.title = 'Backend connected';
    } else {
      statusDot.classList.add('offline');
      statusDot.title = 'Backend not responding';
    }
  } catch {
    statusDot.classList.add('offline');
    statusDot.title = 'Backend offline';
  }

  // ── Capture handler ──────────────────────────────
  captureBtn.addEventListener('click', async () => {
    if (!tab?.id) return;

    if (tab.url?.startsWith('chrome://') || tab.url?.startsWith('edge://') || tab.url?.startsWith('about:')) {
      showError('Cannot capture browser internal pages.');
      return;
    }

    // ── Phase 1: Sending ─────────────────────────────
    enterLoadingState('Sending page…', 'Reading page content');
    setProgress(10);

    try {
      // Inject content script
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => {
          const links = Array.from(document.querySelectorAll('a'))
            .filter(a => {
              const text = a.innerText.toLowerCase();
              return a.href && (
                text.includes('apply') || text.includes('view') ||
                text.includes('role') || text.includes('external')
              );
            })
            .map(a => a.href);
          return {
            url: location.href,
            title: document.title,
            text: document.body.innerText,
            apply_links: [...new Set(links)],
            referrer: document.referrer,
          };
        },
      });

      if (!result?.text) throw new Error('Could not read page content.');

      setProgress(25);
      updateLoadingText('Detecting source…', 'Tracing originating job board');

      const sourceUrl = await detectSourceUrl(tab, result.url, result.referrer);

      const now = new Date();
      const localDate = new Date(now.getTime() - (now.getTimezoneOffset() * 60000))
        .toISOString()
        .split('T')[0];

      // ── Phase 2: Sending to backend ──────────────────
      updateLoadingText('Sending to backend…', 'Queuing for LLM extraction');
      setProgress(40);

      const captureTime = Date.now();

      const res = await fetch(`${API_BASE}/api/capture`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: result.url,
          page_title: result.title,
          page_text: result.text,
          apply_links: result.apply_links,
          local_date: localDate,
          source_url: sourceUrl,
        }),
      });

      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`Server error ${res.status}${body ? ': ' + body.substring(0, 120) : ''}`);
      }

      // ── Phase 3: Waiting for LLM extraction ─────────
      // Backend processes async — we poll until the job appears in /recent
      updateLoadingText('Extracting job details…', 'LLM is parsing the page');
      animateProgressTo(90, 30000); // slowly fill to 90% over ~30s while we wait

      const job = await pollForNewJob(captureTime, 45000, 2500);

      // ── Phase 4: Done ────────────────────────────────
      setProgress(100);
      await new Promise(r => setTimeout(r, 300)); // let bar reach 100% visually

      showSuccess(job);

      try {
        new BroadcastChannel('job-tracker').postMessage({ type: 'job_added' });
      } catch (e) {
        console.error('BroadcastChannel failed', e);
      }

    } catch (err) {
      showError(err.message);
    }
  });

  // ── Helpers ───────────────────────────────────────

  let progressAnimFrame = null;
  let currentProgress = 0;

  function setProgress(pct) {
    if (progressAnimFrame) {
      cancelAnimationFrame(progressAnimFrame);
      progressAnimFrame = null;
    }
    currentProgress = pct;
    progressBar.style.width = pct + '%';
  }

  /** Gradually animate the bar toward `targetPct` over `durationMs`. */
  function animateProgressTo(targetPct, durationMs) {
    if (progressAnimFrame) cancelAnimationFrame(progressAnimFrame);
    const startPct  = currentProgress;
    const startTime = performance.now();

    function tick(now) {
      const elapsed  = now - startTime;
      const fraction = Math.min(elapsed / durationMs, 1);
      // ease-out: moves fast at start, slows down (won't actually reach target)
      const eased = 1 - Math.pow(1 - fraction, 2);
      currentProgress = startPct + (targetPct - startPct) * eased;
      progressBar.style.width = currentProgress + '%';
      if (fraction < 1) {
        progressAnimFrame = requestAnimationFrame(tick);
      }
    }
    progressAnimFrame = requestAnimationFrame(tick);
  }

  function enterLoadingState(title, sub) {
    captureBtn.disabled = true;
    captureBtn.classList.remove('success', 'error');
    captureBtn.classList.add('loading');
    btnIcon.textContent = '⏳';
    btnText.textContent = 'Capturing…';

    loadingArea.style.display = 'flex';
    successArea.style.display = 'none';
    errorArea.style.display   = 'none';

    updateLoadingText(title, sub);
    setProgress(0);
  }

  function updateLoadingText(title, sub) {
    loadingTitle.textContent = title;
    loadingSub.textContent   = sub;
  }

  function showSuccess(job) {
    loadingArea.style.display = 'none';
    successArea.style.display = 'flex';

    document.getElementById('result-company').textContent  = job.company  || '—';
    document.getElementById('result-role').textContent     = job.role     || '—';
    document.getElementById('result-location').textContent = job.location || '—';
    document.getElementById('result-platform').textContent = job.platform || '—';

    captureBtn.classList.remove('loading');
    captureBtn.classList.add('success');
    btnIcon.textContent = '✅';
    btnText.textContent = 'Captured!';
  }

  function showError(message) {
    setProgress(0);
    loadingArea.style.display = 'none';
    errorArea.style.display   = 'flex';
    document.getElementById('error-message').textContent = message;

    captureBtn.disabled = false;
    captureBtn.classList.remove('loading', 'success');
    btnIcon.textContent = '🔄';
    btnText.textContent = 'Retry Capture';
  }
});
