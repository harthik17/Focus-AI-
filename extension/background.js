// FocusGuard AI - Background service worker timer engine, webNavigation enforcement, alarms & notifications
const ALARM_NAME = "fg_timer_check";
const CONTENT_VERSION = 7;
const pausedTabs = new Set();
let workQueue = Promise.resolve();

function runSerialized(fn) {
  workQueue = workQueue.then(fn, fn).catch(() => {});
  return workQueue;
}

function localDateKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function normalizeDomain(host) {
  return String(host || "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .split("/")[0]
    .split(":")[0];
}

function domainMatches(host, pattern) {
  const h = normalizeDomain(host);
  const p = normalizeDomain(pattern);
  return Boolean(h && p && (h === p || h.endsWith("." + p)));
}

function formatSiteLabel(domain, timerName) {
  const known = {
    "youtube.com": "YouTube",
    "instagram.com": "Instagram",
    "reddit.com": "Reddit",
    "facebook.com": "Facebook",
    "x.com": "X",
    "twitter.com": "Twitter",
    "tiktok.com": "TikTok",
    "netflix.com": "Netflix"
  };
  const d = normalizeDomain(domain);
  for (const [k, label] of Object.entries(known)) {
    if (domainMatches(d, k)) return label;
  }
  return d || timerName || "this website";
}

function getTimerDays(t) {
  if (Array.isArray(t?.activeDays)) return t.activeDays;
  if (Array.isArray(t?.days)) return t.days;
  return [];
}

function getTimerLimitSec(t) {
  return Math.max(60, Number(t?.dailyLimitMinutes || t?.limitMinutes || 15) * 60);
}

function getMatchingTimers(timers, domain) {
  if (!domain || !Array.isArray(timers)) return [];
  const day = new Date().getDay();
  return timers.filter(
    (t) =>
      t &&
      t.enabled !== false &&
      getTimerDays(t).includes(day) &&
      Array.isArray(t.domains) &&
      t.domains.some((d) => domainMatches(domain, d))
  );
}

function ensureAlarm() {
  chrome.alarms?.get(ALARM_NAME, (existing) => {
    if (!existing) {
      chrome.alarms.create(ALARM_NAME, { periodInMinutes: 1 });
    }
  });
}

function showNotification(id, title, message) {
  try {
    chrome.notifications?.create(id, {
      type: "basic",
      iconUrl: chrome.runtime.getURL("icon.png"),
      title,
      message,
      priority: 2
    });
  } catch {}
}

async function injectContentScript(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId },
    func: () => {
      document.getElementById("focusguard-block-overlay")?.remove();
      document.getElementById("focusguard-pause-overlay")?.remove();
    }
  });
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["content.js"]
  });
}

async function broadcastToHttpTabs(message, { injectIfMissing = false, minVersion = 0 } = {}) {
  const tabs = await chrome.tabs.query({});
  let count = 0;
  for (const tab of tabs) {
    if (!tab.id || !/^https?:/.test(tab.url || "")) continue;
    try {
      const res = await chrome.tabs.sendMessage(tab.id, message);
      if (minVersion && res?.version !== minVersion) {
        await injectContentScript(tab.id);
      }
      count++;
    } catch {
      if (injectIfMissing) {
        try {
          await injectContentScript(tab.id);
          count++;
        } catch {}
      }
    }
  }
  return count;
}

async function ensureTabEnforced(tabId) {
  if (!tabId) return;
  try {
    const res = await chrome.tabs.sendMessage(tabId, { type: "FG_REFRESH_RULES" });
    if (res?.version !== CONTENT_VERSION) {
      await injectContentScript(tabId);
    }
  } catch {
    try {
      await injectContentScript(tabId);
    } catch {}
  }
}

async function getCurrentBrowserContext(explicitWindowId = null) {
  try {
    let win = null;
    if (explicitWindowId === chrome.windows.WINDOW_ID_NONE) {
      return { windowFocused: false, tabId: null, domain: "" };
    }
    if (explicitWindowId && explicitWindowId > 0) {
      win = await chrome.windows.get(explicitWindowId, { populate: true }).catch(() => null);
    } else {
      win = await chrome.windows.getLastFocused({ populate: true }).catch(() => null);
    }
    if (!win || !win.focused) {
      return { windowFocused: false, tabId: null, domain: "" };
    }
    const activeTab = (win.tabs || []).find((t) => t.active);
    if (!activeTab?.id || !/^https?:/.test(activeTab.url || "")) {
      return { windowFocused: true, tabId: activeTab?.id || null, domain: "" };
    }
    return {
      windowFocused: true,
      tabId: activeTab.id,
      domain: normalizeDomain(new URL(activeTab.url).hostname)
    };
  } catch {
    return { windowFocused: false, tabId: null, domain: "" };
  }
}

