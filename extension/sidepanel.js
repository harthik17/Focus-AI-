// FocusGuard AI - Side panel controller connected to Firebase Auth & Firestore
const DB = window.FocusGuardDB;
const Auth = window.FocusGuardAuth;
try { chrome.runtime.connect({ name: "fg_sidepanel" }); } catch {}

let authMode = "login";
const loginScreen = document.getElementById("loginScreen");
const appShell = document.getElementById("appShell");
const authForm = document.getElementById("authForm");
const authHeading = document.getElementById("authHeading");
const authDescription = document.getElementById("authDescription");
const authSubmit = document.getElementById("authSubmit");
const authSwitch = document.getElementById("authSwitch");
const authSwitchText = document.getElementById("authSwitchText");
const authError = document.getElementById("authError");

let toastTimer = null;
function toast(msg) {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2400);
}

function formatDuration(totalMinutes) {
  const mins = Math.max(0, Math.round(totalMinutes || 0));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h && m) return `${h}h ${m}m`;
  if (h) return `${h}h`;
  return `${m}m`;
}

function formatRelative(iso) {
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return "just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} min ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} hour(s) ago`;
  return new Date(iso).toLocaleDateString();
}

function setAuthMode(mode) {
  authMode = mode;
  const isLogin = mode === "login";
  authHeading.textContent = isLogin ? "Welcome back." : "Create your account.";
  authDescription.textContent = isLogin
    ? "Sign in to continue to your focused workspace."
    : "Create an account to start building better browsing habits.";
  authSubmit.textContent = isLogin ? "Sign in" : "Create account";
  authSwitchText.textContent = isLogin ? "Don't have an account?" : "Already have an account?";
  authSwitch.textContent = isLogin ? "Create account" : "Sign in";
  document.getElementById("authPassword").autocomplete = isLogin ? "current-password" : "new-password";
  authError.textContent = "";
}

authSwitch.addEventListener("click", () => setAuthMode(authMode === "login" ? "signup" : "login"));

async function enterWorkspace(label) {
  loginScreen.style.display = "none";
  appShell.style.display = "block";
  const badge = document.getElementById("workspaceBadge");
  if (badge) badge.textContent = `◉  ${label}`;
  await DB.init();
  await syncFromBackendIfSignedIn();
  await refreshAllViews();
}

authForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  authError.textContent = "";
  authSubmit.disabled = true;
  authSubmit.textContent = authMode === "login" ? "Signing in..." : "Creating account...";
  const email = document.getElementById("authEmail").value.trim();
  const password = document.getElementById("authPassword").value;
  try {
    const user = authMode === "login"
      ? await Auth.loginUser(email, password)
      : await Auth.signupUser(email, password);
    authForm.reset();
    await enterWorkspace(user?.email || "Firebase synced");
    toast(authMode === "login" ? "Signed in with Firebase" : "Account created in Firebase");
  } catch (error) {
    authError.textContent = error.message || "Authentication failed. Check your details and try again.";
  } finally {
    authSubmit.disabled = false;
    authSubmit.textContent = authMode === "login" ? "Sign in" : "Create account";
  }
});

// --- Navigation ---
const titles = {
  home: "Overview",
  cleaner: "Distraction Remover",
  blocker: "Website Blocker",
  siteTimer: "Set Timer",
  activity: "Activity Monitor",
  analytics: "Productivity Analytics",
  settings: "Settings"
};

function go(id) {
  if (!titles[id]) return;
  document.querySelectorAll(".page").forEach((x) => x.classList.toggle("active", x.id === id));
  document.querySelectorAll("[data-page]").forEach((x) => x.classList.toggle("active", x.dataset.page === id));
  const crumb = document.getElementById("crumb");
  if (crumb) crumb.textContent = titles[id];
  document.getElementById("side")?.classList.remove("open");
}

document.querySelectorAll("[data-page]").forEach((x) => {
  x.addEventListener("click", () => go(x.dataset.page));
});
document.querySelectorAll("[data-go]").forEach((x) => {
  x.addEventListener("click", () => go(x.dataset.go));
});
document.getElementById("menu")?.addEventListener("click", () => {
  document.getElementById("side")?.classList.toggle("open");
});

// --- Active tab helper ---
async function getActiveHttpTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !/^https?:/.test(tab.url || "")) {
    throw new Error("Open a normal website first.");
  }
  return tab;
}

async function sendToCurrentTab(message) {
  const tab = await getActiveHttpTab();
  return chrome.tabs.sendMessage(tab.id, message);
}

async function updateCurrentTabBadge() {
  const badge = document.getElementById("currentTabUrl");
  if (!badge) return;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.url && /^https?:/.test(tab.url)) {
      badge.textContent = `🌐   ${new URL(tab.url).hostname}`;
    } else {
      badge.textContent = "🌐   Open an http/https webpage tab";
    }
  } catch {
    badge.textContent = "🌐   Current active Chrome tab";
  }
}

// --- Smart Page Cleaner & Live Detection ---
let scanned = false;
let liveDetectedIds = new Set();
const categoryCounts = { "Study / Research": 0, Supporting: 0, Distracting: 0 };

function updateCategoryCounters() {
  document.getElementById("ess").textContent = categoryCounts["Study / Research"] || 0;
  document.getElementById("opt").textContent = categoryCounts.Supporting || 0;
  document.getElementById("dis").textContent = categoryCounts.Distracting || 0;
}

