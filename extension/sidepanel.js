const API_BASE = 'http://localhost:8000';

const JOB_BOARD_DOMAINS = [
  'linkedin.com','indeed.com','glassdoor.com','ziprecruiter.com','monster.com',
  'dice.com','simplyhired.com','careerbuilder.com','wellfound.com','angel.co',
  'workatastartup.com','startups.gallery','hiring.cafe','miserablyunemployed.com',
  'jobright.ai','portfoliojobs.a16z.com','jobs.a16z.com','ycombinator.com',
  'hacker.news','news.ycombinator.com','remoteok.com','remoteok.io',
  'weworkremotely.com','builtin.com','levels.fyi','getwork.com',
  'jora.com','jobscan.co','flexjobs.com','talent.com',
];

function isJobBoardUrl(url) {
  if (!url) return false;
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
    return JOB_BOARD_DOMAINS.some(d => host === d || host.endsWith('.' + d));
  } catch { return false; }
}

async function detectSourceUrl(tab, currentUrl, referrer) {
  if (tab.openerTabId != null) {
    try {
      const openerTab = await chrome.tabs.get(tab.openerTabId);
      if (openerTab?.url && isJobBoardUrl(openerTab.url)) return openerTab.url;
    } catch {}
  }
  if (referrer && isJobBoardUrl(referrer)) return referrer;
  try {
    const items = await chrome.history.search({ text: '', startTime: Date.now() - 3600000, maxResults: 30 });
    items.sort((a, b) => (b.lastVisitTime || 0) - (a.lastVisitTime || 0));
    for (const item of items) {
      if (!item.url || item.url === currentUrl) continue;
      if (isJobBoardUrl(item.url)) return item.url;
    }
  } catch {}
  return currentUrl;
}

async function pollForNewJob(captureTimeUtcMs, timeoutMs = 120000, intervalMs = 2500) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    async function attempt() {
      if (Date.now() > deadline) { reject(new Error('timeout')); return; }
      try {
        const res = await fetch(`${API_BASE}/api/capture/recent`, { signal: AbortSignal.timeout(4000) });
        if (res.ok) {
          const jobs = await res.json();
          const found = jobs.find(j => {
            if (!j.created_at) return false;
            const iso = j.created_at.endsWith('Z') ? j.created_at : j.created_at + 'Z';
            return new Date(iso).getTime() >= captureTimeUtcMs;
          });
          if (found) { resolve(found); return; }
        }
      } catch {}
      setTimeout(attempt, intervalMs);
    }
    attempt();
  });
}

// ── Per-card animation engine ──────────────────────────────────────────────

function makeCardAnimator(fillEl) {
  let pct = 0;
  let animId = null;

  function animateTo(target, duration, onDone) {
    if (animId) { cancelAnimationFrame(animId); animId = null; }
    const start = pct;
    const t0 = performance.now();
    function tick(now) {
      const t = Math.min((now - t0) / duration, 1);
      const eased = 1 - Math.pow(1 - t, 3);
      pct = start + (target - start) * eased;
      fillEl.style.width = pct + '%';
      if (t < 1) animId = requestAnimationFrame(tick);
      else { animId = null; if (onDone) onDone(); }
    }
    animId = requestAnimationFrame(tick);
  }

  function snap(value) {
    if (animId) { cancelAnimationFrame(animId); animId = null; }
    pct = value;
    fillEl.style.width = value + '%';
  }

  return { animateTo, snap };
}

// ── Button fill engine ─────────────────────────────────────────────────────

function makeBtnAnimator(fillEl) {
  let pct = 0;
  let animId = null;

  function animateTo(target, duration, onDone) {
    if (animId) { cancelAnimationFrame(animId); animId = null; }
    const start = pct;
    const t0 = performance.now();
    function tick(now) {
      const t = Math.min((now - t0) / duration, 1);
      pct = start + (target - start) * (1 - Math.pow(1 - t, 3));
      fillEl.style.width = pct + '%';
      if (t < 1) animId = requestAnimationFrame(tick);
      else { animId = null; if (onDone) onDone(); }
    }
    animId = requestAnimationFrame(tick);
  }

  function snap(value) {
    if (animId) { cancelAnimationFrame(animId); animId = null; }
    pct = value;
    fillEl.style.width = value + '%';
  }

  return { animateTo, snap };
}