async function syncActiveContext(explicitWindowId = null) {
  const now = Date.now();
  const today = localDateKey();
  const data = await chrome.storage.local.get(["fg_site_timers", "fg_timer_usage", "fg_timer_runtime"]);
  let timers = Array.isArray(data.fg_site_timers) ? data.fg_site_timers.map((t) => ({ ...t })) : [];
  let timersChanged = false;

  let usage = data.fg_timer_usage;
  let usageChanged = false;
  if (!usage || usage.date !== today) {
    usage = { date: today, byTimerId: {} };
    usageChanged = true;
    timers = timers.map((t) => ({
      ...t,
      usageDate: today,
      usedSeconds: 0,
      blocked: false,
      notifiedOpen: false,
      notified5Min: false,
      notified1Min: false,
      notifiedLimit: false
    }));
    timersChanged = timers.length > 0;
  } else {
    usage = { date: today, byTimerId: { ...(usage.byTimerId || {}) } };
  }

  let runtime = data.fg_timer_runtime;
  if (!runtime || runtime.date !== today) {
    runtime = {
      date: today,
      activeTabId: null,
      activeDomain: "",
      activeTimerIds: [],
      lastTickAt: now,
      windowFocused: false,
      notified: {}
    };
  } else {
    runtime = { ...runtime, notified: { ...(runtime.notified || {}) } };
  }

  // 1. Commit elapsed seconds from the previous active state
  const isTabPaused = runtime.activeTabId != null && pausedTabs.has(runtime.activeTabId);
  if (runtime.windowFocused && !isTabPaused && runtime.activeTimerIds?.length && runtime.lastTickAt) {
    const rawDelta = Math.floor((now - Number(runtime.lastTickAt)) / 1000);
    const deltaSec = Math.max(0, Math.min(rawDelta, 600));
    if (deltaSec > 0) {
      runtime.lastTickAt = Number(runtime.lastTickAt) + deltaSec * 1000;
      const activeDayTimers = getMatchingTimers(timers, runtime.activeDomain);
      const siteLabel = formatSiteLabel(runtime.activeDomain);
      let hitLimit = false;

      for (const t of activeDayTimers) {
        if (!runtime.activeTimerIds.includes(t.id)) continue;
        const limitSec = getTimerLimitSec(t);
        const prevUsed = Number(usage.byTimerId[t.id] || 0);
        if (prevUsed >= limitSec) continue;

        const nextUsed = Math.min(limitSec, prevUsed + deltaSec);
        usage.byTimerId[t.id] = nextUsed;
        usageChanged = true;

        t.usageDate = today;
        t.usedSeconds = nextUsed;
        timersChanged = true;

        const left = limitSec - nextUsed;
        const nState = { ...(runtime.notified[t.id] || {}) };

        if (t.reminders) {
          if (limitSec > 300 && left <= 300 && left > 60 && !nState.five) {
            nState.five = true;
            t.notified5Min = true;
            showNotification(
              `fg-5m-${today}-${t.id}`,
              "5 minutes remaining",
              `5 minutes remaining for ${siteLabel} today.`
            );
            if (runtime.activeTabId) {
              chrome.tabs
                .sendMessage(runtime.activeTabId, {
                  type: "FG_SHOW_REMINDER",
                  text: `5 minutes remaining for ${siteLabel} today.`
                })
                .catch(() => {});
            }
          }
          if (left <= 60 && left > 0 && !nState.one) {
            nState.one = true;
            t.notified1Min = true;
            showNotification(
              `fg-1m-${today}-${t.id}`,
              "1 minute remaining",
              `Only 1 minute remaining for ${siteLabel} today.`
            );
            if (runtime.activeTabId) {
              chrome.tabs
                .sendMessage(runtime.activeTabId, {
                  type: "FG_SHOW_REMINDER",
                  text: `Only 1 minute remaining for ${siteLabel} today.`
                })
                .catch(() => {});
            }
          }
        }

        if (nextUsed >= limitSec && !nState.limit) {
          nState.limit = true;
          t.blocked = true;
          t.notifiedLimit = true;
          hitLimit = true;
          showNotification(
            `fg-limit-${today}-${t.id}`,
            "Daily limit reached",
            `Your daily ${siteLabel} time limit has been reached.`
          );
          showNotification(
            `fg-block-${today}-${t.id}`,
            "Website blocked",
            `${siteLabel} is blocked until tomorrow.`
          );
        }

        runtime.notified[t.id] = nState;
      }

      if (hitLimit) {
        broadcastToHttpTabs({ type: "FG_REFRESH_RULES" }, { injectIfMissing: true, minVersion: CONTENT_VERSION });
      }
    }
  }

  // 2. Measure current focused window & active tab for the next interval
  const ctx = await getCurrentBrowserContext(explicitWindowId);
  const matching = ctx.windowFocused && ctx.domain ? getMatchingTimers(timers, ctx.domain) : [];
  const nextTimerIds = [];

  for (const t of matching) {
    const limitSec = getTimerLimitSec(t);
    const used = Number(usage.byTimerId[t.id] || 0);
    if (used < limitSec) {
      nextTimerIds.push(t.id);
      const nState = { ...(runtime.notified[t.id] || {}) };
      if (t.reminders && !nState.opened) {
        nState.opened = true;
        t.notifiedOpen = true;
        timersChanged = true;
        runtime.notified[t.id] = nState;
        const siteLabel = formatSiteLabel(ctx.domain, t.name);
        showNotification(
          `fg-open-${today}-${t.id}`,
          "FocusGuard AI",
          `FocusGuard AI: You opened ${siteLabel}. Stay intentional.`
        );
      }
    } else if (!t.blocked) {
      t.blocked = true;
      timersChanged = true;
    }
  }

  const sameTarget =
    runtime.windowFocused === ctx.windowFocused &&
    runtime.activeTabId === ctx.tabId &&
    runtime.activeDomain === ctx.domain &&
    runtime.activeTimerIds.join(",") === nextTimerIds.join(",");

  runtime.windowFocused = ctx.windowFocused;
  runtime.activeTabId = ctx.tabId;
  runtime.activeDomain = ctx.domain;
  runtime.activeTimerIds = nextTimerIds;
  if (!sameTarget || !runtime.lastTickAt || !nextTimerIds.length) {
    runtime.lastTickAt = now;
  }

  const toWrite = { fg_timer_runtime: runtime };
  if (usageChanged) toWrite.fg_timer_usage = usage;
  if (timersChanged) toWrite.fg_site_timers = timers;
  await chrome.storage.local.set(toWrite);
}

