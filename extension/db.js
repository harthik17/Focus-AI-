// FocusGuard AI - Local IndexedDB + chrome.storage.local database
(function (global) {
  const DB_NAME = "FocusGuardLocalDB";
  const DB_VERSION = 1;
  const STORES = ["kv", "tasks", "activity", "focusSessions", "exclusions"];

  const DEFAULT_SETTINGS = {
    autoClean: false,
    searchOnly: false,
    highConfidenceOnly: true,
    askOptional: true,
    watchDynamic: true,
    askPermissionBeforeScan: true,
    localFirstPrivacy: true,
    aiCloudAnalysis: false,
    focusNotifications: true,
    dailyGoalMinutes: 240
  };

  const DEFAULT_BLOCKER = {
    enabled: false,
    blockUntil: 0,
    durationMinutes: 60,
    categories: {
      social: false,
      entertainment: false
    },
    domains: []
  };

  const DEFAULT_EXCLUSIONS = [
    { id: "ex-default-1", pattern: "main, article, nav, header", type: "selector", createdAt: new Date().toISOString() },
    { id: "ex-default-2", pattern: "video, audio, form", type: "selector", createdAt: new Date().toISOString() }
  ];

  let dbPromise = null;

  function openDatabase() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === "undefined") {
        resolve(null);
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (event) => {
        const db = event.target.result;
        for (const name of STORES) {
          if (!db.objectStoreNames.contains(name)) {
            db.createObjectStore(name, { keyPath: name === "kv" ? "key" : "id" });
          }
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }).catch(() => null);
    return dbPromise;
  }

  async function idbGetAll(storeName) {
    const db = await openDatabase();
    if (!db) return null;
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readonly");
      const req = tx.objectStore(storeName).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    }).catch(() => null);
  }

  async function idbGet(storeName, key) {
    const db = await openDatabase();
    if (!db) return null;
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readonly");
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    }).catch(() => null);
  }

  async function idbPut(storeName, value) {
    const db = await openDatabase();
    if (!db) return;
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      tx.objectStore(storeName).put(value);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    }).catch(() => {});
  }

  async function idbDelete(storeName, key) {
    const db = await openDatabase();
    if (!db) return;
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      tx.objectStore(storeName).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    }).catch(() => {});
  }

  async function idbClear(storeName) {
    const db = await openDatabase();
    if (!db) return;
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      tx.objectStore(storeName).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    }).catch(() => {});
  }

  async function storageGet(keys) {
    if (typeof chrome !== "undefined" && chrome.storage?.local) {
      return chrome.storage.local.get(keys);
    }
    const out = {};
    const keyList = Array.isArray(keys) ? keys : [keys];
    for (const k of keyList) {
      try {
        const raw = global.localStorage?.getItem(k);
        if (raw) out[k] = JSON.parse(raw);
      } catch {}
    }
    return out;
  }

  async function storageSet(items) {
    if (typeof chrome !== "undefined" && chrome.storage?.local) {
      await chrome.storage.local.set(items);
      return;
    }
    for (const [k, v] of Object.entries(items)) {
      try {
        global.localStorage?.setItem(k, JSON.stringify(v));
      } catch {}
    }
  }

  function uuid() {
    if (global.crypto?.randomUUID) return global.crypto.randomUUID();
    return "fg-" + Date.now() + "-" + Math.random().toString(16).slice(2, 10);
  }

  function normalizeDomain(input) {
    return String(input || "")
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .replace(/^www\./, "")
      .split("/")[0]
      .split(":")[0];
  }

  async function getKV(key, storageKey, fallback) {
    const row = await idbGet("kv", key);
    if (row && row.value !== undefined) return row.value;
    const stored = await storageGet(storageKey);
    if (stored && stored[storageKey] !== undefined) {
      await idbPut("kv", { key, value: stored[storageKey] });
      return stored[storageKey];
    }
    return structuredClone(fallback);
  }

  async function setKV(key, storageKey, value) {
    await idbPut("kv", { key, value });
    await storageSet({ [storageKey]: value });
    return value;
  }

  const FocusGuardDB = {
    DEFAULT_SETTINGS,
    DEFAULT_BLOCKER,
    normalizeDomain,

    async init() {
      await openDatabase();
      const settings = await this.getSettings();
      const blocker = await this.getBlocker();
      const whitelist = await this.getWhitelist();
      const exclusions = await this.getExclusions();
      const hiddenRules = await this.getHiddenRules();
      const siteTimers = await this.getSiteTimers();
      const timerUsage = await this.getTimerUsage();
      await storageSet({
        fg_settings: settings,
        fg_blocker: blocker,
        fg_whitelist: whitelist,
        fg_exclusions: exclusions,
        fg_hidden_rules: hiddenRules,
        fg_site_timers: siteTimers,
        fg_timer_usage: timerUsage
      });
      return true;
    },

    // --- Settings ---
    async getSettings() {
      const saved = await getKV("settings", "fg_settings", DEFAULT_SETTINGS);
      return { ...DEFAULT_SETTINGS, ...saved };
    },
    async saveSettings(patch) {
      const current = await this.getSettings();
      const next = { ...current, ...patch };
      return setKV("settings", "fg_settings", next);
    },

    // --- Tasks ---
    async getTasks() {
      const rows = await idbGetAll("tasks");
      if (rows && rows.length) {
        return rows.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
      }
      const stored = await storageGet("fg_tasks");
      const list = Array.isArray(stored.fg_tasks) ? stored.fg_tasks : [];
      return list.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    },
    async addTask(title) {
      const clean = String(title || "").trim().slice(0, 180);
      if (!clean) throw new Error("Enter a task title.");
      const existing = await this.getTasks();
      const task = {
        id: uuid(),
        title: clean,
        completed: false,
        createdAt: new Date().toISOString()
      };
      await idbPut("tasks", task);
      await storageSet({ fg_tasks: [task, ...existing] });
      return task;
    },
    async updateTask(id, patch) {
      const tasks = await this.getTasks();
      const existing = tasks.find((t) => t.id === id);
      if (!existing) return null;
      const updated = { ...existing, ...patch };
      await idbPut("tasks", updated);
      const next = tasks.map((t) => (t.id === id ? updated : t));
      await storageSet({ fg_tasks: next });
      return updated;
    },
    async deleteTask(id) {
      await idbDelete("tasks", id);
      const tasks = (await this.getTasks()).filter((t) => t.id !== id);
      await storageSet({ fg_tasks: tasks });
      return true;
    },
    async replaceTasks(tasks) {
      await idbClear("tasks");
      for (const t of tasks || []) {
        await idbPut("tasks", t);
      }
      await storageSet({ fg_tasks: tasks || [] });
      return tasks || [];
    },

    // --- Activity ---
    async getActivity(limit = 200) {
      let rows = await idbGetAll("activity");
      if (!rows || !rows.length) {
        const stored = await storageGet("fg_activity");
        rows = Array.isArray(stored.fg_activity) ? stored.fg_activity : [];
      }
      return rows
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
        .slice(0, limit);
    },
    async addActivity(entry) {
      const existing = await this.getActivity(499);
      const item = {
        id: entry.id || uuid(),
        event: String(entry.event || "clean").slice(0, 40),
        domain: normalizeDomain(entry.domain) || "current-tab",
        count: Math.max(0, Number(entry.count) || 0),
        category: String(entry.category || "Mixed").slice(0, 40),
        durationMin: Math.max(0, Number(entry.durationMin) || 0),
        createdAt: entry.createdAt || new Date().toISOString()
      };
      await idbPut("activity", item);
      await storageSet({ fg_activity: [item, ...existing] });
      return item;
    },
    async clearActivity() {
      await idbClear("activity");
      await storageSet({ fg_activity: [] });
    },

    // --- Focus Sessions ---
    async getFocusSessions() {
      let rows = await idbGetAll("focusSessions");
      if (!rows || !rows.length) {
        const stored = await storageGet("fg_focus_sessions");
        rows = Array.isArray(stored.fg_focus_sessions) ? stored.fg_focus_sessions : [];
      }
      return rows.sort((a, b) => String(b.completedAt).localeCompare(String(a.completedAt)));
    },
    async addFocusSession(minutes, label = "Focus session") {
      const existing = await this.getFocusSessions();
      const mins = Math.max(1, Math.round(Number(minutes) || 0));
      const session = {
        id: uuid(),
        minutes: mins,
        label,
        completedAt: new Date().toISOString()
      };
      await idbPut("focusSessions", session);
      await storageSet({ fg_focus_sessions: [session, ...existing] });
      await this.addActivity({
        event: "focus_session",
        domain: "focusguard",
        count: mins,
        category: "Focus",
        durationMin: mins
      });
      return session;
    },

    // --- Persistent Hidden Element Rules (Step 13) ---
    async getHiddenRules(domain) {
      const all = await getKV("hiddenRules", "fg_hidden_rules", {});
      if (domain) {
        const d = normalizeDomain(domain);
        return Array.isArray(all[d]) ? all[d] : [];
      }
      return all;
    },
    async addHiddenRules(domain, rules) {
      const d = normalizeDomain(domain);
      if (!d || !Array.isArray(rules) || !rules.length) return [];
      const all = await this.getHiddenRules();
      const existing = Array.isArray(all[d]) ? all[d] : [];
      const bySelector = new Map(existing.map((r) => [r.selector, r]));
      for (const r of rules) {
        if (!r?.selector) continue;
        bySelector.set(r.selector, {
          selector: r.selector,
          label: r.label || "Hidden element",
          category: r.category || "Manual",
          createdAt: r.createdAt || new Date().toISOString()
        });
      }
      all[d] = [...bySelector.values()].slice(-100);
      await setKV("hiddenRules", "fg_hidden_rules", all);
      return all[d];
    },
    async clearHiddenRules(domain) {
      if (!domain) {
        await setKV("hiddenRules", "fg_hidden_rules", {});
        return {};
      }
      const d = normalizeDomain(domain);
      const all = await this.getHiddenRules();
      delete all[d];
      await setKV("hiddenRules", "fg_hidden_rules", all);
      return all;
    },

    // --- Domain Whitelist (Step 13) ---
    async getWhitelist() {
      const list = await getKV("whitelist", "fg_whitelist", []);
      return Array.isArray(list) ? list : [];
    },
    async addWhitelistDomain(domain) {
      const d = normalizeDomain(domain);
      if (!d) throw new Error("Enter a valid domain.");
      const list = await this.getWhitelist();
      if (!list.includes(d)) list.push(d);
      return setKV("whitelist", "fg_whitelist", list);
    },
    async removeWhitelistDomain(domain) {
      const d = normalizeDomain(domain);
      const list = (await this.getWhitelist()).filter((item) => item !== d);
      return setKV("whitelist", "fg_whitelist", list);
    },

    // --- Exclusion Rules (Step 13) ---
    async getExclusions() {
      let rows = await idbGetAll("exclusions");
      if (!rows || !rows.length) {
        const stored = await storageGet("fg_exclusions");
        if (Array.isArray(stored.fg_exclusions)) {
          rows = stored.fg_exclusions;
        } else {
          rows = structuredClone(DEFAULT_EXCLUSIONS);
          for (const item of rows) await idbPut("exclusions", item);
          await storageSet({ fg_exclusions: rows });
        }
      }
      return rows;
    },
    async addExclusion(pattern, type = "selector") {
      const clean = String(pattern || "").trim().slice(0, 140);
      if (!clean) throw new Error("Enter a CSS selector or keyword.");
      const existing = await this.getExclusions();
      const item = {
        id: uuid(),
        pattern: clean,
        type: type === "keyword" ? "keyword" : "selector",
        createdAt: new Date().toISOString()
      };
      await idbPut("exclusions", item);
      const next = [...existing, item];
      await storageSet({ fg_exclusions: next });
      return next;
    },
    async removeExclusion(id) {
      await idbDelete("exclusions", id);
      const all = (await this.getExclusions()).filter((e) => e.id !== id);
      await storageSet({ fg_exclusions: all });
      return all;
    },

    // --- Website Blocker ---
    isBlockerLocked(blocker) {
      return Boolean(blocker?.enabled && blocker?.blockUntil && Date.now() < Number(blocker.blockUntil));
    },
    async getBlocker() {
      const saved = await getKV("blocker", "fg_blocker", DEFAULT_BLOCKER);
      const merged = {
        ...DEFAULT_BLOCKER,
        ...saved,
        categories: { ...DEFAULT_BLOCKER.categories, ...(saved.categories || {}) },
        domains: Array.isArray(saved.domains) ? saved.domains : []
      };
      if (merged.enabled && (!merged.blockUntil || Date.now() >= Number(merged.blockUntil))) {
        merged.enabled = false;
        merged.blockUntil = 0;
        await setKV("blocker", "fg_blocker", merged);
      }
      return merged;
    },
    async saveBlocker(patch) {
      const current = await this.getBlocker();
      if (this.isBlockerLocked(current)) {
        if (patch.enabled === false) {
          throw new Error("Blocker is locked until the fixed time ends.");
        }
        if (patch.blockUntil !== undefined && Number(patch.blockUntil) < Number(current.blockUntil)) {
          throw new Error("Cannot shorten an active block timer.");
        }
        if (patch.categories) {
          for (const [k, v] of Object.entries(patch.categories)) {
            if (current.categories[k] && v === false) {
              throw new Error("Cannot turn off blocked categories while timer is active.");
            }
          }
        }
      }
      const next = {
        ...current,
        ...patch,
        categories: { ...current.categories, ...(patch.categories || {}) },
        domains: Array.isArray(patch.domains) ? patch.domains : current.domains
      };
      return setKV("blocker", "fg_blocker", next);
    },
    async addBlockedDomain(domain) {
      const d = normalizeDomain(domain);
      if (!d) throw new Error("Enter a website domain.");
      const current = await this.getBlocker();
      if (!current.domains.includes(d)) current.domains.push(d);
      return this.saveBlocker({ domains: current.domains });
    },
    async removeBlockedDomain(domain) {
      const d = normalizeDomain(domain);
      const current = await this.getBlocker();
      if (this.isBlockerLocked(current)) {
        throw new Error("Cannot remove blocked sites until the timer expires.");
      }
      return this.saveBlocker({
        domains: current.domains.filter((item) => item !== d)
      });
    },

    // --- Set Timer (Daily Site Timers & Mindful Pause) ---
    todayKey() {
      const d = new Date();
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    },
    async getSiteTimers() {
      const stored = await storageGet("fg_site_timers");
      if (Array.isArray(stored?.fg_site_timers)) {
        await idbPut("kv", { key: "siteTimers", value: stored.fg_site_timers });
        return stored.fg_site_timers;
      }
      const list = await getKV("siteTimers", "fg_site_timers", []);
      return Array.isArray(list) ? list : [];
    },
    isTimerBlockedToday(timer, usageByTimerId = {}) {
      if (!timer) return false;
      const today = this.todayKey();
      const limitSec = Math.max(60, Number(timer.limitMinutes || timer.dailyLimitMinutes || 15) * 60);
      const used = Math.max(
        timer.usageDate === today ? Number(timer.usedSeconds || 0) : 0,
        Number(usageByTimerId?.[timer.id] || 0)
      );
      return Boolean((timer.blocked && timer.usageDate === today) || used >= limitSec);
    },
    async saveSiteTimer(input) {
      const domains = String(input.domains || "")
        .split(/[,\s]+/)
        .map(normalizeDomain)
        .filter(Boolean);
      const uniqueDomains = [...new Set(domains)];
      if (!uniqueDomains.length) throw new Error("Enter at least one website domain.");

      const limitMinutes = Math.max(1, Math.min(1440, Math.round(Number(input.limitMinutes) || 0)));
      const days = Array.isArray(input.days) && input.days.length
        ? [...new Set(input.days.map(Number).filter((n) => n >= 0 && n <= 6))]
        : [0, 1, 2, 3, 4, 5, 6];

      const [timers, usage] = await Promise.all([this.getSiteTimers(), this.getTimerUsage()]);
      const existing = input.id ? timers.find((t) => t.id === input.id) : null;
      const today = this.todayKey();
      const usedToday = existing
        ? Math.max(existing.usageDate === today ? Number(existing.usedSeconds || 0) : 0, Number(usage.byTimerId?.[existing.id] || 0))
        : 0;

      if (existing && this.isTimerBlockedToday(existing, usage.byTimerId)) {
        throw new Error("This timer has reached today's limit and is locked until tomorrow.");
      }

      const timer = {
        id: input.id || uuid(),
        name: String(input.name || "").trim().slice(0, 60) || uniqueDomains[0],
        domains: uniqueDomains,
        days,
        activeDays: days,
        limitMinutes,
        dailyLimitMinutes: limitMinutes,
        pauseBeforeLaunch: input.pauseBeforeLaunch !== false,
        mindfulPause: input.pauseBeforeLaunch !== false,
        reminders: input.reminders !== false,
        enabled: existing ? existing.enabled : input.enabled !== false,
        usageDate: today,
        usedSeconds: usedToday,
        blocked: usedToday >= limitMinutes * 60,
        createdAt: existing?.createdAt || input.createdAt || new Date().toISOString()
      };

      const idx = timers.findIndex((t) => t.id === timer.id);
      if (idx >= 0) timers[idx] = timer;
      else timers.unshift(timer);
      await setKV("siteTimers", "fg_site_timers", timers);
      return timer;
    },
    async toggleSiteTimer(id) {
      const [timers, usage] = await Promise.all([this.getSiteTimers(), this.getTimerUsage()]);
      const target = timers.find((t) => t.id === id);
      if (target && target.enabled && this.isTimerBlockedToday(target, usage.byTimerId)) {
        throw new Error("Blocked timer cannot be disabled until tomorrow.");
      }
      const next = timers.map((t) => (t.id === id ? { ...t, enabled: !t.enabled } : t));
      return setKV("siteTimers", "fg_site_timers", next);
    },
    async updateSiteTimer(id, patch) {
      const [timers, usage] = await Promise.all([this.getSiteTimers(), this.getTimerUsage()]);
      const target = timers.find((t) => t.id === id);
      if (target && this.isTimerBlockedToday(target, usage.byTimerId)) {
        throw new Error("Blocked timer is locked until tomorrow.");
      }
      const next = timers.map((t) => {
        if (t.id !== id) return t;
        const merged = { ...t, ...patch };
        if (patch.pauseBeforeLaunch !== undefined) merged.mindfulPause = patch.pauseBeforeLaunch;
        return merged;
      });
      return setKV("siteTimers", "fg_site_timers", next);
    },
    async deleteSiteTimer(id) {
      const [timers, usage] = await Promise.all([this.getSiteTimers(), this.getTimerUsage()]);
      const target = timers.find((t) => t.id === id);
      if (target && this.isTimerBlockedToday(target, usage.byTimerId)) {
        throw new Error("Blocked timer cannot be deleted until tomorrow.");
      }
      const next = timers.filter((t) => t.id !== id);
      return setKV("siteTimers", "fg_site_timers", next);
    },
    async getTimerUsage() {
      const today = this.todayKey();
      const stored = await storageGet("fg_timer_usage");
      const fromStorage = stored?.fg_timer_usage;
      if (fromStorage && fromStorage.date === today) {
        await idbPut("kv", { key: "timerUsage", value: fromStorage });
        return { date: today, byTimerId: fromStorage.byTimerId || {} };
      }
      const row = await idbGet("kv", "timerUsage");
      if (row?.value?.date === today) {
        await storageSet({ fg_timer_usage: row.value });
        return { date: today, byTimerId: row.value.byTimerId || {} };
      }
      const fresh = { date: today, byTimerId: {} };
      await setKV("timerUsage", "fg_timer_usage", fresh);
      return fresh;
    },

    // --- Computed Analytics & Insights ---
    async getStatsSummary() {
      const [activity, sessions, tasks, hiddenRules, whitelist, exclusions, blocker, settings] =
        await Promise.all([
          this.getActivity(500),
          this.getFocusSessions(),
          this.getTasks(),
          this.getHiddenRules(),
          this.getWhitelist(),
          this.getExclusions(),
          this.getBlocker(),
          this.getSettings()
        ]);

      const now = new Date();
      const todayKey = now.toISOString().slice(0, 10);
      const weekAgo = new Date(now.getTime() - 7 * 86400000);

      let focusMinutesToday = 0;
      let focusMinutesWeek = 0;
      const daySet = new Set();
      const hourCounts = new Map();

      for (const s of sessions) {
        const dt = new Date(s.completedAt);
        const day = s.completedAt.slice(0, 10);
        daySet.add(day);
        if (day === todayKey) focusMinutesToday += s.minutes;
        if (dt >= weekAgo) focusMinutesWeek += s.minutes;
        const h = dt.getHours();
        hourCounts.set(h, (hourCounts.get(h) || 0) + s.minutes);
      }

      const cleanEvents = activity.filter((a) =>
        ["clean", "auto_clean", "pick_hide"].includes(a.event)
      );
      const distractionsHidden = cleanEvents.reduce((sum, a) => sum + (a.count || 0), 0);
      const cleanedDomains = new Set(cleanEvents.map((a) => a.domain).filter(Boolean));
      const timeReclaimedMin = Math.round(distractionsHidden * 1.5);

      const categoryCounts = new Map();
      const domainCounts = new Map();
      for (const a of cleanEvents) {
        const cat = a.category || "Distracting";
        categoryCounts.set(cat, (categoryCounts.get(cat) || 0) + (a.count || 1));
        if (a.domain) {
          domainCounts.set(a.domain, (domainCounts.get(a.domain) || 0) + (a.count || 1));
        }
      }

      const topCategoryEntry = [...categoryCounts.entries()].sort((a, b) => b[1] - a[1])[0];
      const topDomainEntry = [...domainCounts.entries()].sort((a, b) => b[1] - a[1])[0];
      const peakHourEntry = [...hourCounts.entries()].sort((a, b) => b[1] - a[1])[0];

      const completedTasks = tasks.filter((t) => t.completed).length;
      const goalPct = Math.min(
        100,
        Math.round((focusMinutesToday / Math.max(1, settings.dailyGoalMinutes || 240)) * 100)
      );
      const weeklyGoalPct = Math.min(100, Math.round((focusMinutesWeek / 1200) * 100));
      const focusScore = Math.min(
        100,
        Math.max(
          20,
          Math.round(
            40 +
              Math.min(30, focusMinutesToday * 0.25) +
              Math.min(15, distractionsHidden * 0.5) +
              Math.min(15, completedTasks * 5)
          )
        )
      );

      return {
        focusMinutesToday,
        focusMinutesWeek,
        distractionsHidden,
        cleanedDomainsCount: cleanedDomains.size,
        pagesCleanedCount: cleanEvents.length,
        timeReclaimedMin,
        focusScore,
        goalPct,
        weeklyGoalPct,
        streakDays: daySet.size,
        recentCleanups: cleanEvents.slice(0, 5),
        topCategory: topCategoryEntry
          ? { name: topCategoryEntry[0], pct: Math.round((topCategoryEntry[1] / Math.max(1, distractionsHidden)) * 100) }
          : { name: "No cleanups yet", pct: 0 },
        topDomain: topDomainEntry ? topDomainEntry[0] : "No sites cleaned yet",
        peakHour: peakHourEntry !== undefined ? peakHourEntry[0] : null,
        counts: {
          tasks: tasks.length,
          completedTasks,
          activity: activity.length,
          focusSessions: sessions.length,
          hiddenRuleDomains: Object.keys(hiddenRules).length,
          whitelist: whitelist.length,
          exclusions: exclusions.length,
          blockedDomains: blocker.domains.length
        }
      };
    },

    async exportAll() {
      const [settings, tasks, activity, focusSessions, hiddenRules, whitelist, exclusions, blocker, siteTimers, timerUsage] =
        await Promise.all([
          this.getSettings(),
          this.getTasks(),
          this.getActivity(500),
          this.getFocusSessions(),
          this.getHiddenRules(),
          this.getWhitelist(),
          this.getExclusions(),
          this.getBlocker(),
          this.getSiteTimers(),
          this.getTimerUsage()
        ]);
      return {
        exportedAt: new Date().toISOString(),
        settings,
        tasks,
        activity,
        focusSessions,
        hiddenRules,
        whitelist,
        exclusions,
        blocker,
        siteTimers,
        timerUsage
      };
    },

    async resetAll() {
      for (const name of STORES) await idbClear(name);
      const keys = [
        "fg_settings",
        "fg_tasks",
        "fg_activity",
        "fg_focus_sessions",
        "fg_hidden_rules",
        "fg_whitelist",
        "fg_exclusions",
        "fg_blocker",
        "fg_site_timers",
        "fg_timer_usage",
        "fg_timer_runtime"
      ];
      if (typeof chrome !== "undefined" && chrome.storage?.local) {
        await chrome.storage.local.remove(keys);
      } else {
        for (const k of keys) {
          try { global.localStorage?.removeItem(k); } catch {}
        }
      }
      await this.init();
    }
  };

  global.FocusGuardDB = FocusGuardDB;
})(typeof window !== "undefined" ? window : globalThis);
