// ── CRM Chat Monitor – popup script ───────────────────────────────────────────

const CRM_URL = 'https://hpcdax.crm.dynamics.com/main.aspx?forceUCI=1&appid=02f7c914-5a2c-eb11-a813-000d3af68ad4';

const pulseDot       = document.getElementById('pulseDot');
const headerStatus   = document.getElementById('headerStatus');
const btnStart       = document.getElementById('btnStart');
const btnStop        = document.getElementById('btnStop');
const btnOpenCRM     = document.getElementById('btnOpenCRM');
const btnClear       = document.getElementById('btnClear');
const btnCopy        = document.getElementById('btnCopy');
const btnMute        = document.getElementById('btnMute');
const chatList       = document.getElementById('chatList');
const statTotal      = document.getElementById('statTotal');
const statToday      = document.getElementById('statToday');
const statSeen       = document.getElementById('statSeen');
const footerLastSeen = document.getElementById('footerLastSeen');

let soundEnabled = true;

// ── Play notification sound ───────────────────────────────────────────────────
function playNotificationSound() {
  try {
    const audioUrl = chrome.runtime.getURL('notification.wav');
    const audio = new Audio(audioUrl);
    audio.volume = 0.5;
    audio.play().catch(e => console.log('[CRM-Monitor] Sound play error:', e));
  } catch (err) {
    console.error('[CRM-Monitor] Failed to play sound:', err);
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function timeAgo(ts) {
  if (!ts) return '–';
  const diff = Date.now() - ts;
  const s = Math.floor(diff / 1000);
  if (s < 60)  return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60)  return `${m}m ago`;
  const h = Math.floor(m / 60);
  return `${h}h ago`;
}

function isToday(ts) {
  const d = new Date(ts), n = new Date();
  return d.getDate() === n.getDate() &&
         d.getMonth() === n.getMonth() &&
         d.getFullYear() === n.getFullYear();
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// ── Render chat list ──────────────────────────────────────────────────────────
function renderChats(history) {
  const today  = history.filter(c => isToday(c.notifiedAt));
  const active = history.filter(c => c.active);

  statTotal.textContent = history.length;
  statToday.textContent = today.length;

  if (!history.length) {
    chatList.innerHTML = '<div class="empty">No chats detected yet</div>';
    return;
  }

  chatList.innerHTML = history.slice(0, 30).map(c => {
    const isActive = c.active !== false; // default true for old entries
    const q = c.queue ? ` · ${c.queue}` : '';
    const t = timeAgo(c.notifiedAt);

    // Removed chats get a strikethrough / dimmed look
    if (!isActive) {
      return `
        <div class="chat-item removed">
          <span class="dot old"></span>
          <div class="chat-body">
            <div class="chat-subject removed-text">${escHtml(c.subject || 'Chat')}</div>
            <div class="chat-meta">Closed · ${t}${q}</div>
          </div>
          <span class="badge-closed">Closed</span>
        </div>`;
    }

    const fresh = (Date.now() - c.notifiedAt) < 5 * 60 * 1000;
    return `
      <div class="chat-item">
        <span class="dot ${fresh ? '' : 'fading'}"></span>
        <div class="chat-body">
          <div class="chat-subject">${escHtml(c.subject || 'New Chat')}</div>
          <div class="chat-meta">${t}${q}</div>
        </div>
        <span class="badge-open">Open</span>
      </div>`;
  }).join('');
}

function escHtml(str) {
  return String(str)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

// ── Status UI ─────────────────────────────────────────────────────────────────
function setStatus(active, label) {
  if (active) {
    pulseDot.classList.add('active');
    headerStatus.textContent = label;
    btnStart.disabled = true;
    btnStop.disabled  = false;
    btnStart.classList.remove('primary');
  } else {
    pulseDot.classList.remove('active');
    headerStatus.textContent = label || 'Idle';
    btnStart.disabled = false;
    btnStop.disabled  = true;
    btnStart.classList.add('primary');
  }
}

// ── Update mute button ────────────────────────────────────────────────────────
function updateMuteButton() {
  if (soundEnabled) {
    btnMute.textContent = '🔔';
    btnMute.classList.remove('muted');
    btnMute.title = 'Mute notifications';
  } else {
    btnMute.textContent = '🔕';
    btnMute.classList.add('muted');
    btnMute.title = 'Unmute notifications';
  }
}

// ── Send message with retries ─────────────────────────────────────────────────
function sendToTab(tabId, message, maxAttempts = 8, delayMs = 1500) {
  return new Promise((resolve) => {
    let attempts = 0;
    function attempt() {
      attempts++;
      chrome.tabs.sendMessage(tabId, message, (resp) => {
        if (chrome.runtime.lastError || !resp) {
          if (attempts < maxAttempts) setTimeout(attempt, delayMs);
          else resolve(null);
        } else {
          resolve(resp);
        }
      });
    }
    attempt();
  });
}

// ── Copy active chats to clipboard ────────────────────────────────────────────
async function copyActiveChats() {
  chrome.runtime.sendMessage({ type: 'GET_STATUS' }, async (result) => {
    const history = result?.chatHistory || [];
    const activeChats = history.filter(c => c.active);

    if (!activeChats.length) {
      alert('No active chats to copy');
      return;
    }

    // Copy each chat sequentially with 200ms delay
    for (let i = 0; i < activeChats.length; i++) {
      const chat = activeChats[i];
      const text = `${chat.subject}${chat.queue ? ' (' + chat.queue + ')' : ''}`;
      
      try {
        await navigator.clipboard.writeText(text);
        console.log(`[CRM-Monitor] Copied (${i + 1}/${activeChats.length}): ${text}`);
        
        // Delay between copies (except after last one)
        if (i < activeChats.length - 1) {
          await sleep(200);
        }
      } catch (err) {
        console.error('[CRM-Monitor] Copy failed:', err);
      }
    }

    // Show feedback
    const originalText = btnCopy.textContent;
    btnCopy.textContent = '✓ Copied!';
    btnCopy.style.color = 'var(--green)';
    setTimeout(() => {
      btnCopy.textContent = originalText;
      btnCopy.style.color = '';
    }, 2000);
  });
}

// ── Refresh popup ─────────────────────────────────────────────────────────────
function refresh() {
  chrome.runtime.sendMessage({ type: 'GET_STATUS' }, result => {
    if (chrome.runtime.lastError) return;
    const history  = result?.chatHistory || [];
    const lastSeen = result?.lastSeen;
    soundEnabled = result?.soundEnabled !== false;
    updateMuteButton();
    renderChats(history);
    footerLastSeen.textContent = lastSeen ? `Last update: ${timeAgo(lastSeen)}` : 'Last update: –';
  });

  // Check ALL open CRM tabs — show monitoring if any is active
  chrome.tabs.query({ url: 'https://hpcdax.crm.dynamics.com/*' }, tabs => {
    if (!tabs.length) {
      setStatus(false, 'CRM tab not open');
      statSeen.textContent = '–';
      return;
    }

    let checked = 0;
    let anyMonitoring = false;
    let totalSeen = 0;

    tabs.forEach(tab => {
      chrome.tabs.sendMessage(tab.id, { type: 'GET_CONTENT_STATUS' }, resp => {
        checked++;
        if (!chrome.runtime.lastError && resp) {
          if (resp.monitoring) anyMonitoring = true;
          totalSeen += resp.seenCount || 0;
        }
        if (checked === tabs.length) {
          setStatus(anyMonitoring, anyMonitoring ? `Monitoring (${tabs.length} tab${tabs.length > 1 ? 's' : ''})` : 'Idle');
          statSeen.textContent = totalSeen;
        }
      });
    });
  });
}

// ── Message handler from background ───────────────────────────────────────────
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'PLAY_SOUND') {
    playNotificationSound();
    sendResponse({ ok: true });
  }
});