function buildElementRow(item) {
  const row = document.createElement("div");
  row.className = "element";
  row.dataset.elementId = item.id;

  const details = document.createElement("div");
  const title = document.createElement("b");
  title.textContent = item.label;
  const description = document.createElement("small");
  description.textContent = item.description;
  details.append(title, description);

  const category = document.createElement("span");
  category.className = "tag";
  category.textContent = item.category;

  const toggle = document.createElement("button");
  toggle.className = "toggle " + (item.category === "Distracting" ? "on" : "");
  toggle.setAttribute("aria-label", "Select " + item.label);
  toggle.addEventListener("click", () => toggle.classList.toggle("on"));
  row.append(details, category, toggle);
  return row;
}

function appendLiveElement(item) {
  if (liveDetectedIds.has(item.id)) return false;
  liveDetectedIds.add(item.id);
  categoryCounts[item.category] = (categoryCounts[item.category] || 0) + 1;

  const output = document.getElementById("elements");
  if (output) {
    if (output.querySelector(".empty")) output.innerHTML = "";
    output.prepend(buildElementRow(item));
    scanned = true;
  }
  return true;
}

document.getElementById("scan")?.addEventListener("click", async () => {
  const out = document.getElementById("elements");
  out.innerHTML = '<div class="empty">Scanning current tab…</div>';
  try {
    const tab = await getActiveHttpTab();
    const result = await chrome.tabs.sendMessage(tab.id, { type: "FG_SCAN" });
    scanned = true;
    out.innerHTML = "";
    liveDetectedIds = new Set();
    categoryCounts["Study / Research"] = 0;
    categoryCounts.Supporting = 0;
    categoryCounts.Distracting = 0;

    const items = result.elements || [];
    if (!items.length) {
      out.innerHTML = '<div class="empty">No classifiable regions found on this page.</div>';
    } else {
      items.forEach((it) => {
        liveDetectedIds.add(it.id);
        categoryCounts[it.category] = (categoryCounts[it.category] || 0) + 1;
        out.appendChild(buildElementRow(it));
      });
    }

    window.__fgScan = result;
    const wlText = result.whitelisted ? " · Whitelisted site" : "";
    document.getElementById("scanstatus").textContent = `Scan complete · ${items.length} page regions${wlText}`;
    updateCategoryCounters();
    await updateCurrentTabBadge();
    toast("Current webpage scanned");
  } catch (e) {
    out.innerHTML = '<div class="empty"></div>';
    out.firstChild.textContent = e.message.includes("Receiving end")
      ? "Refresh the webpage and scan again."
      : e.message;
    document.getElementById("scanstatus").textContent = "Scan unavailable";
  }
});

document.getElementById("clean")?.addEventListener("click", async () => {
  if (!scanned) {
    toast("Scan the page first");
    return;
  }
  try {
    const selected = [...document.querySelectorAll("#elements .element")]
      .filter((r) => r.querySelector(".toggle.on"))
      .map((r) => r.dataset.elementId);
    if (!selected.length) {
      toast("Select at least one element to hide");
      return;
    }
    const tab = await getActiveHttpTab();
    const result = await chrome.tabs.sendMessage(tab.id, { type: "FG_HIDE", ids: selected });
    const domain = result.domain || new URL(tab.url).hostname;
    if (result.rules?.length) {
      await DB.addHiddenRules(domain, result.rules);
    }
    await recordActivity({
      event: "clean",
      domain,
      count: result.hidden || 0,
      category: "Distracting"
    });
    await refreshAllViews();
    toast(`${result.hidden} selected regions hidden`);
  } catch (e) {
    toast(e.message);
  }
});

async function restoreCurrentPage() {
  try {
    const tab = await getActiveHttpTab();
    const domain = new URL(tab.url).hostname;
    await DB.clearHiddenRules(domain);
    await DB.saveSettings({ searchOnly: false });
    const res = await chrome.tabs.sendMessage(tab.id, { type: "FG_RESTORE" });
    await recordActivity({ event: "restore", domain, count: res.restored || 0, category: "Restore" });
    await refreshAllViews();
    toast(`Restored ${res.restored || 0} elements on ${DB.normalizeDomain(domain)}`);
  } catch (e) {
    toast(e.message.includes("Receiving end") ? "Refresh the webpage and try again" : e.message);
  }
}

document.getElementById("undo")?.addEventListener("click", restoreCurrentPage);

document.getElementById("restoreAllBtn")?.addEventListener("click", async () => {
  await DB.clearHiddenRules();
  await DB.saveSettings({ searchOnly: false });
  const res = await chrome.runtime.sendMessage({ type: "FG_RESTORE_ALL" }).catch(() => ({ restoredTabs: 0 }));
  await recordActivity({ event: "restore_all", domain: "all-tabs", count: res.restoredTabs || 0, category: "Restore" });
  await refreshAllViews();
  toast(`Cleared saved rules across ${res.restoredTabs || 0} open tab(s)`);
});

// --- Manual Selection (Hover-to-Select) ---
async function startElementSelection() {
  await sendToCurrentTab({ type: "FG_PICK_START" });
  toast("Hover an element and click to hide · press Esc to stop");
}

async function stopElementSelection() {
  await sendToCurrentTab({ type: "FG_PICK_STOP" });
  toast("Element selection stopped");
}

function bindTabAction(id, handler) {
  document.getElementById(id)?.addEventListener("click", () => {
    Promise.resolve(handler()).catch((error) => {
      const msg = error?.message || "Action failed.";
      toast(msg.includes("Receiving end") ? "Refresh the webpage and try again." : msg);
    });
  });
}

bindTabAction("pickStart", startElementSelection);
bindTabAction("pickStop", stopElementSelection);