// ── Main ──────────────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', async () => {
  const captureBtn  = document.getElementById('capture-btn');
  const btnIcon     = captureBtn.querySelector('.btn-icon');
  const btnText     = captureBtn.querySelector('.btn-text');
  const btnFillEl   = document.getElementById('btn-fill');
  const statusDot   = document.getElementById('status-dot');
  const urlDisplay  = document.getElementById('url-display');
  const capturesList = document.getElementById('captures-list');
  const errorArea   = document.getElementById('error-area');

  const btn = makeBtnAnimator(btnFillEl);
  let activeTab = null;

  // ── Tab tracking ──────────────────────────────────────────────────────────

  async function refreshTab() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    activeTab = tab || null;
    urlDisplay.textContent = tab?.url
      ? (tab.url.length > 50 ? tab.url.substring(0, 50) + '…' : tab.url)
      : 'No active tab';
    if (tab?.url) urlDisplay.title = tab.url;
    return tab;
  }

  await refreshTab();
  chrome.tabs.onActivated.addListener(() => refreshTab());
  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.url && activeTab?.id === tabId) refreshTab();
  });

  // ── Backend health ────────────────────────────────────────────────────────

  try {
    const res = await fetch(`${API_BASE}/api/debug`, { signal: AbortSignal.timeout(3000) });
    statusDot.classList.add(res.ok ? 'online' : 'offline');
    statusDot.title = res.ok ? 'Backend connected' : 'Backend not responding';
  } catch {
    statusDot.classList.add('offline');
    statusDot.title = 'Backend offline';
  }

  // ── Button state helpers ──────────────────────────────────────────────────

  function setBtnProcessing() {
    captureBtn.disabled = true;
    captureBtn.classList.add('processing');
    btnIcon.textContent = '⏳';
    btnText.textContent = 'Capturing…';
    errorArea.style.display = 'none';
    btn.snap(0);
  }

  function resetBtn() {
    btn.snap(0);
    captureBtn.disabled = false;
    captureBtn.classList.remove('processing');
    btnIcon.textContent = '✨';
    btnText.textContent = 'Capture This Job';
  }

  function showError(message) {
    btn.snap(0);
    captureBtn.disabled = false;
    captureBtn.classList.remove('processing');
    btnIcon.textContent = '🔄';
    btnText.textContent = 'Retry Capture';
    errorArea.style.display = 'flex';
    document.getElementById('error-message').textContent = message;
  }

  // ── Per-capture card ──────────────────────────────────────────────────────

  function spawnCaptureCard(pageUrl, captureTime) {
    const shortUrl = pageUrl.length > 48 ? pageUrl.substring(0, 48) + '…' : pageUrl;

    const card = document.createElement('div');
    card.className = 'capture-card';
    card.innerHTML = `
      <div class="card-fill"></div>
      <div class="card-body">
        <span class="card-icon">⏳</span>
        <div class="card-text">
          <span class="card-label">Extracting…</span>
          <span class="card-sub">${shortUrl}</span>
        </div>
      </div>
    `;
    capturesList.prepend(card);

    const fillEl    = card.querySelector('.card-fill');
    const iconEl    = card.querySelector('.card-icon');
    const labelEl   = card.querySelector('.card-label');
    const subEl     = card.querySelector('.card-sub');
    const anim      = makeCardAnimator(fillEl);

    // Start card fill at 75% (POST already queued) and crawl toward 95%
    // over the full 120s polling window — real time reflecting real LLM work
    anim.snap(75);
    anim.animateTo(95, 120000);

    pollForNewJob(captureTime, 120000, 2500)
      .then(job => {
        // LLM finished — snap to 100%, go green, pop
        anim.animateTo(100, 300, () => {
          card.classList.add('done');
          card.classList.add('pop');
          iconEl.textContent  = '✅';
          labelEl.textContent = job.company && job.role
            ? `${job.company} — ${job.role}`
            : 'Captured';
          subEl.textContent   = job.location || '';
          setTimeout(() => card.classList.remove('pop'), 600);
          try { new BroadcastChannel('job-tracker').postMessage({ type: 'job_added' }); } catch {}
        });
      })
      .catch(() => {
        // 120s timeout — job queued but extraction still running
        anim.animateTo(100, 300, () => {
          card.classList.add('done');
          card.classList.add('pop');
          iconEl.textContent  = '✅';
          labelEl.textContent = 'Captured — check dashboard';
          subEl.textContent   = '';
          setTimeout(() => card.classList.remove('pop'), 600);
        });
      });
  }

  // ── Capture handler ───────────────────────────────────────────────────────

  captureBtn.addEventListener('click', async () => {
    const tab = await refreshTab();
    if (!tab?.id) return;

    if (tab.url?.startsWith('chrome://') || tab.url?.startsWith('edge://') || tab.url?.startsWith('about:')) {
      showError('Cannot capture browser internal pages.');
      return;
    }

    setBtnProcessing();

    try {
      // Phase 1: read page
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => {
          const links = Array.from(document.querySelectorAll('a'))
            .filter(a => {
              const t = a.innerText.toLowerCase();
              return a.href && (t.includes('apply') || t.includes('view') || t.includes('role') || t.includes('external'));
            })
            .map(a => a.href);
          return { url: location.href, title: document.title, text: document.body.innerText, apply_links: [...new Set(links)], referrer: document.referrer };
        },
      });

      if (!result?.text) throw new Error('Could not read page content.');
      btn.animateTo(33, 200); // page read done

      // Phase 2: detect source
      const sourceUrl = await detectSourceUrl(tab, result.url, result.referrer);
      btn.animateTo(66, 200); // source detected

      const now = new Date();
      const localDate = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().split('T')[0];
      const captureTime = Date.now();

      // Phase 3: POST
      btn.animateTo(90, 300);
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

      // POST 200 — button is done, reset immediately so next capture is available
      btn.animateTo(100, 150, () => resetBtn());

      // Hand off to a per-capture card that tracks the actual LLM extraction
      spawnCaptureCard(result.url, captureTime);

    } catch (err) {
      showError(err.message);
    }
  });
});
