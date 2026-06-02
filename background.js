// ── CRM Chat Monitor – background service worker ──────────────────────────────

const ALARM_NAME = 'crm-keepalive';

chrome.alarms.create(ALARM_NAME, { periodInMinutes: 0.4 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) { /* keepalive ping */ }
});

// ── Initialize soundEnabled on first install/update ────────────────────────
chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get(['soundEnabled'], (result) => {
    if (result.soundEnabled === undefined) {
      chrome.storage.local.set({ soundEnabled: true });
    }
  });
});

// ── Message handler ────────────────────────────────────────────────────────────
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {

  // ── New chats detected ───────────────────────────────────────────────────
  if (message.type === 'NEW_CHATS') {
    const chats = message.chats;
    const now   = Date.now();

    chrome.storage.local.get(['chatHistory', 'soundEnabled'], (result) => {
      let history = result.chatHistory || [];

      // Deduplicate — never add a guid already in history
      const existingGuids = new Set(history.map(c => c.guid));
      const truly_new = chats.filter(c => !existingGuids.has(c.guid));

      if (!truly_new.length) {
        sendResponse({ ok: true, added: 0 });
        return;
      }

      truly_new.forEach(c => history.unshift({ ...c, notifiedAt: now, active: true }));
      history = history.slice(0, 100);

      chrome.storage.local.set({ chatHistory: history, lastSeen: now });

      // Badge = count of currently active (still in Open Items) chats
      const activeCount = history.filter(c => c.active).length;
      chrome.action.setBadgeText({ text: String(activeCount) });
      chrome.action.setBadgeBackgroundColor({ color: '#E53E3E' });

      // Desktop notification for truly new chats only
      const title = truly_new.length === 1
        ? '🟢 New Chat Assigned'
        : `🟢 ${truly_new.length} New Chats`;
      const body = truly_new.map(c => c.subject || 'Untitled').join('\n');
      chrome.notifications.create(`crm-${Date.now()}`, {
        type: 'basic', iconUrl: 'icon48.png', title, message: body, priority: 2
      });

      // Play notification sound (via popup if available)
      if (result.soundEnabled !== false) {
        chrome.runtime.sendMessage({ type: 'PLAY_SOUND' }).catch(() => {
          // Popup not open, that's okay - notification already shown
        });
      }

      sendResponse({ ok: true, added: truly_new.length });
    });

    return true; // async
  }

  // ── Chats removed from Open Items ────────────────────────────────────────
  if (message.type === 'CHATS_REMOVED') {
    const removedGuids = new Set(message.guids);

    chrome.storage.local.get(['chatHistory'], (result) => {
      let history = result.chatHistory || [];

      // Mark removed chats as inactive (don't delete — keep in log)
      let changed = false;
      history = history.map(c => {
        if (removedGuids.has(c.guid) && c.active) {
          changed = true;
          return { ...c, active: false, removedAt: Date.now() };
        }
        return c;
      });

      if (changed) {
        chrome.storage.local.set({ chatHistory: history });

        // Update badge to reflect only still-active chats
        const activeCount = history.filter(c => c.active).length;
        if (activeCount === 0) {
          chrome.action.setBadgeText({ text: '' });
        } else {
          chrome.action.setBadgeText({ text: String(activeCount) });
        }
      }

      sendResponse({ ok: true });
    });

    return true; // async
  }

  // ── Clear badge ───────────────────────────────────────────────────────────
  if (message.type === 'CLEAR_BADGE') {
    chrome.action.setBadgeText({ text: '' });
    sendResponse({ ok: true });
  }

  // ── Get status ────────────────────────────────────────────────────────────
  if (message.type === 'GET_STATUS') {
    chrome.storage.local.get(['chatHistory', 'lastSeen', 'monitorActive', 'soundEnabled'], (result) => {
      sendResponse(result);
    });
    return true; // async
  }

  // ── Set monitor active ────────────────────────────────────────────────────
  if (message.type === 'SET_MONITOR_ACTIVE') {
    chrome.storage.local.set({ monitorActive: message.value });
    sendResponse({ ok: true });
  }

  // ── Toggle sound ──────────────────────────────────────────────────────────
  if (message.type === 'TOGGLE_SOUND') {
    chrome.storage.local.get(['soundEnabled'], (result) => {
      const newValue = result.soundEnabled === false ? true : false;
      chrome.storage.local.set({ soundEnabled: newValue });
      sendResponse({ ok: true, soundEnabled: newValue });
    });
    return true; // async
  }
});

// Clear badge when popup opens
chrome.action.onClicked.addListener(() => {
  chrome.action.setBadgeText({ text: '' });
});