// --- Search Bar Only mode ---
async function renderSearchOnlyToggle() {
  const btn = document.getElementById("searchOnlyToggle");
  const status = document.getElementById("searchOnlyStatus");
  if (!btn) return;
  const settings = await DB.getSettings();
  const isOn = Boolean(settings.searchOnly);
  btn.classList.toggle("on", isOn);
  btn.textContent = isOn ? "ON" : "OFF";
  btn.setAttribute("aria-pressed", String(isOn));
  if (status) {
    status.textContent = isOn
      ? "Active — only the search bar stays visible on pages."
      : "Turn ON to focus strictly on searching without feeds or distractions.";
  }
}

bindTabAction("searchOnlyToggle", async () => {
  const settings = await DB.getSettings();
  const nextEnabled = !settings.searchOnly;
  const res = await sendToCurrentTab({ type: "FG_SEARCH_ONLY", enabled: nextEnabled });
  if (nextEnabled && !res?.found) {
    await DB.saveSettings({ searchOnly: false });
    await renderSearchOnlyToggle();
    toast(res?.whitelisted ? "This site is whitelisted" : "No search bar found on this page");
    return;
  }
  await DB.saveSettings({ searchOnly: Boolean(res?.enabled) });
  await renderSearchOnlyToggle();
  await syncSettingsToBackend();
  toast(res?.enabled ? "Search Bar Only enabled" : "Search Bar Only disabled — page restored");
});

if (chrome.storage?.onChanged) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.fg_settings) {
      renderSearchOnlyToggle().catch(() => {});
    }
    if (changes.fg_site_timers || changes.fg_timer_usage) {
      renderSiteTimers().catch(() => {});
    }
  });
}

if (chrome.tabs?.onActivated) {
  chrome.tabs.onActivated.addListener(() => {
    updateCurrentTabBadge().catch(() => {});
  });
}
if (chrome.tabs?.onUpdated) {
  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (tab?.active && (changeInfo.url || changeInfo.status === "complete")) {
      updateCurrentTabBadge().catch(() => {});
    }
  });
}

// --- Live detection & hover-hide listeners ---
chrome.runtime.onMessage.addListener((message) => {
  if (message.type === "FG_DOM_CHANGED") {
    const elements = message.elements || [];
    if (!elements.length) return;
    let added = 0;
    elements.forEach((item) => {
      if (appendLiveElement(item)) added++;
    });
    if (added > 0) {
      updateCategoryCounters();
      const status = document.getElementById("scanstatus");
      if (status) {
        status.textContent = `Live monitoring · ${liveDetectedIds.size} detected elements`;
      }
    }
  }

  if (message.type === "FG_ELEMENT_HIDDEN") {
    (async () => {
      if (message.domain && message.rule) {
        await DB.addHiddenRules(message.domain, [message.rule]);
      }
      await recordActivity({
        event: "pick_hide",
        domain: message.domain || "current-tab",
        count: 1,
        category: message.rule?.category || "Manual"
      });
      await refreshAllViews();
      toast("Element hidden & saved for this site");
    })();
  }
});

// --- Whitelist & Exclusions ---
document.getElementById("addWhitelistBtn")?.addEventListener("click", async () => {
  const input = document.getElementById("whitelistInput");
  try {
    await DB.addWhitelistDomain(input.value);
    input.value = "";
    await refreshAllViews();
    await syncSettingsToBackend();
    toast("Domain added to whitelist");
  } catch (e) {
    toast(e.message);
  }
});

document.getElementById("whitelistCurrentBtn")?.addEventListener("click", async () => {
  try {
    const tab = await getActiveHttpTab();
    const host = new URL(tab.url).hostname;
    await DB.addWhitelistDomain(host);
    await refreshAllViews();
    await syncSettingsToBackend();
    toast(`Whitelisted ${DB.normalizeDomain(host)}`);
  } catch (e) {
    toast(e.message);
  }
});

document.getElementById("addExclusionBtn")?.addEventListener("click", async () => {
  const input = document.getElementById("exclusionInput");
  const type = document.getElementById("exclusionType")?.value || "selector";
  try {
    await DB.addExclusion(input.value, type);
    input.value = "";
    await refreshAllViews();
    await syncSettingsToBackend();
    toast("Protection rule saved");
  } catch (e) {
    toast(e.message);
  }
});

// --- Website Blocker (Strict timed lock) ---
let blockerUiTimer = null;