// ── Start button ──────────────────────────────────────────────────────────────
btnStart.addEventListener('click', async () => {
  btnStart.disabled = true;
  btnStart.textContent = '…';
  setStatus(false, 'Starting…');

  const tabs = await new Promise(res =>
    chrome.tabs.query({ url: 'https://hpcdax.crm.dynamics.com/*' }, res)
  );

  if (!tabs.length) {
    // Open CRM tab and wait for load
    setStatus(false, 'Opening CRM…');
    const tab = await new Promise(res => chrome.tabs.create({ url: CRM_URL }, res));
    await new Promise(res => {
      function listener(id, info) {
        if (id === tab.id && info.status === 'complete') {
          chrome.tabs.onUpdated.removeListener(listener);
          res();
        }
      }
      chrome.tabs.onUpdated.addListener(listener);
      setTimeout(res, 20000);
    });
    await sleep(3000);

    const resp = await sendToTab(tab.id, { type: 'START_MONITORING' });
    if (resp?.ok) {
      setStatus(true, 'Monitoring (1 tab)');
    } else {
      // Fallback: inject manually
      try {
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
        await sleep(2000);
        await sendToTab(tab.id, { type: 'START_MONITORING' }, 4, 1000);
        setStatus(true, 'Monitoring (1 tab)');
      } catch(e) {
        setStatus(false, 'Failed — reload CRM tab');
      }
    }
  } else {
    // Start monitoring on ALL open CRM tabs
    let started = 0;
    for (const tab of tabs) {
      chrome.tabs.update(tab.id, { active: false }); // don't steal focus
      const resp = await sendToTab(tab.id, { type: 'START_MONITORING' }, 5, 1000);
      if (resp?.ok) {
        started++;
      } else {
        try {
          await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
          await sleep(1500);
          const r2 = await sendToTab(tab.id, { type: 'START_MONITORING' }, 3, 800);
          if (r2?.ok) started++;
        } catch(e) {}
      }
    }
    setStatus(started > 0, started > 0
      ? `Monitoring (${started} tab${started > 1 ? 's' : ''})`
      : 'Failed — reload CRM tabs');
  }

  btnStart.textContent = '▶ Start';
  setTimeout(refresh, 600);
});

