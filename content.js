// ── CRM Chat Monitor V4 – content script ──────────────────────────────────────
// - Monitors Open work items panel ONLY
// - Refreshes ONLY when Open work items panel is visible on screen
// - No duplicate alerts for the same chat
// - Auto-removes chats from history when they disappear from Open work items
// - Safe to run across multiple CRM tabs simultaneously
(function () {
  'use strict';

  if (window.__crmMonitorV4) return; // prevent double-injection
  window.__crmMonitorV4 = true;

  const NEW_CHAT_MINS = 30;   // treat as "new" if createdOn within X mins of now
  const POLL_MS       = 8000; // how often to refresh + scan

  let monitoring  = false;
  let loopTimer   = null;
  let seenGuids   = new Set(); // GUIDs we have already alerted on
  let activeGuids = new Set(); // GUIDs currently visible in Open Items panel

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const log   = (...a) => console.log('[CRM-Monitor-V4]', ...a);

  // ── 1. Find the Open Items panel <ul> ─────────────────────────────────────
  function getOpenPanel() {
    // Most reliable: aria-label on the <ul>
    const byAria = document.querySelector('ul[aria-label="Open work items"]');
    if (byAria) return byAria;
    // Fallback: data-id containing OpenItems + GridList
    return document.querySelector(
      '[data-id*="OpenItems_OCStreamControl"][data-id*="GridList"]'
    );
  }

  // ── 2. Is the Open Items panel visible on screen? ─────────────────────────
  function isOpenPanelVisible() {
    const panel = getOpenPanel();
    if (!panel) return false;
    const rect = panel.getBoundingClientRect();
    // Panel has non-zero size and is within the viewport
    return rect.width > 0 && rect.height > 0 &&
           rect.top < window.innerHeight && rect.bottom > 0;
  }

  // ── 3. Parse Dynamics date "6/1/2026 1:03 PM" ────────────────────────────
  function parseDate(str) {
    if (!str) return null;
    const d = new Date(str.trim());
    return isNaN(d.getTime()) ? null : d;
  }

  // ── 4. Click Refresh — multiple strategies ────────────────────────────────
  function clickRefresh() {
    // By visible text
    for (const el of document.querySelectorAll('button, [role="button"], span, a')) {
      const txt = el.textContent.trim();
      if ((txt === 'Refresh All' || txt === 'Refresh') && el.offsetParent !== null) {
        const btn = el.closest('button, [role="button"]') || el;
        btn.click();
        log('Refresh clicked:', txt);
        return true;
      }
    }
    // By title attr
    const byTitle = document.querySelector(
      'button[title*="Refresh"]:not([disabled]), [role="button"][title*="Refresh"]'
    );
    if (byTitle && byTitle.offsetParent !== null) {
      byTitle.click();
      log('Refresh clicked via title');
      return true;
    }
    // By aria-label
    const byAria = document.querySelector('[aria-label*="Refresh"]:not([disabled])');
    if (byAria && byAria.offsetParent !== null) {
      byAria.click();
      log('Refresh clicked via aria-label');
      return true;
    }
    log('No refresh button found');
    return false;
  }

  // ── 5. Scan Open Items — returns {newChats, currentGuids} ─────────────────
  function scanOpenItems() {
    const panel = getOpenPanel();
    if (!panel) return { newChats: [], currentGuids: new Set() };

    const items = panel.querySelectorAll('[data-id*="OCStreamControl-ListItem_"]');
    log(`Scanning ${items.length} open item(s)`);

    const now          = Date.now();
    const currentGuids = new Set();
    const newChats     = [];

    items.forEach(li => {
      const m = li.getAttribute('data-id')?.match(/ListItem_([a-f0-9\-]+)$/i);
      if (!m) return;
      const guid = m[1];
      currentGuids.add(guid);

      if (seenGuids.has(guid)) return; // already alerted — skip

      const subjectEl  = li.querySelector(`[data-id*="FieldValue_subject${guid}"] a`);
      const queueEl    = li.querySelector(`[data-id*="FieldValue_msdyn_cdsqueueid${guid}"] a`);
      const modifiedEl = li.querySelector(`[data-id*="FieldValue_msdyn_modifiedon${guid}"] span`);
      const createdEl  = li.querySelector(`[data-id*="FieldValue_msdyn_createdon${guid}"] span`);

      const createdOn  = parseDate(createdEl?.textContent);
      const modifiedOn = parseDate(modifiedEl?.textContent);
      const refDate    = createdOn || modifiedOn;

      if (!refDate) {
        seenGuids.add(guid); // no date — mark seen, skip
        return;
      }

      const ageMinutes = (now - refDate.getTime()) / 60000;
      const subject    = subjectEl?.textContent?.trim() || 'New Chat';
      const queue      = queueEl?.textContent?.trim()   || '';

      // Always mark seen so we never double-alert
      seenGuids.add(guid);

      if (ageMinutes <= NEW_CHAT_MINS) {
        newChats.push({
          guid,
          subject,
          queue,
          createdOn:  createdEl?.textContent?.trim()  || '',
          modifiedOn: modifiedEl?.textContent?.trim() || '',
          ageMinutes: ageMinutes.toFixed(1)
        });
        log(`✅ NEW: "${subject}" (${ageMinutes.toFixed(1)}m old)`);
      } else {
        log(`Skip old: "${subject}" (${ageMinutes.toFixed(1)}m)`);
      }
    });

    return { newChats, currentGuids };
  }

  // ── 6. Detect removals — chats gone from Open Items ───────────────────────
  function detectRemovals(currentGuids) {
    const removed = [];
    for (const guid of activeGuids) {
      if (!currentGuids.has(guid)) {
        removed.push(guid);
        log(`Removed from Open Items: ${guid}`);
      }
    }
    return removed;
  }

  // ── 7. One poll cycle ─────────────────────────────────────────────────────
  async function pollOnce() {
    if (!monitoring) return;

    // Only refresh + scan if the Open Items panel is actually visible
    if (!isOpenPanelVisible()) {
      log('Open Items panel not visible — skipping refresh');
      return;
    }

    clickRefresh();
    await sleep(3000); // wait for DOM to update after refresh

    if (!monitoring) return;

    const { newChats, currentGuids } = scanOpenItems();
    const removed = detectRemovals(currentGuids);

    // Update our record of what's currently active
    activeGuids = currentGuids;

    // Notify background of new chats
    if (newChats.length > 0) {
      chrome.runtime.sendMessage({ type: 'NEW_CHATS', chats: newChats }, () => {
        if (chrome.runtime.lastError) log('Send error:', chrome.runtime.lastError.message);
      });
    }

    // Notify background of removed chats
    if (removed.length > 0) {
      chrome.runtime.sendMessage({ type: 'CHATS_REMOVED', guids: removed }, () => {
        if (chrome.runtime.lastError) log('Remove send error:', chrome.runtime.lastError.message);
      });
    }
  }

  // ── 8. Start / stop ───────────────────────────────────────────────────────
  function startLoop() {
    if (loopTimer) return;
    loopTimer = setInterval(pollOnce, POLL_MS);
    log(`Loop started every ${POLL_MS / 1000}s`);
    pollOnce();
  }

  function stopLoop() {
    if (loopTimer) { clearInterval(loopTimer); loopTimer = null; }
  }

  function loadSeenGuids() {
    return new Promise(res => {
      chrome.storage.local.get(['seenGuids'], r => {
        (r.seenGuids || []).forEach(g => seenGuids.add(g));
        log(`Loaded ${seenGuids.size} seen GUIDs`);
        res();
      });
    });
  }

  async function startMonitoring() {
    if (monitoring) return;
    monitoring = true;
    chrome.runtime.sendMessage({ type: 'SET_MONITOR_ACTIVE', value: true });
    await loadSeenGuids();
    startLoop();
    log('Monitoring started');
  }

  function stopMonitoring() {
    monitoring = false;
    stopLoop();
    chrome.runtime.sendMessage({ type: 'SET_MONITOR_ACTIVE', value: false });
    log('Monitoring stopped');
  }

  // ── 9. Wait for CRM shell ─────────────────────────────────────────────────
  function waitForShell() {
    return new Promise(res => {
      const check = () => !!(
        document.querySelector('ul[aria-label="Open work items"]') ||
        document.querySelector('[id*="ApplicationRibbon"]') ||
        document.querySelector('nav[role="navigation"]')
      );
      if (check()) { res(); return; }
      const obs = new MutationObserver(() => { if (check()) { obs.disconnect(); res(); } });
      obs.observe(document.body || document.documentElement, { childList: true, subtree: true });
      setTimeout(() => { obs.disconnect(); res(); }, 30000);
    });
  }

  // ── 10. Init ──────────────────────────────────────────────────────────────
  async function init() {
    log('Init on', location.href);
    await waitForShell();
    chrome.storage.local.get(['monitorActive'], r => {
      if (r.monitorActive === false) { log('Monitor disabled — standby'); return; }
      startMonitoring();
    });
  }

  // ── 11. Messages from popup / background ──────────────────────────────────
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === 'START_MONITORING')   { startMonitoring();  sendResponse({ ok: true }); }
    if (msg.type === 'STOP_MONITORING')    { stopMonitoring();   sendResponse({ ok: true }); }
    if (msg.type === 'GET_CONTENT_STATUS') {
      sendResponse({ monitoring, seenCount: seenGuids.size, activeCount: activeGuids.size });
    }
  });

  // ── Boot ──────────────────────────────────────────────────────────────────
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();