function formatLockCountdown(ms) {
  const sec = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m ${String(s).padStart(2, "0")}s`;
  return `${m}m ${String(s).padStart(2, "0")}s`;
}

function getSelectedBlockMinutes() {
  const raw = Number(document.getElementById("blockDurationMin")?.value || 60);
  return Math.max(1, Math.min(1440, Math.round(raw || 60)));
}

function syncLockButtonLabel(locked) {
  const btn = document.getElementById("lockBlockBtn");
  if (!btn) return;
  const mins = getSelectedBlockMinutes();
  btn.textContent = locked ? `Extend to ${mins}m` : `Lock for ${mins} min`;
}

document.querySelectorAll(".dur-btn").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const mins = Number(btn.dataset.mins || 60);
    const input = document.getElementById("blockDurationMin");
    if (input) input.value = String(mins);
    document.querySelectorAll(".dur-btn").forEach((b) => b.classList.toggle("active", b === btn));
    const current = await DB.getBlocker();
    syncLockButtonLabel(DB.isBlockerLocked(current));
  });
});

document.getElementById("blockDurationMin")?.addEventListener("input", async () => {
  const mins = getSelectedBlockMinutes();
  document.querySelectorAll(".dur-btn").forEach((b) => b.classList.toggle("active", Number(b.dataset.mins) === mins));
  const current = await DB.getBlocker();
  syncLockButtonLabel(DB.isBlockerLocked(current));
});

async function syncAllTabsNow() {
  try {
    await chrome.runtime.sendMessage({ type: "FG_SYNC_ALL_TABS" });
  } catch {}
}

async function activateTimedBlock() {
  const mins = getSelectedBlockMinutes();
  const current = await DB.getBlocker();
  const hasTargets = current.domains.length > 0 || current.categories?.social || current.categories?.entertainment;
  if (!hasTargets) {
    toast("Add a site or enable a category first");
    return;
  }
  const targetUntil = Date.now() + mins * 60 * 1000;
  if (DB.isBlockerLocked(current) && targetUntil <= Number(current.blockUntil)) {
    toast("Choose a longer time to extend the active lock");
    return;
  }
  await DB.saveBlocker({
    enabled: true,
    durationMinutes: mins,
    blockUntil: targetUntil
  });
  await syncAllTabsNow();
  await refreshAllViews();
  await syncSettingsToBackend();
  toast(`Blocked strictly for ${mins} minute(s)`);
}

document.getElementById("lockBlockBtn")?.addEventListener("click", activateTimedBlock);

document.getElementById("addsite")?.addEventListener("click", async () => {
  const input = document.getElementById("site");
  try {
    await DB.addBlockedDomain(input.value);
    input.value = "";
    await syncAllTabsNow();
    await refreshAllViews();
    await syncSettingsToBackend();
    toast("Site added to FocusGuard blocker");
  } catch (e) {
    toast(e.message);
  }
});

document.querySelectorAll("[data-blocker]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const key = btn.dataset.blocker;
    try {
      const current = await DB.getBlocker();
      if (key === "enabled") {
        if (!current.enabled) {
          await activateTimedBlock();
          return;
        }
        await DB.saveBlocker({ enabled: false, blockUntil: 0 });
      } else {
        await DB.saveBlocker({
          categories: { ...current.categories, [key]: !current.categories[key] }
        });
      }
      await refreshAllViews();
      await syncSettingsToBackend();
      toast("Blocker setting updated");
    } catch (e) {
      toast(e.message);
    }
  });
});

// --- Set Timer (Daily site limits + 10s mindful pause) ---
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
let editingTimerId = null;

function formatTimerClock(sec) {
  const s = Math.max(0, Math.round(sec || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${r}s`;
  return `${r}s`;
}

function resetTimerForm() {
  editingTimerId = null;
  document.getElementById("timerDomains").value = "";
  document.getElementById("timerName").value = "";
  document.getElementById("timerHours").value = "0";
  document.getElementById("timerMinutes").value = "15";
  document.querySelectorAll("#timerDays .day-pill").forEach((b) => b.classList.add("active"));
  document.getElementById("timerPauseToggle")?.classList.add("on");
  document.getElementById("timerReminderToggle")?.classList.add("on");
  const heading = document.getElementById("timerFormHeading");
  if (heading) heading.textContent = "Create daily site timer";
  const saveBtn = document.getElementById("saveTimerBtn");
  if (saveBtn) saveBtn.textContent = "Save timer";
  const cancelBtn = document.getElementById("cancelEditTimerBtn");
  if (cancelBtn) cancelBtn.style.display = "none";
}

function loadTimerIntoForm(t) {
  editingTimerId = t.id;
  document.getElementById("timerDomains").value = (t.domains || []).join(", ");
  document.getElementById("timerName").value = t.name || "";
  const mins = Number(t.dailyLimitMinutes || t.limitMinutes || 15);
  document.getElementById("timerHours").value = String(Math.floor(mins / 60));
  document.getElementById("timerMinutes").value = String(mins % 60);
  const days = new Set(Array.isArray(t.activeDays) ? t.activeDays : t.days || []);
  document.querySelectorAll("#timerDays .day-pill").forEach((b) => {
    b.classList.toggle("active", days.has(Number(b.dataset.day)));
  });
  document.getElementById("timerPauseToggle")?.classList.toggle("on", Boolean(t.mindfulPause ?? t.pauseBeforeLaunch));
  document.getElementById("timerReminderToggle")?.classList.toggle("on", t.reminders !== false);
  const heading = document.getElementById("timerFormHeading");
  if (heading) heading.textContent = `Edit timer · ${t.name || t.domains[0]}`;
  const saveBtn = document.getElementById("saveTimerBtn");
  if (saveBtn) saveBtn.textContent = "Update timer";
  const cancelBtn = document.getElementById("cancelEditTimerBtn");
  if (cancelBtn) cancelBtn.style.display = "inline-block";
  document.getElementById("timerDomains")?.focus();
}

document.getElementById("cancelEditTimerBtn")?.addEventListener("click", resetTimerForm);

document.querySelectorAll("#timerDays .day-pill").forEach((btn) => {
  btn.addEventListener("click", () => btn.classList.toggle("active"));
});
document.getElementById("timerPauseToggle")?.addEventListener("click", (e) => {
  e.currentTarget.classList.toggle("on");
});
document.getElementById("timerReminderToggle")?.addEventListener("click", (e) => {
  e.currentTarget.classList.toggle("on");
});

document.getElementById("timerUseCurrentBtn")?.addEventListener("click", async () => {
  try {
    const tab = await getActiveHttpTab();
    const host = DB.normalizeDomain(new URL(tab.url).hostname);
    const input = document.getElementById("timerDomains");
    const existing = input.value
      .split(/[,\s]+/)
      .map(DB.normalizeDomain)
      .filter(Boolean);
    if (!existing.includes(host)) existing.push(host);
    input.value = existing.join(", ");
  } catch (e) {
    toast(e.message);
  }
});