async function handleNavigation(tabId, url) {
  if (!tabId || !/^https?:/.test(url || "")) return;
  await syncActiveContext();
  try {
    const host = normalizeDomain(new URL(url).hostname);
    const data = await chrome.storage.local.get(["fg_site_timers", "fg_timer_usage", "fg_blocker"]);
    const today = localDateKey();
    const usageById = data.fg_timer_usage?.date === today ? data.fg_timer_usage.byTimerId || {} : {};
    const matching = getMatchingTimers(data.fg_site_timers || [], host);
    const isTimerBlocked = matching.some((t) => Number(usageById[t.id] || 0) >= getTimerLimitSec(t));
    const blocker = data.fg_blocker;
    const isStrictLocked = Boolean(
      blocker?.enabled &&
      blocker?.blockUntil &&
      Date.now() < Number(blocker.blockUntil) &&
      (blocker.domains || []).some((d) => domainMatches(host, d))
    );
    if (isTimerBlocked || isStrictLocked || matching.length) {
      await ensureTabEnforced(tabId);
    }
  } catch {}
}

ensureAlarm();

chrome.runtime.onInstalled.addListener(async () => {
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  ensureAlarm();
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) {
    if (!tab.id || !/^https?:/.test(tab.url || "")) continue;
    try {
      await injectContentScript(tab.id);
    } catch {}
  }
  runSerialized(() => syncActiveContext());
});

chrome.runtime.onStartup.addListener(() => {
  ensureAlarm();
  runSerialized(() => syncActiveContext());
});

chrome.alarms?.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) {
    runSerialized(() => syncActiveContext());
  }
});

chrome.tabs.onActivated.addListener(() => {
  runSerialized(() => syncActiveContext());
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (tab?.active && (changeInfo.url || changeInfo.status === "complete")) {
    runSerialized(() => syncActiveContext());
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  pausedTabs.delete(tabId);
  runSerialized(() => syncActiveContext());
});

chrome.windows.onFocusChanged.addListener((windowId) => {
  runSerialized(() => syncActiveContext(windowId));
});

chrome.webNavigation?.onCommitted.addListener((details) => {
  if (details.frameId === 0) {
    runSerialized(() => handleNavigation(details.tabId, details.url));
  }
});

chrome.webNavigation?.onHistoryStateUpdated.addListener((details) => {
  if (details.frameId === 0) {
    runSerialized(() => handleNavigation(details.tabId, details.url));
  }
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "fg_sidepanel") return;
  port.onDisconnect.addListener(() => {
    broadcastToHttpTabs({ type: "FG_PICK_STOP" });
    broadcastToHttpTabs({ type: "FG_MONITOR_STOP" });
  });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "FG_RESTORE_ALL") {
    broadcastToHttpTabs({ type: "FG_RESTORE" }).then((restoredTabs) => {
      sendResponse({ restoredTabs });
    });
    return true;
  }
  if (message.type === "FG_SYNC_ALL_TABS") {
    runSerialized(async () => {
      await syncActiveContext();
      const syncedTabs = await broadcastToHttpTabs(
        { type: "FG_REFRESH_RULES" },
        { injectIfMissing: true, minVersion: CONTENT_VERSION }
      );
      sendResponse({ syncedTabs });
    });
    return true;
  }
  if (message.type === "FG_TIMER_PING") {
    runSerialized(() => syncActiveContext()).then(() => sendResponse({ ok: true }));
    return true;
  }
  if (message.type === "FG_PAUSE_STATE" && sender.tab?.id) {
    if (message.active) pausedTabs.add(sender.tab.id);
    else pausedTabs.delete(sender.tab.id);
    runSerialized(() => syncActiveContext()).then(() => sendResponse({ ok: true }));
    return true;
  }
  if (message.type === "FG_CLOSE_TAB" && sender.tab?.id) {
    chrome.tabs.remove(sender.tab.id).catch(() => {});
  }
});
