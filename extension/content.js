// FocusGuard AI - Lightweight DOM scanner, picker, persistent rules, exclusions, whitelist, and blocker
(() => {
  const FG_VERSION = 7;
  if (window.__focusGuardVersion === FG_VERSION) return;
  window.__focusGuardVersion = FG_VERSION;

  const hiddenElements = new Map();
  const searchOnlyHidden = new Map();
  let nextId = 1;
  let observer = null;
  let mutationTimer = null;
  const pendingNodes = new Set();

  let liveMonitorEnabled = false;
  let searchOnlyEnabled = false;
  let activeSearchContainer = null;
  let hoverSelectionEnabled = false;
  let highlightedElement = null;

  let currentWhitelist = [];
  let currentExclusions = [];
  let currentHiddenRules = {};
  let currentBlocker = { enabled: false, categories: { social: false, entertainment: false }, domains: [] };
  let currentSiteTimers = [];
  let currentTimerUsage = { date: "", byTimerId: {} };

  const CATEGORY_DOMAINS = {
    social: ["facebook.com", "instagram.com", "x.com", "twitter.com", "tiktok.com", "reddit.com", "threads.net"],
    entertainment: ["youtube.com", "netflix.com", "twitch.tv", "hulu.com", "disneyplus.com", "primevideo.com"]
  };

  const CORE_STUDY_SELECTOR = "main, article, pre, code, blockquote, table, figure, video, audio";
  const AD_RE = /advert|advertisement|(^|[\s_-])ads?([\s_-]|$)|sponsor|sponsored|promoted/;
  const POPUP_RE = /popup|pop-up|modal|newsletter|subscribe-overlay|cookie-banner/;
  const STUDY_RESEARCH_RE = /\b(study|studying|research|paper|abstract|citation|citations|reference|references|bibliography|methodology|experiment|hypothesis|thesis|dissertation|journal|doi|arxiv|pubmed|scholar|lecture|course|tutorial|lesson|syllabus|chapter|notes|notebook|textbook|assignment|homework|exam|quiz|flashcard|theorem|proof|equation|formula|algorithm|documentation|docs|manual|api|code|programming|science|physics|chemistry|biology|math|mathematics|history|economics|analysis|dataset|definition|glossary|conclusion|results|findings|appendix|academic|university)\b/i;
  const DISTRACTING_RE = /shorts|reel|reels|meme|gossip|celebrity|prank|vlog|gaming|trailer|autoplay|trending|for-you|watch-next|social-feed|promo|upsell|paywall|clickbait|entertainment/i;
  const SUPPORTING_RE = /recommend|related|suggested|comment|sidebar|breadcrumb|footer|toc|table-of-contents|navigation/i;

  const overlay = document.createElement("div");
  overlay.id = "focusguard-hover-overlay";
  Object.assign(overlay.style, {
    position: "fixed",
    zIndex: "2147483647",
    pointerEvents: "none",
    border: "2px solid #7c5cff",
    background: "rgba(124,92,255,0.12)",
    display: "none"
  });

  const pickBanner = document.createElement("div");
  pickBanner.id = "focusguard-pick-banner";
  pickBanner.textContent = "FocusGuard Pick Mode: click an element to hide · press Esc to cancel";
  Object.assign(pickBanner.style, {
    position: "fixed",
    top: "12px",
    right: "12px",
    zIndex: "2147483647",
    pointerEvents: "none",
    padding: "8px 12px",
    borderRadius: "8px",
    background: "#111114",
    color: "#f7f7f8",
    border: "1px solid rgba(124,92,255,0.6)",
    fontFamily: "system-ui, sans-serif",
    fontSize: "12px",
    boxShadow: "0 8px 24px rgba(0,0,0,0.45)",
    display: "none"
  });

  const searchPill = document.createElement("button");
  searchPill.id = "focusguard-search-pill";
  searchPill.type = "button";
  searchPill.textContent = "Search Bar Only ON · Exit";
  Object.assign(searchPill.style, {
    position: "fixed",
    bottom: "16px",
    right: "16px",
    zIndex: "2147483647",
    padding: "9px 14px",
    borderRadius: "999px",
    background: "#111114",
    color: "#f7f7f8",
    border: "1px solid rgba(124,92,255,0.7)",
    fontFamily: "system-ui, sans-serif",
    fontSize: "12px",
    fontWeight: "600",
    cursor: "pointer",
    boxShadow: "0 8px 24px rgba(0,0,0,0.45)",
    display: "none"
  });
  searchPill.addEventListener("click", async () => {
    applySearchOnly(false);
    try {
      const data = await chrome.storage.local.get("fg_settings");
      await chrome.storage.local.set({
        fg_settings: { ...(data.fg_settings || {}), searchOnly: false }
      });
    } catch {}
  });

  function ensureUiRoots() {
    const root = document.documentElement || document.body;
    if (!root) return;
    if (!overlay.isConnected) root.appendChild(overlay);
    if (!pickBanner.isConnected) root.appendChild(pickBanner);
    if (!searchPill.isConnected) root.appendChild(searchPill);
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

  function getCurrentDomain() {
    return normalizeDomain(location.hostname);
  }

  function domainMatches(host, pattern) {
    const h = normalizeDomain(host);
    const p = normalizeDomain(pattern);
    return Boolean(h && p && (h === p || h.endsWith("." + p)));
  }

  function isWhitelisted() {
    const domain = getCurrentDomain();
    return currentWhitelist.some((d) => domainMatches(domain, d));
  }

  function isFocusGuardUi(el) {
    return (
      el === overlay ||
      el === pickBanner ||
      el === searchPill ||
      el.id === "focusguard-block-overlay" ||
      el.id === "focusguard-pause-overlay" ||
      el.id === "focusguard-timer-toast" ||
      Boolean(el.closest("#focusguard-hover-overlay, #focusguard-pick-banner, #focusguard-search-pill, #focusguard-block-overlay, #focusguard-pause-overlay, #focusguard-timer-toast"))
    );
  }

  function isProtectedRoot(el) {
    return el === document.documentElement || el === document.body;
  }

  function isExcluded(el) {
    if (!(el instanceof HTMLElement) || isProtectedRoot(el) || isFocusGuardUi(el)) return true;
    const text = (el.textContent || el.getAttribute("aria-label") || "").slice(0, 200).toLowerCase();
    const attrs = `${el.id || ""} ${typeof el.className === "string" ? el.className : ""} ${el.getAttribute("role") || ""}`.toLowerCase();

    for (const rule of currentExclusions) {
      if (!rule?.pattern) continue;
      if (rule.type === "keyword") {
        const kw = rule.pattern.toLowerCase();
        if (text.includes(kw) || attrs.includes(kw)) return true;
      } else {
        try {
          if (el.matches(rule.pattern)) return true;
        } catch {}
      }
    }
    return false;
  }

  function buildSelector(el) {
    if (!(el instanceof Element) || isProtectedRoot(el)) return "";
    if (el.id) {
      const byId = "#" + CSS.escape(el.id);
      try {
        if (document.querySelectorAll(byId).length === 1) return byId;
      } catch {}
    }

    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && !isProtectedRoot(cur) && parts.length < 8) {
      if (cur.id) {
        const byId = "#" + CSS.escape(cur.id);
        try {
          if (document.querySelectorAll(byId).length === 1) {
            parts.unshift(byId);
            break;
          }
        } catch {}
      }
      let seg = cur.tagName.toLowerCase();
      if (cur.parentElement) {
        const siblings = [...cur.parentElement.children].filter((c) => c.tagName === cur.tagName);
        if (siblings.length > 1) {
          seg += `:nth-of-type(${siblings.indexOf(cur) + 1})`;
        }
      }
      parts.unshift(seg);
      const candidate = parts.join(" > ");
      try {
        if (document.querySelectorAll(candidate).length === 1) return candidate;
      } catch {}
      cur = cur.parentElement;
    }

    const full = parts.join(" > ");
    try {
      return document.querySelectorAll(full).length === 1 ? full : "";
    } catch {
      return "";
    }
  }

  function getSearchProtectedSet() {
    const ancestors = new Set();
    const containers = [];
    for (const found of findAllSearchContainers()) {
      containers.push(found.container);
      let cur = found.container;
      while (cur && cur !== document.documentElement) {
        ancestors.add(cur);
        cur = getParentCrossingShadow(cur);
      }
    }
    return { containers, ancestors };
  }

  function isSearchProtected(el, protectedInfo = getSearchProtectedSet()) {
    if (!protectedInfo?.containers?.length) return false;
    if (protectedInfo.ancestors.has(el)) return true;
    const containerSet = new Set(protectedInfo.containers);
    let cur = el;
    while (cur && cur !== document.documentElement) {
      if (containerSet.has(cur)) return true;
      cur = getParentCrossingShadow(cur);
    }
    return false;
  }

  function classify(el, protectedSet = null) {
    if (!(el instanceof HTMLElement) || isProtectedRoot(el) || isFocusGuardUi(el)) return null;
    if (hiddenElements.has(el)) return null;

    const tag = el.tagName.toLowerCase();
    const rawText = (el.getAttribute("aria-label") || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 180);

    if (protectedSet && isSearchProtected(el, protectedSet)) {
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;
      return { category: "Study / Research", label: tag.toUpperCase() + " · Search bar", description: rawText || "Protected search bar" };
    }

    const attrs = [
      el.id,
      typeof el.className === "string" ? el.className : "",
      el.getAttribute("role"),
      el.getAttribute("aria-label"),
      el.getAttribute("data-testid"),
      el.getAttribute("title"),
      rawText
    ]
      .join(" ")
      .toLowerCase();

    let match = null;
    if (AD_RE.test(attrs)) {
      match = { category: "Distracting", label: "Advertisement", description: rawText || "Sponsored or ad region" };
    } else if (POPUP_RE.test(attrs)) {
      match = { category: "Distracting", label: "Popup / overlay", description: rawText || "Popup or overlay" };
    } else if (DISTRACTING_RE.test(attrs) && !STUDY_RESEARCH_RE.test(rawText)) {
      match = { category: "Distracting", label: "Off-topic distraction", description: rawText || "Non-study feed or distraction" };
    } else if (STUDY_RESEARCH_RE.test(attrs)) {
      match = { category: "Study / Research", label: tag.toUpperCase() + " · Study/Research", description: rawText || "Study or research content" };
    } else if (el.matches(CORE_STUDY_SELECTOR)) {
      match = { category: "Study / Research", label: tag.toUpperCase(), description: rawText || "Core study / reading content" };
    } else if (el.matches("h1, h2, h3") && el.closest("main, article")) {
      match = { category: "Study / Research", label: tag.toUpperCase(), description: rawText || "Section heading" };
    } else if (el.matches("aside, iframe, nav, [role='complementary'], [role='navigation']") || SUPPORTING_RE.test(attrs)) {
      match = { category: "Supporting", label: tag.toUpperCase() + " · Supporting", description: rawText || "Navigation or supporting section" };
    }

    if (!match) return null;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    return match;
  }

  function identify(el) {
    if (!el.dataset.focusguardElementId) {
      el.dataset.focusguardElementId = String(nextId++);
    }
    return el.dataset.focusguardElementId;
  }

  function scan(root = document, limit = 80) {
    const protectedSet = getSearchProtectedSet();
    const candidates = [];
    if (root instanceof Element) candidates.push(root);
    if (root.querySelectorAll) {
      candidates.push(...root.querySelectorAll("main, article, pre, blockquote, table, video, audio, nav, aside, iframe, [class], [id], [role], [aria-label], [data-testid]"));
    }

    const results = [];
    const seen = new Set();
    for (const el of candidates) {
      const classification = classify(el, protectedSet);
      if (!classification) continue;
      const id = identify(el);
      if (seen.has(id)) continue;
      seen.add(id);
      results.push({ id, ...classification });
      if (results.length >= limit) break;
    }
    return results;
  }

  function hideElement(el, { force = false, protectedSet = getSearchProtectedSet() } = {}) {
    if (!(el instanceof HTMLElement) || isProtectedRoot(el) || isFocusGuardUi(el)) return false;
    if (hiddenElements.has(el)) return false;
    if (isSearchProtected(el, protectedSet)) return false;
    if (!force && isExcluded(el)) return false;
    hiddenElements.set(el, {
      display: el.style.display,
      visibility: el.style.visibility
    });
    el.style.setProperty("display", "none", "important");
    return true;
  }

  function hideIds(ids) {
    let hidden = 0;
    const rules = [];
    const protectedSet = getSearchProtectedSet();
    for (const id of ids || []) {
      const el = document.querySelector(`[data-focusguard-element-id="${CSS.escape(String(id))}"]`);
      if (!el) continue;
      const info = classify(el, protectedSet);
      if (hideElement(el, { force: true, protectedSet })) {
        hidden++;
        const selector = buildSelector(el);
        if (selector) {
          rules.push({
            selector,
            label: info?.label || el.tagName,
            category: info?.category || "Manual"
          });
        }
      }
    }
    return { hidden, rules };
  }

  function restoreAll() {
    let restored = 0;
    for (const [el, original] of hiddenElements) {
      if (!el.isConnected) continue;
      el.style.display = original.display;
      el.style.visibility = original.visibility;
      restored++;
    }
    hiddenElements.clear();
    return restored;
  }

  function applySavedRules() {
    if (isWhitelisted()) return;
    const rules = currentHiddenRules[getCurrentDomain()] || [];
    if (!rules.length) return;
    const protectedSet = getSearchProtectedSet();
    for (const rule of rules) {
      if (!rule?.selector) continue;
      try {
        const matches = document.querySelectorAll(rule.selector);
        // Safety guard: ignore overly broad selectors that match many elements
        if (!matches.length || matches.length > 3) continue;
        matches.forEach((el) => hideElement(el, { protectedSet }));
      } catch {}
    }
  }

  function restoreSearchOnly() {
    for (const [el, prevDisplay] of searchOnlyHidden) {
      if (el.isConnected) el.style.display = prevDisplay;
    }
    searchOnlyHidden.clear();
    searchPill.style.display = "none";
  }

  function isSearchSuggestionNode(el) {
    if (!(el instanceof HTMLElement)) return false;
    if (el.matches('[role="listbox"], [role="menu"], .gstl_50, .sbdd_a, tp-yt-iron-dropdown, [data-testid*="typeahead"]')) {
      return true;
    }
    return Boolean(el.querySelector('[role="listbox"], [role="option"]'));
  }

  function getParentCrossingShadow(node) {
    if (!node) return null;
    if (node.parentElement) return node.parentElement;
    const root = node.getRootNode?.();
    if (root && root.host) return root.host;
    return null;
  }

  function isVisibleBox(el) {
    const rect = el.getBoundingClientRect();
    if (rect.width < 24 || rect.height < 12) return false;
    const style = getComputedStyle(el);
    return style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0";
  }

  function collectRoots(root = document, out = []) {
    out.push(root);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let node = walker.currentNode;
    while (node) {
      if (node.shadowRoot) collectRoots(node.shadowRoot, out);
      node = walker.nextNode();
    }
    return out;
  }

  function isSearchElement(el) {
    if (!(el instanceof HTMLElement) || isFocusGuardUi(el)) return false;
    if (el.tagName === "INPUT" && ["hidden", "submit", "button", "checkbox", "radio", "file"].includes(el.type)) {
      return false;
    }
    if (el.disabled) return false;
    if (el.type === "search") return true;

    const role = (el.getAttribute("role") || "").toLowerCase();
    if (role === "searchbox") return true;

    const attrText = [
      el.getAttribute("name"),
      el.id,
      typeof el.className === "string" ? el.className : "",
      el.getAttribute("aria-label"),
      el.getAttribute("placeholder"),
      el.getAttribute("title"),
      el.getAttribute("data-testid")
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();

    if (/\b(q|query|search_query)\b/.test(attrText) || /search/.test(attrText)) {
      return true;
    }

    let p = el;
    for (let i = 0; i < 4 && p; i++) {
      const pTag = (p.tagName || "").toLowerCase();
      const pRole = (p.getAttribute?.("role") || "").toLowerCase();
      const pMeta = `${p.id || ""} ${typeof p.className === "string" ? p.className : ""}`.toLowerCase();
      if (pRole === "search" || pTag === "yt-searchbox" || pTag === "ytd-searchbox" || /searchbox|search-bar|searchbar|search-form/.test(pMeta)) {
        return true;
      }
      p = getParentCrossingShadow(p);
    }
    return false;
  }

  function pickBestSearchContainer(input) {
    let cur = input;
    let fallbackForm = null;
    while (cur && !isProtectedRoot(cur)) {
      const tag = (cur.tagName || "").toLowerCase();
      const role = (cur.getAttribute?.("role") || "").toLowerCase();
      if (tag === "yt-searchbox" || tag === "ytd-searchbox" || role === "search") {
        const rect = cur.getBoundingClientRect();
        if (rect.height < window.innerHeight * 0.45) {
          return cur;
        }
      }
      if (!fallbackForm && tag === "form") {
        const rect = cur.getBoundingClientRect();
        const inputCount = cur.querySelectorAll("input, textarea").length;
        if (rect.height < window.innerHeight * 0.45 && inputCount <= 6) {
          fallbackForm = cur;
        }
      }
      cur = getParentCrossingShadow(cur);
    }
    if (fallbackForm) {
      const formParent = getParentCrossingShadow(fallbackForm);
      if (
        formParent &&
        !isProtectedRoot(formParent) &&
        formParent.children.length <= 4 &&
        formParent.querySelector('button[aria-label*="search" i], button[type="submit"]') &&
        formParent.getBoundingClientRect().height < window.innerHeight * 0.3
      ) {
        return formParent;
      }
      return fallbackForm;
    }

    const parent = getParentCrossingShadow(input);
    if (parent && !isProtectedRoot(parent) && parent.tagName !== "MAIN") {
      const rect = parent.getBoundingClientRect();
      if (rect.height < window.innerHeight * 0.35) {
        return parent;
      }
    }
    return input;
  }

  function findAllSearchContainers() {
    const roots = collectRoots(document);
    const inputSelector = 'input, textarea, [role="searchbox"], [role="combobox"], [contenteditable="true"]';
    const results = [];
    const seenContainers = new Set();

    for (const root of roots) {
      for (const el of root.querySelectorAll(inputSelector)) {
        if (!isSearchElement(el)) continue;
        if (!isVisibleBox(el)) continue;
        const container = pickBestSearchContainer(el);
        if (!seenContainers.has(container)) {
          seenContainers.add(container);
          results.push({ container, input: el });
        }
      }
    }

    if (results.length) return results;

    // Fallback for websites whose collapsed search bar is a button/trigger
    const triggerSelector = 'yt-searchbox, ytd-searchbox, [role="search"], button[aria-label*="search" i], [data-testid*="search" i]';
    for (const root of roots) {
      for (const el of root.querySelectorAll(triggerSelector)) {
        if (!(el instanceof HTMLElement) || isFocusGuardUi(el) || isProtectedRoot(el)) continue;
        if (!isVisibleBox(el)) continue;
        if (!seenContainers.has(el)) {
          seenContainers.add(el);
          results.push({ container: el, input: el });
        }
      }
    }
    return results;
  }

  function findSearchContainer() {
    return findAllSearchContainers()[0] || null;
  }

  function hideNonSearchSiblings(container) {
    const keepAncestors = new Set();
    let cur = container;
    while (cur && cur !== document.documentElement) {
      keepAncestors.add(cur);
      cur = getParentCrossingShadow(cur);
    }

    for (const ancestor of keepAncestors) {
      if (ancestor === container) continue;
      for (const child of ancestor.children) {
        if (!(child instanceof HTMLElement)) continue;
        if (keepAncestors.has(child) || child === container) continue;
        if (["SCRIPT", "STYLE", "LINK", "NOSCRIPT", "META"].includes(child.tagName)) continue;
        if (isFocusGuardUi(child) || isSearchSuggestionNode(child)) continue;
        if (!searchOnlyHidden.has(child)) {
          searchOnlyHidden.set(child, child.style.display);
        }
        child.style.setProperty("display", "none", "important");
      }
    }
  }

  function applySearchOnly(enabled, { incremental = false } = {}) {
    if (!enabled) {
      searchOnlyEnabled = false;
      activeSearchContainer = null;
      restoreSearchOnly();
      syncObserverState();
      return { enabled: false, found: true };
    }

    if (isWhitelisted()) {
      searchOnlyEnabled = false;
      activeSearchContainer = null;
      restoreSearchOnly();
      syncObserverState();
      return { enabled: false, found: false, whitelisted: true };
    }

    if (incremental && activeSearchContainer?.isConnected) {
      hideNonSearchSiblings(activeSearchContainer);
      return { enabled: true, found: true };
    }

    restoreSearchOnly();
    const found = findSearchContainer();
    if (!found) {
      searchOnlyEnabled = false;
      activeSearchContainer = null;
      syncObserverState();
      return { enabled: false, found: false };
    }

    ensureUiRoots();
    searchOnlyEnabled = true;
    activeSearchContainer = found.container;
    hideNonSearchSiblings(found.container);

    searchPill.style.display = "block";
    try { found.input.focus({ preventScroll: true }); } catch {}
    syncObserverState();
    return { enabled: true, found: true };
  }

  function flushPendingMutations() {
    mutationTimer = null;
    const nodes = [...pendingNodes];
    pendingNodes.clear();

    if (searchOnlyEnabled) {
      applySearchOnly(true, { incremental: true });
    }

    if (!isWhitelisted() && (currentHiddenRules[getCurrentDomain()] || []).length) {
      applySavedRules();
    }

    if (!liveMonitorEnabled || !nodes.length) return;
    const batch = [];
    const seen = new Set();
    for (const node of nodes.slice(0, 20)) {
      if (!node.isConnected) continue;
      for (const item of scan(node, 25)) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        batch.push(item);
        if (batch.length >= 40) break;
      }
      if (batch.length >= 40) break;
    }
    if (batch.length) {
      chrome.runtime.sendMessage({ type: "FG_DOM_CHANGED", elements: batch }).catch(() => {});
    }
  }

  function scheduleMutationWork(node) {
    if (!(node instanceof Element) || isFocusGuardUi(node)) return;
    pendingNodes.add(node);
    if (!mutationTimer) {
      mutationTimer = setTimeout(flushPendingMutations, 250);
    }
  }

  function syncObserverState() {
    const hasSavedRules = !isWhitelisted() && (currentHiddenRules[getCurrentDomain()] || []).length > 0;
    const shouldObserve = liveMonitorEnabled || hasSavedRules || searchOnlyEnabled;

    if (!shouldObserve) {
      observer?.disconnect();
      observer = null;
      if (mutationTimer) {
        clearTimeout(mutationTimer);
        mutationTimer = null;
      }
      pendingNodes.clear();
      return;
    }

    if (observer || !document.documentElement) return;
    observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          scheduleMutationWork(node);
        }
      }
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  function updateHighlight(el) {
    ensureUiRoots();
    if (!el || isProtectedRoot(el) || isFocusGuardUi(el)) {
      overlay.style.display = "none";
      highlightedElement = null;
      return;
    }
    const rect = el.getBoundingClientRect();
    highlightedElement = el;
    Object.assign(overlay.style, {
      display: "block",
      left: rect.left + "px",
      top: rect.top + "px",
      width: rect.width + "px",
      height: rect.height + "px"
    });
  }

  function stopPickMode() {
    hoverSelectionEnabled = false;
    overlay.style.display = "none";
    pickBanner.style.display = "none";
    highlightedElement = null;
  }

  let blockerInterval = null;
  let prevDocOverflow = "";
  let siteTimerInterval = null;
  let pauseCountdownInterval = null;
  let activePauseTimerId = null;
  const pauseDoneThisLoad = new Set();

  function todayKey() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  function formatRemainingMs(ms) {
    const totalSec = Math.max(0, Math.ceil(ms / 1000));
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    if (hrs > 0) return `${hrs}h ${String(mins).padStart(2, "0")}m ${String(secs).padStart(2, "0")}s`;
    return `${mins}m ${String(secs).padStart(2, "0")}s`;
  }

  function getMatchingActiveTimers() {
    const host = getCurrentDomain();
    if (!host || !Array.isArray(currentSiteTimers)) return [];
    const day = new Date().getDay();
    return currentSiteTimers.filter((t) => {
      const days = Array.isArray(t?.activeDays) ? t.activeDays : t?.days;
      return (
        t &&
        t.enabled !== false &&
        Array.isArray(days) &&
        days.includes(day) &&
        Array.isArray(t.domains) &&
        t.domains.some((d) => domainMatches(host, d))
      );
    });
  }

  function getEffectiveUsedSec(timer) {
    const today = todayKey();
    const fromUsage = currentTimerUsage?.date === today ? Number(currentTimerUsage.byTimerId?.[timer.id] || 0) : 0;
    const fromTimer = timer?.usageDate === today ? Number(timer.usedSeconds || 0) : 0;
    return Math.max(fromUsage, fromTimer);
  }

  function getExhaustedTimer() {
    for (const t of getMatchingActiveTimers()) {
      const limitSec = Math.max(60, Number(t.dailyLimitMinutes || t.limitMinutes || 15) * 60);
      if ((t.blocked && t.usageDate === todayKey()) || getEffectiveUsedSec(t) >= limitSec) return t;
    }
    return null;
  }

  function getMsUntilMidnight() {
    const now = new Date();
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 0);
    return Math.max(0, midnight.getTime() - now.getTime());
  }

  function formatClockHMS(ms) {
    const total = Math.max(0, Math.ceil(ms / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  function formatMinutesCompact(totalSec) {
    const s = Math.max(0, Math.round(totalSec));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    if (m >= 60) {
      const h = Math.floor(m / 60);
      const rm = m % 60;
      return rm ? `${h}h ${rm}m` : `${h}h`;
    }
    return rem && m < 10 ? `${m}m ${rem}s` : `${m}m`;
  }

  function shouldBlockCurrentSite() {
    if (getExhaustedTimer()) return true;
    if (!currentBlocker?.enabled) return false;
    const until = Number(currentBlocker.blockUntil || 0);
    if (!until || Date.now() >= until) return false;
    const host = getCurrentDomain();
    if (!host) return false;

    if ((currentBlocker.domains || []).some((d) => domainMatches(host, d))) return true;
    if (currentBlocker.categories?.social && CATEGORY_DOMAINS.social.some((d) => domainMatches(host, d))) return true;
    if (currentBlocker.categories?.entertainment && CATEGORY_DOMAINS.entertainment.some((d) => domainMatches(host, d))) return true;
    return false;
  }

  function stopBlockerLoop() {
    if (blockerInterval) {
      clearInterval(blockerInterval);
      blockerInterval = null;
    }
    if (document.documentElement && document.documentElement.dataset.fgScrollLocked === "1" && !document.getElementById("focusguard-pause-overlay")) {
      document.documentElement.style.overflow = prevDocOverflow;
      delete document.documentElement.dataset.fgScrollLocked;
    }
  }

  function lockDocScroll() {
    if (document.documentElement && document.documentElement.dataset.fgScrollLocked !== "1") {
      prevDocOverflow = document.documentElement.style.overflow;
      document.documentElement.dataset.fgScrollLocked = "1";
      document.documentElement.style.overflow = "hidden";
    }
  }

  function showTimerReminder(text) {
    const existing = document.getElementById("focusguard-timer-toast");
    existing?.remove();
    const pill = document.createElement("div");
    pill.id = "focusguard-timer-toast";
    pill.textContent = text;
    Object.assign(pill.style, {
      position: "fixed",
      top: "16px",
      right: "16px",
      zIndex: "2147483647",
      padding: "10px 16px",
      borderRadius: "10px",
      background: "#141418",
      color: "#f7f7f8",
      border: "1px solid rgba(59,130,246,0.65)",
      fontFamily: "Inter, system-ui, sans-serif",
      fontSize: "13px",
      fontWeight: "600",
      boxShadow: "0 12px 32px rgba(0,0,0,0.45)"
    });
    (document.documentElement || document.body).appendChild(pill);
    setTimeout(() => pill.remove(), 4500);
  }

  function makeLogoBadge() {
    const wrap = document.createElement("div");
    Object.assign(wrap.style, {
      display: "inline-flex",
      alignItems: "center",
      gap: "10px",
      marginBottom: "18px"
    });
    const icon = document.createElement("div");
    icon.textContent = "F";
    Object.assign(icon.style, {
      width: "34px",
      height: "34px",
      borderRadius: "10px",
      background: "linear-gradient(145deg, #ffffff, #a1a1aa)",
      color: "#09090b",
      display: "grid",
      placeItems: "center",
      fontWeight: "900",
      fontSize: "17px",
      boxShadow: "0 4px 18px rgba(255,255,255,0.18)"
    });
    const label = document.createElement("span");
    label.textContent = "FocusGuard AI";
    Object.assign(label.style, { fontSize: "14px", fontWeight: "700", letterSpacing: "0.3px", color: "#f4f4f5" });
    wrap.append(icon, label);
    return wrap;
  }

  function showPauseBeforeLaunch(timer) {
    if (document.getElementById("focusguard-pause-overlay")) return;
    activePauseTimerId = timer.id;
    chrome.runtime.sendMessage({ type: "FG_PAUSE_STATE", active: true }).catch(() => {});
    lockDocScroll();
    document.querySelectorAll("video, audio").forEach((m) => {
      try { if (!m.paused) m.pause(); } catch {}
    });

    const overlayEl = document.createElement("div");
    overlayEl.id = "focusguard-pause-overlay";
    Object.assign(overlayEl.style, {
      position: "fixed",
      inset: "0",
      zIndex: "2147483647",
      background: "radial-gradient(circle at top, #1b1829, #070709 72%)",
      color: "#f7f7f8",
      display: "grid",
      placeItems: "center",
      fontFamily: "Inter, system-ui, Segoe UI, sans-serif",
      padding: "24px",
      pointerEvents: "all"
    });

    const card = document.createElement("div");
    Object.assign(card.style, {
      width: "min(420px, 100%)",
      padding: "30px 26px",
      borderRadius: "22px",
      border: "1px solid rgba(124,92,255,0.35)",
      background: "linear-gradient(155deg, #17171c, #0c0c0f)",
      textAlign: "center",
      boxShadow: "0 24px 64px rgba(0,0,0,0.75)"
    });

    const logo = makeLogoBadge();

    const title = document.createElement("h2");
    title.textContent = "Take a breath. Are you opening this website intentionally?";
    Object.assign(title.style, { margin: "0 0 8px", fontSize: "19px", fontWeight: "700", lineHeight: "1.35" });

    const sub = document.createElement("p");
    sub.textContent = `Mindful pause for ${getCurrentDomain()}`;
    Object.assign(sub.style, { margin: "0 0 22px", fontSize: "13px", color: "#a1a1aa" });

    const ringWrap = document.createElement("div");
    Object.assign(ringWrap.style, { position: "relative", width: "152px", height: "152px", margin: "0 auto 18px", display: "grid", placeItems: "center" });

    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("viewBox", "0 0 120 120");
    svg.setAttribute("width", "152");
    svg.setAttribute("height", "152");
    svg.style.transform = "rotate(-90deg)";

    const radius = 50;
    const circumference = 2 * Math.PI * radius;

    const bgCircle = document.createElementNS(svgNS, "circle");
    bgCircle.setAttribute("cx", "60");
    bgCircle.setAttribute("cy", "60");
    bgCircle.setAttribute("r", String(radius));
    bgCircle.setAttribute("fill", "none");
    bgCircle.setAttribute("stroke", "rgba(255,255,255,0.1)");
    bgCircle.setAttribute("stroke-width", "8");

    const fgCircle = document.createElementNS(svgNS, "circle");
    fgCircle.setAttribute("cx", "60");
    fgCircle.setAttribute("cy", "60");
    fgCircle.setAttribute("r", String(radius));
    fgCircle.setAttribute("fill", "none");
    fgCircle.setAttribute("stroke", "#8b5cf6");
    fgCircle.setAttribute("stroke-width", "8");
    fgCircle.setAttribute("stroke-linecap", "round");
    fgCircle.setAttribute("stroke-dasharray", String(circumference));
    fgCircle.setAttribute("stroke-dashoffset", "0");
    fgCircle.style.transition = "stroke-dashoffset 0.9s linear";

    svg.append(bgCircle, fgCircle);

    const secLabel = document.createElement("div");
    Object.assign(secLabel.style, { position: "absolute", fontSize: "48px", fontWeight: "800", letterSpacing: "-1px" });
    secLabel.textContent = "10";

    ringWrap.append(svg, secLabel);

    const barTrack = document.createElement("div");
    Object.assign(barTrack.style, {
      width: "100%",
      height: "6px",
      borderRadius: "999px",
      background: "rgba(255,255,255,0.1)",
      overflow: "hidden",
      marginBottom: "20px"
    });
    const barFill = document.createElement("div");
    Object.assign(barFill.style, {
      width: "100%",
      height: "100%",
      background: "linear-gradient(90deg, #7c5cff, #ffffff)",
      transition: "width 0.9s linear"
    });
    barTrack.appendChild(barFill);

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.textContent = "Close tab";
    Object.assign(closeBtn.style, {
      width: "100%",
      padding: "12px 16px",
      borderRadius: "12px",
      border: "1px solid rgba(255,255,255,0.18)",
      background: "#ffffff12",
      color: "#ffffff",
      fontSize: "14px",
      fontWeight: "600",
      cursor: "pointer"
    });
    closeBtn.addEventListener("click", () => {
      if (pauseCountdownInterval) clearInterval(pauseCountdownInterval);
      chrome.runtime.sendMessage({ type: "FG_CLOSE_TAB" }).catch(() => {});
      try {
        if (history.length > 1) history.back();
        else location.href = "about:blank";
      } catch {}
    });

    card.append(logo, title, sub, ringWrap, barTrack, closeBtn);
    overlayEl.append(card);
    (document.documentElement || document.body).appendChild(overlayEl);

    let left = 10;
    if (pauseCountdownInterval) clearInterval(pauseCountdownInterval);
    pauseCountdownInterval = setInterval(() => {
      left--;
      if (left <= 0) {
        clearInterval(pauseCountdownInterval);
        pauseCountdownInterval = null;
        pauseDoneThisLoad.add(timer.id);
        activePauseTimerId = null;
        overlayEl.remove();
        stopBlockerLoop();
        chrome.runtime.sendMessage({ type: "FG_PAUSE_STATE", active: false }).catch(() => {});
        return;
      }
      secLabel.textContent = String(left);
      fgCircle.setAttribute("stroke-dashoffset", String(circumference * ((10 - left) / 10)));
      barFill.style.width = `${(left / 10) * 100}%`;
    }, 1000);
  }

  function syncSiteTimersRuntime() {
    const activeTimers = getMatchingActiveTimers();
    if (!activeTimers.length) {
      if (siteTimerInterval) {
        clearInterval(siteTimerInterval);
        siteTimerInterval = null;
      }
      if (pauseCountdownInterval) {
        clearInterval(pauseCountdownInterval);
        pauseCountdownInterval = null;
      }
      if (activePauseTimerId) {
        chrome.runtime.sendMessage({ type: "FG_PAUSE_STATE", active: false }).catch(() => {});
      }
      document.getElementById("focusguard-pause-overlay")?.remove();
      activePauseTimerId = null;
      stopBlockerLoop();
      return;
    }

    if (!shouldBlockCurrentSite()) {
      const pauseTimer = activeTimers.find(
        (t) => (t.mindfulPause ?? t.pauseBeforeLaunch) && !pauseDoneThisLoad.has(t.id)
      );
      if (pauseTimer && !activePauseTimerId) {
        showPauseBeforeLaunch(pauseTimer);
      } else if (!pauseTimer && activePauseTimerId) {
        if (pauseCountdownInterval) {
          clearInterval(pauseCountdownInterval);
          pauseCountdownInterval = null;
        }
        document.getElementById("focusguard-pause-overlay")?.remove();
        activePauseTimerId = null;
        stopBlockerLoop();
        chrome.runtime.sendMessage({ type: "FG_PAUSE_STATE", active: false }).catch(() => {});
      }
    }

    if (siteTimerInterval) return;
    siteTimerInterval = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      if (shouldBlockCurrentSite() || document.getElementById("focusguard-pause-overlay")) return;
      const matching = getMatchingActiveTimers();
      if (!matching.length) return;
      chrome.runtime.sendMessage({ type: "FG_TIMER_PING" }).catch(() => {});
    }, 2000);
  }

  function syncBlockerOverlay() {
    const existing = document.getElementById("focusguard-block-overlay");
    if (!shouldBlockCurrentSite()) {
      existing?.remove();
      stopBlockerLoop();
      return;
    }

    document.getElementById("focusguard-pause-overlay")?.remove();
    document.querySelectorAll("video, audio").forEach((m) => {
      try { if (!m.paused) m.pause(); } catch {}
    });
    lockDocScroll();

    const exhaustedTimer = getExhaustedTimer();
    const until = Number(currentBlocker.blockUntil || 0);
    const strictBlockerActive = Boolean(currentBlocker?.enabled && until && Date.now() < until);
    const untilText = new Date(until).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

    if (existing) {
      const countdownEl = existing.querySelector("#focusguard-block-countdown");
      if (countdownEl) {
        countdownEl.textContent = strictBlockerActive
          ? formatRemainingMs(until - Date.now())
          : formatClockHMS(getMsUntilMidnight());
        return;
      }
      existing.remove();
    }

    const shield = document.createElement("div");
    shield.id = "focusguard-block-overlay";
    Object.assign(shield.style, {
      position: "fixed",
      inset: "0",
      zIndex: "2147483647",
      background: strictBlockerActive
        ? "radial-gradient(circle at top, #1f1f24, #070708 70%)"
        : "radial-gradient(circle at top, #2a1216, #070708 70%)",
      color: "#f7f7f8",
      display: "grid",
      placeItems: "center",
      fontFamily: "Inter, system-ui, Segoe UI, sans-serif",
      padding: "24px",
      pointerEvents: "all"
    });

    const card = document.createElement("div");
    Object.assign(card.style, {
      width: "min(440px, 100%)",
      padding: "30px",
      borderRadius: "20px",
      border: "1px solid rgba(255,255,255,0.14)",
      background: "linear-gradient(155deg, #16161b, #0c0c0f)",
      textAlign: "center",
      boxShadow: "0 24px 64px rgba(0,0,0,0.75)"
    });

    const logo = makeLogoBadge();

    const badge = document.createElement("div");
    badge.textContent = strictBlockerActive ? "STRICT FOCUS LOCK" : "DAILY TIME LIMIT REACHED";
    Object.assign(badge.style, {
      display: "block",
      width: "fit-content",
      margin: "0 auto 12px",
      fontSize: "10px",
      fontWeight: "700",
      letterSpacing: "1.6px",
      color: strictBlockerActive ? "#c4b5fd" : "#fca5a5",
      border: strictBlockerActive ? "1px solid rgba(124,92,255,0.45)" : "1px solid rgba(248,113,113,0.45)",
      borderRadius: "999px",
      padding: "4px 10px"
    });

    const title = document.createElement("h2");
    title.textContent = strictBlockerActive ? "Website Blocked" : "You've reached your daily limit.";
    title.style.margin = "0 0 8px";
    title.style.fontSize = "22px";

    const copy = document.createElement("p");
    copy.textContent = strictBlockerActive
      ? `${getCurrentDomain()} is locked until ${untilText}. Access will resume automatically when the timer ends.`
      : `This website will be available again tomorrow.`;
    copy.style.color = "#a1a1aa";
    copy.style.fontSize = "14px";
    copy.style.lineHeight = "1.55";
    copy.style.margin = "0 0 18px";

    const resetBox = document.createElement("div");
    Object.assign(resetBox.style, {
      padding: "14px",
      borderRadius: "12px",
      background: "rgba(255,255,255,0.05)",
      border: "1px solid rgba(255,255,255,0.1)",
      marginBottom: "12px"
    });
    const resetCaption = document.createElement("div");
    resetCaption.textContent = strictBlockerActive ? "TIME REMAINING" : "NEXT RESET TIME (12:00 AM)";
    Object.assign(resetCaption.style, { fontSize: "10px", letterSpacing: "1.4px", color: "#9ca3af", marginBottom: "6px" });

    const countdown = document.createElement("div");
    countdown.id = "focusguard-block-countdown";
    countdown.textContent = strictBlockerActive
      ? formatRemainingMs(until - Date.now())
      : formatClockHMS(getMsUntilMidnight());
    Object.assign(countdown.style, { fontSize: "26px", fontWeight: "800", color: "#ffffff" });
    resetBox.append(resetCaption, countdown);

    card.append(logo, badge, title, copy, resetBox);

    if (!strictBlockerActive && exhaustedTimer) {
      const limitMin = Number(exhaustedTimer.dailyLimitMinutes || exhaustedTimer.limitMinutes || 15);
      const usedSec = getEffectiveUsedSec(exhaustedTimer);

      const metrics = document.createElement("div");
      Object.assign(metrics.style, {
        display: "grid",
        gridTemplateColumns: "1fr 1fr 1fr",
        gap: "8px",
        marginBottom: "14px"
      });
      const makeStat = (k, v) => {
        const box = document.createElement("div");
        Object.assign(box.style, {
          padding: "10px 8px",
          borderRadius: "10px",
          background: "rgba(255,255,255,0.04)",
          border: "1px solid rgba(255,255,255,0.08)"
        });
        const val = document.createElement("div");
        val.textContent = v;
        Object.assign(val.style, { fontSize: "13px", fontWeight: "700", color: "#fff" });
        const lbl = document.createElement("div");
        lbl.textContent = k;
        Object.assign(lbl.style, { fontSize: "10px", color: "#9ca3af", marginTop: "3px" });
        box.append(val, lbl);
        return box;
      };
      metrics.append(
        makeStat("WEBSITE", getCurrentDomain()),
        makeStat("USED", formatMinutesCompact(usedSec)),
        makeStat("LIMIT", formatMinutesCompact(limitMin * 60))
      );

      const fullBar = document.createElement("div");
      Object.assign(fullBar.style, {
        width: "100%",
        height: "6px",
        borderRadius: "999px",
        background: "linear-gradient(90deg, #ef4444, #8b5cf6)",
        marginBottom: "16px"
      });
      card.append(metrics, fullBar);
    }

    const closePageBtn = document.createElement("button");
    closePageBtn.type = "button";
    closePageBtn.textContent = "Close page";
    Object.assign(closePageBtn.style, {
      width: "100%",
      padding: "12px 16px",
      borderRadius: "10px",
      border: "1px solid rgba(255,255,255,0.18)",
      background: "#2563eb",
      color: "#ffffff",
      fontSize: "14px",
      fontWeight: "600",
      cursor: "pointer"
    });
    closePageBtn.addEventListener("click", () => {
      chrome.runtime.sendMessage({ type: "FG_CLOSE_TAB" }).catch(() => {});
      try {
        if (history.length > 1) history.back();
        else location.href = "about:blank";
      } catch {}
    });

    card.append(closePageBtn);
    shield.append(card);
    (document.documentElement || document.body).appendChild(shield);

    if (!blockerInterval) {
      blockerInterval = setInterval(syncBlockerOverlay, 1000);
    }
  }

  function applyDomDependentRules(nextSearchOnly) {
    applySavedRules();
    if (nextSearchOnly || searchOnlyEnabled) {
      applySearchOnly(nextSearchOnly);
    }
    syncObserverState();
  }

  async function loadStateFromStorage() {
    if (!chrome.storage?.local) return;
    try {
      const data = await chrome.storage.local.get([
        "fg_settings",
        "fg_whitelist",
        "fg_exclusions",
        "fg_hidden_rules",
        "fg_blocker",
        "fg_site_timers",
        "fg_timer_usage"
      ]);
      if (Array.isArray(data.fg_whitelist)) currentWhitelist = data.fg_whitelist;
      if (Array.isArray(data.fg_exclusions)) currentExclusions = data.fg_exclusions;
      if (data.fg_hidden_rules && typeof data.fg_hidden_rules === "object") currentHiddenRules = data.fg_hidden_rules;
      if (data.fg_blocker) currentBlocker = data.fg_blocker;
      if (Array.isArray(data.fg_site_timers)) currentSiteTimers = data.fg_site_timers;
      if (data.fg_timer_usage) currentTimerUsage = data.fg_timer_usage;
      const nextSearchOnly = Boolean(data.fg_settings?.searchOnly);

      syncSiteTimersRuntime();
      syncBlockerOverlay();
      if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", () => applyDomDependentRules(nextSearchOnly), { once: true });
      } else {
        applyDomDependentRules(nextSearchOnly);
      }
    } catch {}
  }

  if (chrome.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local") return;
      const onlyUsage = Object.keys(changes).length === 1 && Boolean(changes.fg_timer_usage);
      if (changes.fg_whitelist) currentWhitelist = changes.fg_whitelist.newValue || [];
      if (changes.fg_exclusions) currentExclusions = changes.fg_exclusions.newValue || [];
      if (changes.fg_hidden_rules) currentHiddenRules = changes.fg_hidden_rules.newValue || {};
      if (changes.fg_blocker) currentBlocker = changes.fg_blocker.newValue || currentBlocker;
      if (changes.fg_site_timers) {
        const oldMap = new Map((currentSiteTimers || []).map((t) => [t.id, t]));
        const nextTimers = changes.fg_site_timers.newValue || [];
        for (const t of nextTimers) {
          const prev = oldMap.get(t.id);
          if (!prev || (!prev.pauseBeforeLaunch && t.pauseBeforeLaunch) || (!prev.enabled && t.enabled)) {
            pauseDoneThisLoad.delete(t.id);
          }
        }
        currentSiteTimers = nextTimers;
      }
      if (changes.fg_timer_usage) currentTimerUsage = changes.fg_timer_usage.newValue || currentTimerUsage;
      if (changes.fg_settings) {
        const nextSearchOnly = Boolean(changes.fg_settings.newValue?.searchOnly);
        if (nextSearchOnly !== searchOnlyEnabled) {
          applySearchOnly(nextSearchOnly);
        }
      }
      syncSiteTimersRuntime();
      syncBlockerOverlay();
      if (!onlyUsage) {
        applySavedRules();
        syncObserverState();
      }
    });
  }

  document.addEventListener(
    "mousemove",
    (event) => {
      if (!hoverSelectionEnabled) return;
      const el = event.target;
      if (!(el instanceof HTMLElement) || isFocusGuardUi(el)) return;
      updateHighlight(el);
    },
    true
  );

  document.addEventListener(
    "click",
    (event) => {
      if (!hoverSelectionEnabled) return;
      const el = highlightedElement;
      if (!el || isFocusGuardUi(el) || isProtectedRoot(el)) return;

      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();

      identify(el);
      if (hideElement(el, { force: true })) {
        const selector = buildSelector(el);
        const info = classify(el);
        const rule = selector
          ? { selector, label: info?.label || el.tagName, category: info?.category || "Manual" }
          : null;
        overlay.style.display = "none";
        highlightedElement = null;
        chrome.runtime
          .sendMessage({
            type: "FG_ELEMENT_HIDDEN",
            domain: getCurrentDomain(),
            rule
          })
          .catch(() => {});
      }
    },
    true
  );

  function isOverlayBlockingInput() {
    return Boolean(
      document.getElementById("focusguard-pause-overlay") ||
      document.getElementById("focusguard-block-overlay")
    );
  }

  for (const evtName of ["keydown", "keypress", "keyup"]) {
    document.addEventListener(
      evtName,
      (event) => {
        if (evtName === "keydown" && hoverSelectionEnabled && event.key === "Escape") {
          stopPickMode();
        }
        if (isOverlayBlockingInput()) {
          event.preventDefault();
          event.stopPropagation();
          event.stopImmediatePropagation();
        }
      },
      true
    );
  }

  window.addEventListener(
    "scroll",
    () => {
      if (hoverSelectionEnabled && highlightedElement) {
        updateHighlight(highlightedElement);
      }
    },
    true
  );

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === "FG_SCAN") {
      liveMonitorEnabled = true;
      syncObserverState();
      sendResponse({ elements: scan(), whitelisted: isWhitelisted(), domain: getCurrentDomain() });
      return true;
    }
    if (message.type === "FG_HIDE") {
      const result = hideIds(message.ids);
      sendResponse({ ...result, domain: getCurrentDomain() });
      return true;
    }
    if (message.type === "FG_RESTORE") {
      stopPickMode();
      applySearchOnly(false);
      sendResponse({ restored: restoreAll(), domain: getCurrentDomain() });
      return true;
    }
    if (message.type === "FG_SEARCH_ONLY") {
      sendResponse(applySearchOnly(Boolean(message.enabled)));
      return true;
    }
    if (message.type === "FG_MONITOR_START") {
      liveMonitorEnabled = true;
      syncObserverState();
      sendResponse({ success: true });
      return true;
    }
    if (message.type === "FG_MONITOR_STOP") {
      liveMonitorEnabled = false;
      syncObserverState();
      sendResponse({ success: true });
      return true;
    }
    if (message.type === "FG_PICK_START") {
      ensureUiRoots();
      hoverSelectionEnabled = true;
      pickBanner.style.display = "block";
      sendResponse({ success: true });
      return true;
    }
    if (message.type === "FG_PICK_STOP") {
      stopPickMode();
      sendResponse({ success: true });
      return true;
    }
    if (message.type === "FG_SHOW_REMINDER" && message.text) {
      showTimerReminder(message.text);
      sendResponse({ ok: true });
      return true;
    }
    if (message.type === "FG_REFRESH_RULES") {
      loadStateFromStorage().then(() => sendResponse({ success: true, version: FG_VERSION }));
      return true;
    }
  });

  loadStateFromStorage();
})();