document.getElementById("saveTimerBtn")?.addEventListener("click", async () => {
  const domainsEl = document.getElementById("timerDomains");
  const nameEl = document.getElementById("timerName");
  const hours = Math.max(0, Math.min(23, Number(document.getElementById("timerHours")?.value || 0)));
  const minutes = Math.max(0, Math.min(59, Number(document.getElementById("timerMinutes")?.value || 0)));
  const totalMinutes = hours * 60 + minutes;
  if (totalMinutes < 1) {
    toast("Set at least 1 minute for the daily limit");
    return;
  }
  const days = [...document.querySelectorAll("#timerDays .day-pill.active")].map((b) => Number(b.dataset.day));
  if (!days.length) {
    toast("Select at least one day of the week");
    return;
  }
  try {
    const wasEditing = Boolean(editingTimerId);
    await DB.saveSiteTimer({
      id: editingTimerId || undefined,
      domains: domainsEl.value,
      name: nameEl.value,
      days,
      limitMinutes: totalMinutes,
      pauseBeforeLaunch: document.getElementById("timerPauseToggle")?.classList.contains("on"),
      reminders: document.getElementById("timerReminderToggle")?.classList.contains("on")
    });
    resetTimerForm();
    await syncAllTabsNow();
    await syncSettingsToBackend();
    await refreshAllViews();
    toast(wasEditing ? "Timer updated" : "Daily site timer saved & active");
  } catch (e) {
    toast(e.message);
  }
});

async function renderSiteTimers() {
  const listEl = document.getElementById("siteTimersList");
  if (!listEl) return;
  const [timers, usage] = await Promise.all([DB.getSiteTimers(), DB.getTimerUsage()]);
  listEl.innerHTML = "";
  if (!timers.length) {
    listEl.innerHTML = '<div class="empty">No site timers yet. Create one above.</div>';
    return;
  }

  const today = DB.todayKey();
  const weekday = new Date().getDay();

  timers.forEach((t) => {
    const card = document.createElement("div");
    card.className = "timer-card";

    const limitMins = Number(t.dailyLimitMinutes || t.limitMinutes || 15);
    const limitSec = Math.max(60, limitMins * 60);
    const usedSec = Math.min(
      limitSec,
      Math.max(t.usageDate === today ? Number(t.usedSeconds || 0) : 0, Number(usage.byTimerId?.[t.id] || 0))
    );
    const remainingSec = Math.max(0, limitSec - usedSec);
    const pct = Math.min(100, Math.round((usedSec / limitSec) * 100));
    const days = Array.isArray(t.activeDays) ? t.activeDays : t.days || [];
    const scheduledToday = days.includes(weekday);
    const isBlocked = DB.isTimerBlockedToday(t, usage.byTimerId);

    const top = document.createElement("div");
    top.className = "timer-card-top";
    const info = document.createElement("div");
    const title = document.createElement("b");
    title.textContent = t.name || t.domains[0];
    const domSub = document.createElement("small");
    domSub.style.display = "block";
    domSub.style.color = "#999";
    domSub.style.fontSize = "11px";
    domSub.style.marginTop = "2px";
    domSub.textContent = (t.domains || []).join(", ");
    info.append(title, domSub);

    const statusBadge = document.createElement("span");
    if (isBlocked) {
      statusBadge.className = "pill blocked";
      statusBadge.textContent = "Blocked";
    } else if (t.enabled !== false && scheduledToday) {
      statusBadge.className = "pill good";
      statusBadge.textContent = "Active";
    } else {
      statusBadge.className = "pill";
      statusBadge.textContent = t.enabled === false ? "Inactive" : "Off today";
    }
    top.append(info, statusBadge);

    const hh = String(Math.floor(limitMins / 60)).padStart(2, "0");
    const mm = String(limitMins % 60).padStart(2, "0");
    const metrics = document.createElement("div");
    metrics.className = "timer-meta-grid";
    const makeMetric = (val, lbl) => {
      const box = document.createElement("div");
      box.className = "timer-metric";
      const b = document.createElement("b");
      b.textContent = val;
      const sm = document.createElement("small");
      sm.textContent = lbl;
      box.append(b, sm);
      return box;
    };
    metrics.append(
      makeMetric(`${hh}:${mm}`, "Daily limit"),
      makeMetric(formatTimerClock(usedSec), "Used today"),
      makeMetric(isBlocked ? "0s" : formatTimerClock(remainingSec), "Remaining")
    );

    const progress = document.createElement("div");
    progress.className = "progress";
    const bar = document.createElement("i");
    bar.className = "timer-bar" + (isBlocked ? " blocked" : "");
    bar.style.width = `${pct}%`;
    progress.appendChild(bar);

    const daysLabel = days.length === 7 ? "Every day" : days.map((d) => DAY_NAMES[d]).join(", ");
    const daysEl = document.createElement("small");
    daysEl.style.color = "#999";
    daysEl.style.fontSize = "11px";
    daysEl.textContent = `Days: ${daysLabel} · ${pct}% used`;

    const actions = document.createElement("div");
    actions.className = "timer-card-actions";

    const flags = document.createElement("div");
    flags.className = "timer-flags";

    const pauseOn = Boolean(t.mindfulPause ?? t.pauseBeforeLaunch);
    const pausePill = document.createElement("span");
    pausePill.className = "pill clickable " + (pauseOn ? "good" : "");
    pausePill.textContent = pauseOn ? "Pause: ON" : "Pause: OFF";
    pausePill.addEventListener("click", async () => {
      try {
        await DB.updateSiteTimer(t.id, { pauseBeforeLaunch: !pauseOn });
        await syncAllTabsNow();
        await syncSettingsToBackend();
        await refreshAllViews();
      } catch (e) {
        toast(e.message);
      }
    });

    const remOn = t.reminders !== false;
    const remPill = document.createElement("span");
    remPill.className = "pill clickable " + (remOn ? "good" : "");
    remPill.textContent = remOn ? "Reminders: ON" : "Reminders: OFF";
    remPill.addEventListener("click", async () => {
      try {
        await DB.updateSiteTimer(t.id, { reminders: !remOn });
        await syncAllTabsNow();
        await syncSettingsToBackend();
        await refreshAllViews();
      } catch (e) {
        toast(e.message);
      }
    });

    flags.append(pausePill, remPill);

    const controls = document.createElement("div");
    controls.className = "task-actions";

    const editBtn = document.createElement("button");
    editBtn.className = "btn";
    editBtn.style.padding = "5px 10px";
    editBtn.style.margin = "0";
    editBtn.textContent = "Edit";
    editBtn.disabled = isBlocked;
    editBtn.addEventListener("click", () => loadTimerIntoForm(t));

    const delBtn = document.createElement("button");
    delBtn.className = "btn";
    delBtn.style.padding = "5px 10px";
    delBtn.style.margin = "0";
    delBtn.textContent = "Delete";
    delBtn.disabled = isBlocked;
    delBtn.addEventListener("click", async () => {
      try {
        if (editingTimerId === t.id) resetTimerForm();
        await DB.deleteSiteTimer(t.id);
        await syncAllTabsNow();
        await syncSettingsToBackend();
        await refreshAllViews();
        toast("Timer deleted");
      } catch (e) {
        toast(e.message);
      }
    });

    const toggle = document.createElement("button");
    toggle.className = "toggle " + (t.enabled !== false ? "on" : "");
    toggle.title = isBlocked ? "Locked until tomorrow" : "Enable or disable timer";
    toggle.addEventListener("click", async () => {
      try {
        await DB.toggleSiteTimer(t.id);
        await syncAllTabsNow();
        await syncSettingsToBackend();
        await refreshAllViews();
      } catch (e) {
        toast(e.message);
      }
    });

    controls.append(editBtn, delBtn, toggle);
    actions.append(flags, controls);
    card.append(top, metrics, progress, daysEl, actions);
    listEl.appendChild(card);
  });
}