// ── Stop button ───────────────────────────────────────────────────────────────
btnStop.addEventListener('click', () => {
  chrome.tabs.query({ url: 'https://hpcdax.crm.dynamics.com/*' }, tabs => {
    tabs.forEach(tab => {
      chrome.tabs.sendMessage(tab.id, { type: 'STOP_MONITORING' }, () => {});
    });
  });
  chrome.runtime.sendMessage({ type: 'CLEAR_BADGE' });
  setTimeout(refresh, 500);
});

// ── Open CRM ──────────────────────────────────────────────────────────────────
btnOpenCRM.addEventListener('click', () => {
  chrome.tabs.query({ url: 'https://hpcdax.crm.dynamics.com/*' }, tabs => {
    if (tabs.length) chrome.tabs.update(tabs[0].id, { active: true });
    else chrome.tabs.create({ url: CRM_URL });
  });
});

// ── Mute button ───────────────────────────────────────────────────────────────
btnMute.addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'TOGGLE_SOUND' }, result => {
    if (result?.ok) {
      soundEnabled = result.soundEnabled;
      updateMuteButton();
    }
  });
});

// ── Copy button ───────────────────────────────────────────────────────────────
btnCopy.addEventListener('click', copyActiveChats);

// ── Clear history ─────────────────────────────────────────────────────────────
btnClear.addEventListener('click', () => {
  chrome.storage.local.set({ chatHistory: [], lastSeen: null }, refresh);
  chrome.runtime.sendMessage({ type: 'CLEAR_BADGE' });
});

// ── Init ──────────────────────────────────────────────────────────────────────
refresh();
setInterval(refresh, 5000);