// --- Settings toggles ---
document.querySelectorAll("[data-setting]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const key = btn.dataset.setting;
    const current = await DB.getSettings();
    const nextVal = !current[key];
    await DB.saveSettings({ [key]: nextVal });
    await renderSettingsAndToggles();
    await syncSettingsToBackend();
    toast("Setting saved to Firebase");
  });
});

// --- Activity & Firebase Firestore Sync Helpers ---
async function syncActivityToBackend(entry) {
  if (!Auth.getSession()) return;
  await Auth.appendActivityDoc(entry).catch(() => {});
}

async function recordActivity(entry) {
  await DB.addActivity(entry);
  await syncActivityToBackend({
    event: entry.event,
    domain: entry.domain,
    count: entry.count,
    category: entry.category
  });
  await syncSettingsToBackend();
}

async function syncSettingsToBackend() {
  if (!Auth.getSession()) return;
  try {
    const [settings, whitelist, exclusions, hiddenRules, blocker, siteTimers, timerUsage, activity] =
      await Promise.all([
        DB.getSettings(),
        DB.getWhitelist(),
        DB.getExclusions(),
        DB.getHiddenRules(),
        DB.getBlocker(),
        DB.getSiteTimers(),
        DB.getTimerUsage(),
        DB.getActivity(100)
      ]);
    await Auth.saveWorkspaceDoc({
      settings,
      whitelist,
      exclusions,
      hiddenRules,
      blocker,
      siteTimers,
      timerUsage,
      activity,
      updatedAt: new Date().toISOString()
    });
  } catch {}
}

async function syncFromBackendIfSignedIn() {
  if (!Auth.getSession()) return;
  try {
    const remote = await Auth.loadWorkspaceDoc().catch(() => null);
    if (!remote) return;
    if (remote.settings && typeof remote.settings === "object") {
      await DB.saveSettings(remote.settings);
    }
    if (Array.isArray(remote.whitelist)) {
      for (const d of remote.whitelist) {
        await DB.addWhitelistDomain(d).catch(() => {});
      }
    }
    if (remote.hiddenRules && typeof remote.hiddenRules === "object") {
      for (const [domain, rules] of Object.entries(remote.hiddenRules)) {
        if (Array.isArray(rules) && rules.length) {
          await DB.addHiddenRules(domain, rules).catch(() => {});
        }
      }
    }
    if (remote.blocker && typeof remote.blocker === "object" && !DB.isBlockerLocked(await DB.getBlocker())) {
      await DB.saveBlocker(remote.blocker);
    }
    if (Array.isArray(remote.siteTimers) && remote.siteTimers.length && !(await DB.getSiteTimers()).length) {
      for (const t of remote.siteTimers) {
        await DB.saveSiteTimer(t).catch(() => {});
      }
      await syncAllTabsNow();
    }
    if (Array.isArray(remote.activity) && remote.activity.length && !(await DB.getActivity(1)).length) {
      for (const item of remote.activity.slice().reverse()) {
        await DB.addActivity(item).catch(() => {});
      }
    }
  } catch {}
}

// --- Renderers for all dashboard modules ---
async function renderWhitelist() {
  const listEl = document.getElementById("whitelistList");
  if (!listEl) return;
  const domains = await DB.getWhitelist();
  listEl.innerHTML = "";
  if (!domains.length) {
    listEl.innerHTML = '<small style="color:#999">No whitelisted domains yet.</small>';
    return;
  }
  domains.forEach((d) => {
    const chip = document.createElement("span");
    chip.className = "chip";
    chip.textContent = d;
    const btn = document.createElement("button");
    btn.textContent = "✕";
    btn.addEventListener("click", async () => {
      await DB.removeWhitelistDomain(d);
      await refreshAllViews();
      await syncSettingsToBackend();
      toast(`Removed ${d} from whitelist`);
    });
    chip.appendChild(btn);
    listEl.appendChild(chip);
  });
}

async function renderExclusions() {
  const listEl = document.getElementById("exclusionList");
  if (!listEl) return;
  const rules = await DB.getExclusions();
  listEl.innerHTML = "";
  rules.forEach((r) => {
    const row = document.createElement("div");
    row.className = "row";
    const left = document.createElement("div");
    const b = document.createElement("b");
    b.textContent = r.pattern;
    const sm = document.createElement("small");
    sm.textContent = r.type === "keyword" ? "Protected keyword" : "Protected CSS selector";
    left.append(b, sm);

    const del = document.createElement("button");
    del.className = "icon-btn";
    del.textContent = "✕";
    del.addEventListener("click", async () => {
      await DB.removeExclusion(r.id);
      await refreshAllViews();
      await syncSettingsToBackend();
    });
    row.append(left, del);
    listEl.appendChild(row);
  });
}

async function renderSavedRules() {
  const container = document.getElementById("savedRulesList");
  if (!container) return;
  const allRules = await DB.getHiddenRules();
  const entries = Object.entries(allRules || {});
  container.innerHTML = "";
  if (!entries.length) {
    container.innerHTML = '<div class="empty">No persisted element rules saved yet.</div>';
    return;
  }
  entries.forEach(([domain, rules]) => {
    const row = document.createElement("div");
    row.className = "row";
    const info = document.createElement("div");
    const b = document.createElement("b");
    b.textContent = domain;
    const sm = document.createElement("small");
    sm.textContent = `${rules.length} hidden element rule(s)`;
    info.append(b, sm);

    const btn = document.createElement("button");
    btn.className = "btn";
    btn.textContent = "Restore";
    btn.addEventListener("click", async () => {
      await DB.clearHiddenRules(domain);
      try {
        const tab = await getActiveHttpTab();
        if (DB.normalizeDomain(new URL(tab.url).hostname) === domain) {
          await chrome.tabs.sendMessage(tab.id, { type: "FG_RESTORE" });
        }
      } catch {}
      await refreshAllViews();
      toast(`Restored ${domain}`);
    });
    row.append(info, btn);
    container.appendChild(row);
  });
}

async function renderBlocker() {
  const blocker = await DB.getBlocker();
  const locked = DB.isBlockerLocked(blocker);
  const statusEl = document.getElementById("blockerLockStatus");

  if (blockerUiTimer) {
    clearInterval(blockerUiTimer);
    blockerUiTimer = null;
  }

  if (statusEl) {
    statusEl.classList.toggle("locked", locked);
    if (locked) {
      const untilTime = new Date(blocker.blockUntil).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      const updateText = () => {
        const rem = Number(blocker.blockUntil) - Date.now();
        if (rem <= 0) {
          clearInterval(blockerUiTimer);
          blockerUiTimer = null;
          refreshAllViews().catch(() => {});
          return;
        }
        statusEl.textContent = `Locked until ${untilTime} · ${formatLockCountdown(rem)} remaining (cannot unlock early)`;
      };
      updateText();
      blockerUiTimer = setInterval(updateText, 1000);
    } else {
      statusEl.textContent = "Unlocked — choose a duration and lock sites.";
    }
  }
  syncLockButtonLabel(locked);

  document.querySelectorAll("[data-blocker]").forEach((btn) => {
    const key = btn.dataset.blocker;
    const active = key === "enabled" ? locked : Boolean(blocker.categories?.[key]);
    btn.classList.toggle("on", active);
  });

  const sitesEl = document.getElementById("sites");
  if (!sitesEl) return;
  sitesEl.innerHTML = "";
  if (!blocker.domains.length) {
    sitesEl.innerHTML = '<small style="color:#999">No custom blocked domains yet.</small>';
    return;
  }
  blocker.domains.forEach((d) => {
    const chip = document.createElement("span");
    chip.className = "chip";
    chip.textContent = d;
    if (!locked) {
      const btn = document.createElement("button");
      btn.textContent = "✕";
      btn.addEventListener("click", async () => {
        try {
          await DB.removeBlockedDomain(d);
          await refreshAllViews();
          await syncSettingsToBackend();
        } catch (e) {
          toast(e.message);
        }
      });
      chip.appendChild(btn);
    }
    sitesEl.appendChild(chip);
  });
}

async function renderSettingsAndToggles() {
  const settings = await DB.getSettings();
  document.querySelectorAll("[data-setting]").forEach((btn) => {
    const key = btn.dataset.setting;
    btn.classList.toggle("on", Boolean(settings[key]));
  });
  await renderSearchOnlyToggle();
}

async function renderActivity() {
  const container = document.getElementById("activityList");
  if (!container) return;
  const items = await DB.getActivity(25);
  container.innerHTML = "";
  if (!items.length) {
    container.innerHTML = '<div class="empty">No activity recorded yet.</div>';
    return;
  }
  const labels = {
    clean: "Cleaned page",
    auto_clean: "Auto-cleaned",
    pick_hide: "Manually hid element",
    restore: "Restored page",
    restore_all: "Restored all pages"
  };
  items.forEach((item) => {
    const row = document.createElement("div");
    row.className = "row";
    const left = document.createElement("div");
    const b = document.createElement("b");
    b.textContent = `${labels[item.event] || item.event} · ${item.domain}`;
    const sm = document.createElement("small");
    sm.textContent = `${item.count} element(s) · ${formatRelative(item.createdAt)}`;
    left.append(b, sm);

    const pill = document.createElement("span");
    pill.className = "pill " + (item.event === "clean" ? "good" : "");
    pill.textContent = item.category || item.event;
    row.append(left, pill);
    container.appendChild(row);
  });
}

document.getElementById("clearActivityBtn")?.addEventListener("click", async () => {
  await DB.clearActivity();
  await syncSettingsToBackend();
  await refreshAllViews();
  toast("Activity history cleared");
});

async function renderStatsAndAssistant() {
  const stats = await DB.getStatsSummary();

  document.getElementById("homePagesCleaned").textContent = String(stats.pagesCleanedCount);
  document.getElementById("homePagesSub").textContent =
    stats.pagesCleanedCount > 0 ? `Across ${stats.cleanedDomainsCount} site(s)` : "Scan a page to start";
  document.getElementById("homeHiddenCount").textContent = String(stats.distractionsHidden);
  document.getElementById("homeHiddenSites").textContent = `Across ${stats.cleanedDomainsCount} website(s)`;
  document.getElementById("homeTimeReclaimed").textContent = formatDuration(stats.timeReclaimedMin);
  document.getElementById("homeFocusScore").textContent = `${stats.focusScore}/100`;

  const totalProtectionRules =
    stats.counts.hiddenRuleDomains + stats.counts.whitelist + stats.counts.blockedDomains;
  const protectionPct = Math.min(100, stats.focusScore);
  document.getElementById("homeProtectionCount").innerHTML = `${totalProtectionRules} <small style="color:#999">rules</small>`;
  document.getElementById("homeGoalBar").style.width = `${protectionPct}%`;
  document.getElementById("homeProtectionSummary").textContent =
    `${stats.counts.hiddenRuleDomains} site hide rule(s) · ${stats.counts.whitelist} whitelisted · ${stats.counts.blockedDomains} blocked`;

  document.getElementById("sideGoalBar").style.width = `${protectionPct}%`;
  document.getElementById("sideGoalLabel").textContent = `Focus score · ${protectionPct}%`;

  const recentBox = document.getElementById("homeRecentCleanups");
  recentBox.innerHTML = "";
  if (!stats.recentCleanups.length) {
    recentBox.innerHTML = '<div class="empty">No cleanups recorded yet. Scan a webpage to start.</div>';
  } else {
    stats.recentCleanups.forEach((c) => {
      const row = document.createElement("div");
      row.className = "row";
      const left = document.createElement("div");
      const b = document.createElement("b");
      b.textContent = c.domain;
      const sm = document.createElement("small");
      sm.textContent = `${c.count} element(s) hidden · ${formatRelative(c.createdAt)}`;
      left.append(b, sm);
      const pill = document.createElement("span");
      pill.className = "pill good";
      pill.textContent = "Cleaned";
      row.append(left, pill);
      recentBox.appendChild(row);
    });
  }

  // Analytics
  document.getElementById("anPagesCleaned").textContent = String(stats.pagesCleanedCount);
  document.getElementById("anHiddenTotal").textContent = String(stats.distractionsHidden);
  document.getElementById("anTimeReclaimed").textContent = formatDuration(stats.timeReclaimedMin);
  document.getElementById("anSitesCleaned").textContent = String(stats.cleanedDomainsCount);
  document.getElementById("anGoalHeading").textContent = `Focus protection score · ${protectionPct}%`;
  document.getElementById("anGoalBar").style.width = `${protectionPct}%`;
  document.getElementById("anGoalSub").textContent = `${stats.distractionsHidden} distraction(s) hidden across ${stats.cleanedDomainsCount} site(s)`;

  // Firebase cloud summary in Settings
  const cloudSummary = document.getElementById("cloudSummary");
  if (cloudSummary) {
    const session = Auth.getSession();
    cloudSummary.textContent =
      `Signed in as ${session?.email || "Firebase user"} · Activity: ${stats.counts.activity} · Rule domains: ${stats.counts.hiddenRuleDomains} · Whitelist: ${stats.counts.whitelist} · Blocked: ${stats.counts.blockedDomains}`;
  }
}

const WEBSITE_URL = "https://focus-ai-lyart.vercel.app/";

document.querySelectorAll("[data-open-website]").forEach((btn) => {
  btn.addEventListener("click", () => {
    if (chrome?.tabs?.create) {
      chrome.tabs.create({ url: WEBSITE_URL });
    } else {
      window.open(WEBSITE_URL, "_blank", "noopener");
    }
  });
});

document.getElementById("syncNowBtn")?.addEventListener("click", async () => {
  await syncSettingsToBackend();
  toast("All workspace data synced to Firebase");
});

document.getElementById("logoutBtn")?.addEventListener("click", () => {
  Auth.logoutUser();
  appShell.style.display = "none";
  loginScreen.style.display = "grid";
  toast("Signed out");
});

async function refreshAllViews() {
  await Promise.all([
    updateCurrentTabBadge(),
    renderWhitelist(),
    renderExclusions(),
    renderSavedRules(),
    renderBlocker(),
    renderSiteTimers(),
    renderSettingsAndToggles(),
    renderActivity(),
    renderStatsAndAssistant()
  ]);
}

async function restoreSession() {
  await DB.init();
  const user = await Auth.restoreSession();
  if (user) {
    await enterWorkspace(user.email || "Firebase synced");
  }
}

restoreSession();
