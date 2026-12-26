// ==UserScript==
// @name         推特离线自动翻译（千问4零报错版）
// @namespace    com.ant.twittersafaritranslate
// @version      1.0.0
// @description  专为 Safari 推特打造的离线防报错自动翻译：优先调用本机 oMLX 千问 4 本地模型，Google 翻译自动兜底，忽略虚拟滚动回收节点，永不弹窗报错。
// @match        https://x.com/*
// @match        https://*.x.com/*
// @match        https://twitter.com/*
// @match        https://*.twitter.com/*
// @run-at       document-idle
// @grant        GM.xmlHttpRequest
// @connect      127.0.0.1
// @connect      localhost
// @connect      translate.googleapis.com
// @connect      translate.google.com
// ==/UserScript==

(() => {
  "use strict";

  if (window.__twitterOfflineTranslatorLoaded) return;
  window.__twitterOfflineTranslatorLoaded = true;

  const CACHE_STORAGE_KEY = "txz_tr_cache_v1";
  const ENABLED_STORAGE_KEY = "txz_tr_enabled_v1";
  const MAX_MEM_CACHE = 3000;
  const MAX_DISK_CACHE = 1000;
  const BATCH_MAX_ITEMS = 8;
  const PROMPT_PREFIX =
    "专业网页翻译引擎：将每行编号外文译为自然流畅的简体中文，严格按 0|译文 逐行输出。常见人名、地名、国家名译为通行中文（如 Elon Musk→埃隆·马斯克），仅保留网址、@用户名、代码和数字；禁止截断或漏行，不输出解释。";

  const EXCLUDED_TAGS = new Set([
    "SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "INPUT", "SELECT", "OPTION",
    "CODE", "PRE", "KBD", "SAMP", "SVG", "MATH", "CANVAS", "AUDIO", "VIDEO", "IFRAME"
  ]);

  const CJK_RE = /[\u4e00-\u9fff]/g;
  const FOREIGN_RE = /[A-Za-z\u00c0-\u024f\u0400-\u04ff\u0600-\u06ff\u0e00-\u0e7f\u3040-\u30ff\uac00-\ud7af]/g;
  const NON_LATIN_FOREIGN_RE = /[\u0400-\u04ff\u0600-\u06ff\u0e00-\u0e7f\u3040-\u30ff\uac00-\ud7af]/;

  const memCache = new Map();
  let diskSaveTimer = null;

  function loadDiskCache() {
    try {
      const raw = localStorage.getItem(CACHE_STORAGE_KEY);
      if (!raw) return;
      const obj = JSON.parse(raw);
      if (obj && typeof obj === "object") {
        for (const [k, v] of Object.entries(obj)) {
          if (typeof v === "string" && v && v !== k) {
            memCache.set(k, v);
          }
        }
      }
    } catch (_) {}
  }

  function scheduleSaveDiskCache() {
    if (diskSaveTimer) return;
    diskSaveTimer = setTimeout(() => {
      diskSaveTimer = null;
      try {
        const entries = [];
        for (const [k, v] of memCache.entries()) {
          if (v && v !== k) entries.push([k, v]);
        }
        const slice = entries.slice(-MAX_DISK_CACHE);
        localStorage.setItem(CACHE_STORAGE_KEY, JSON.stringify(Object.fromEntries(slice)));
      } catch (_) {}
    }, 800);
  }

  function getCached(key) {
    if (!memCache.has(key)) return undefined;
    const val = memCache.get(key);
    memCache.delete(key);
    memCache.set(key, val);
    return val;
  }

  function setCached(key, val, persist = true) {
    if (!key || !val) return;
    if (memCache.has(key)) {
      memCache.delete(key);
    } else if (memCache.size >= MAX_MEM_CACHE) {
      const oldest = memCache.keys().next().value;
      memCache.delete(oldest);
    }
    memCache.set(key, val);
    if (persist && val !== key) {
      scheduleSaveDiskCache();
    }
  }

  loadDiskCache();

  function gmRequest(details) {
    return new Promise((resolve, reject) => {
      const reqFn =
        (typeof GM !== "undefined" && typeof GM.xmlHttpRequest === "function" && GM.xmlHttpRequest) ||
        (typeof GM_xmlhttpRequest === "function" && GM_xmlhttpRequest);
      if (reqFn) {
        reqFn({
          timeout: details.timeout || 15000,
          ...details,
          onload: (res) => resolve(res),
          onerror: (err) => reject(err || new Error("GM network error")),
          ontimeout: () => reject(new Error("GM timeout"))
        });
        return;
      }
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), details.timeout || 15000);
      fetch(details.url, {
        method: details.method || "GET",
        headers: details.headers || {},
        body: details.data,
        signal: ctrl.signal
      })
        .then(async (resp) => {
          clearTimeout(timer);
          const text = await resp.text();
          resolve({ status: resp.status, responseText: text });
        })
        .catch((err) => {
          clearTimeout(timer);
          reject(err);
        });
    });
  }

  let cachedModelId = null;
  let lastModelProbeAt = 0;
  let qwenQueue = Promise.resolve();
  let lastEngineLabel = "千问4离线";

  function runQueued(fn) {
    const next = qwenQueue.then(fn, fn);
    qwenQueue = next.catch(() => {});
    return next;
  }

  function pickQwenModel(ids) {
    const chat = ids.filter((id) => id && !/embed|rerank|whisper|tts/i.test(id));
    const pool = chat.length ? chat : ids;
    return (
      pool.find((id) => /qwen4.*fast/i.test(id)) ||
      pool.find((id) => /qwen4/i.test(id)) ||
      pool[0] ||
      null
    );
  }

  async function discoverLocalQwen() {
    const now = Date.now();
    if (cachedModelId && now - lastModelProbeAt < 60000) {
      return cachedModelId;
    }
    try {
      const res = await gmRequest({
        method: "GET",
        url: "http://127.0.0.1:8000/v1/models",
        timeout: 2000
      });
      if (res.status >= 200 && res.status < 300) {
        const json = JSON.parse(res.responseText || "{}");
        const ids = (json.data || []).map((m) => m.id).filter(Boolean);
        const chosen = pickQwenModel(ids);
        if (chosen) {
          cachedModelId = chosen;
          lastModelProbeAt = now;
          return chosen;
        }
      }
    } catch (_) {}
    cachedModelId = null;
    return null;
  }

  async function translateWithQwen(batch) {
    return runQueued(async () => {
      const modelId = await discoverLocalQwen();
      if (!modelId) return null;

      const numberedInput = batch.map((t, i) => `${i}|${t}`).join("\n");
      const payload = {
        model: modelId,
        temperature: 0.1,
        max_tokens: Math.min(2048, Math.max(256, Math.ceil(numberedInput.length * 1.9))),
        stream: false,
        enable_thinking: false,
        reasoning_effort: "none",
        chat_template_kwargs: { enable_thinking: false },
        messages: [
          { role: "system", content: PROMPT_PREFIX },
          { role: "user", content: numberedInput }
        ]
      };

      const res = await gmRequest({
        method: "POST",
        url: "http://127.0.0.1:8000/v1/chat/completions",
        headers: { "Content-Type": "application/json" },
        data: JSON.stringify(payload),
        timeout: 20000
      });
      if (res.status < 200 || res.status >= 300) {
        lastModelProbeAt = 0;
        return null;
      }

      const data = JSON.parse(res.responseText || "{}");
      let content = data?.choices?.[0]?.message?.content || "";
      const thinkEnd = content.indexOf("</think>");
      if (thinkEnd !== -1) {
        content = content.slice(thinkEnd + 8);
      }

      const out = new Array(batch.length).fill(null);
      let matched = 0;
      let lastIdx = -1;
      for (const rawLine of content.split("\n")) {
        const line = rawLine.trim();
        if (!line || line.startsWith("```") || line.startsWith("用户") || line.startsWith("翻译如下")) {
          continue;
        }
        const bar = line.indexOf("|");
        if (bar > 0) {
          const idxStr = line.slice(0, bar).trim();
          if (/^\d+$/.test(idxStr)) {
            const idx = Number.parseInt(idxStr, 10);
            const val = line.slice(bar + 1).trim();
            if (idx >= 0 && idx < batch.length) {
              lastIdx = idx;
              const cleanVal = /^\d+\|/.test(batch[idx]) ? val : val.replace(/^(?:\d+\|)+/, "").trim();
              if (cleanVal) {
                out[idx] = cleanVal;
                matched++;
              }
              continue;
            }
          }
        }
        if (lastIdx >= 0 && lastIdx < batch.length) {
          out[lastIdx] = out[lastIdx] ? `${out[lastIdx]} ${line}` : line;
        }
      }

      if (matched === 0) return null;
      lastEngineLabel = "千问4离线";
      updatePillUI();
      return out;
    });
  }

  async function fetchGoogle(joined, host, client = "at", usePost = false) {
    const dj = client === "at" ? "&dj=1" : "";
    const base = `https://${host}/translate_a/single?client=${client}&sl=auto&tl=zh-CN&dt=t${dj}`;
    const res = await gmRequest(
      usePost
        ? {
            method: "POST",
            url: base,
            headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
            data: "q=" + encodeURIComponent(joined),
            timeout: 8000
          }
        : {
            method: "GET",
            url: `${base}&q=${encodeURIComponent(joined)}`,
            timeout: 8000
          }
    );
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`HTTP ${res.status}`);
    }
    const data = JSON.parse(res.responseText || "{}");
    if (Array.isArray(data?.sentences)) {
      return data.sentences.map((s) => s?.trans || "").join("");
    }
    const segs = Array.isArray(data?.[0]) ? data[0] : [];
    return segs.map((p) => (Array.isArray(p) ? p[0] || "" : "")).join("");
  }

  async function translateWithGoogle(batch) {
    if (!batch.length) return [];
    const joined = batch.join("\n");
    const preferPost = joined.length > 900;
    let full = "";
    try {
      full = await fetchGoogle(joined, "translate.googleapis.com", "at", preferPost);
    } catch (_) {
      try {
        full = await fetchGoogle(joined, "translate.google.com", "at", preferPost);
      } catch (_) {
        full = await fetchGoogle(joined, "translate.googleapis.com", "gtx", false);
      }
    }
    const lines = full.split("\n");
    if (lines.length === batch.length) {
      lastEngineLabel = "云端兜底";
      updatePillUI();
      return lines.map((l, i) => l.trim() || batch[i]);
    }
    if (batch.length === 1) {
      lastEngineLabel = "云端兜底";
      updatePillUI();
      return [full.replace(/\r?\n/g, " ").trim() || batch[0]];
    }
    const mid = Math.floor(batch.length / 2);
    const [left, right] = await Promise.all([
      translateWithGoogle(batch.slice(0, mid)),
      translateWithGoogle(batch.slice(mid))
    ]);
    return [...left, ...right];
  }

  async function translateBatch(texts) {
    const clean = texts.map((t) => String(t || "").replace(/\r?\n+/g, " ").trim());
    const results = new Array(clean.length);
    const missingIdxs = [];
    const missingTexts = [];

    for (let i = 0; i < clean.length; i++) {
      const s = clean[i];
      if (!s) {
        results[i] = "";
        continue;
      }
      const cached = getCached(s);
      if (cached !== undefined) {
        results[i] = cached;
      } else {
        missingIdxs.push(i);
        missingTexts.push(s);
      }
    }

    if (missingTexts.length > 0) {
      let translated = null;
      try {
        translated = await translateWithQwen(missingTexts);
      } catch (_) {
        translated = null;
      }

      if (!translated) {
        try {
          translated = await translateWithGoogle(missingTexts);
        } catch (_) {
          translated = missingTexts.slice();
        }
      }

      for (let j = 0; j < missingIdxs.length; j++) {
        const idx = missingIdxs[j];
        const orig = missingTexts[j];
        const val = (translated[j] || orig).trim();
        results[idx] = val;
        if (val && val !== orig) {
          setCached(orig, val, true);
        }
      }
    }
    return results;
  }

  const nodeState = new WeakMap();
  const placeholderState = new WeakMap();
  const trackedNodes = new Set();
  const trackedPlaceholders = new Set();
  const pendingSet = new Set();
  const pendingPlaceholders = new Set();

  let isActive = (() => {
    try {
      return localStorage.getItem(ENABLED_STORAGE_KEY) !== "0";
    } catch (_) {
      return true;
    }
  })();

  let isApplying = false;
  let isFlushing = false;
  let flushScheduled = false;
  let lastUrl = location.href;
  let observer = null;
  let rescanTimer = null;

  function isExcludedElement(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    if (el.id === "txz-tr-pill" || el.closest("#txz-tr-pill, #txz-stage")) return true;
    if (EXCLUDED_TAGS.has(el.tagName)) return true;
    if (el.closest('[contenteditable="true"], [contenteditable=""]')) return true;
    if (el.closest('[data-testid="User-Name"], [data-testid="app-text-transition-container"]')) {
      return true;
    }
    return false;
  }

  function isInTranslateWindow(node) {
    const el = node.parentElement;
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return false;
    return rect.bottom >= -350 && rect.top <= window.innerHeight + 900;
  }

  function viewportDistance(node) {
    const el = node.parentElement;
    if (!el) return 99999;
    const rect = el.getBoundingClientRect();
    if (rect.top >= 0 && rect.top <= window.innerHeight) return rect.top;
    if (rect.bottom > 0 && rect.top < 0) return Math.abs(rect.top) * 0.25;
    return Math.abs(rect.top) + 1000;
  }

  function needsTranslationSingle(rawText) {
    const s = String(rawText || "").trim();
    if (s.length < 2) return false;
    if (/^https?:\/\/\S+$/i.test(s)) return false;
    if (/^@[\w.]+$/.test(s)) return false;
    if (/^#[\w\u4e00-\u9fff]+$/.test(s) && s.length <= 4) return false;
    if (/^\d{1,2}:\d{2}(:\d{2})?(\s?[AP]M)?$/i.test(s)) return false;
    if (/^[\d\s.,:%+\-–—/·•|()\[\]KMkmBbhms$€£¥]+$/.test(s)) return false;

    const cjkMatches = s.match(CJK_RE);
    const foreignMatches = s.match(FOREIGN_RE);
    const cjk = cjkMatches ? cjkMatches.length : 0;
    const foreign = foreignMatches ? foreignMatches.length : 0;

    if (foreign < 2) return false;

    const hasNonLatinForeign = NON_LATIN_FOREIGN_RE.test(s);
    if (!hasNonLatinForeign) {
      if (s.length <= 3 && /^[A-Z0-9.+_-]+$/.test(s)) return false;
      if (/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(s)) return false;
    }

    if (cjk >= 2) {
      const hasLongForeignPhrase = /[A-Za-z]{2,}(?:\s+[A-Za-z]{2,}){2,}/.test(s);
      if (cjk >= foreign * 0.4 && !hasLongForeignPhrase && !hasNonLatinForeign) {
        return false;
      }
    }

    return true;
  }

  function needsTranslation(rawText) {
    const str = String(rawText || "");
    if (!str.includes("\n")) return needsTranslationSingle(str);
    return str.split(/\r?\n+/).some((line) => needsTranslationSingle(line));
  }

  function enqueueNode(node) {
    if (!isActive || !node || !node.isConnected) return;
    const parent = node.parentElement;
    if (!parent || isExcludedElement(parent)) return;

    const currentVal = node.nodeValue;
    const rec = nodeState.get(node);
    if (rec) {
      if (currentVal === rec.translated) return;
      if (currentVal === rec.orig && rec.translated) {
        isApplying = true;
        try {
          node.nodeValue = rec.translated;
        } finally {
          isApplying = false;
        }
        return;
      }
      nodeState.delete(node);
    }

    if (!needsTranslation(currentVal)) return;
    if (!isInTranslateWindow(node)) return;
    pendingSet.add(node);
    scheduleFlush();
  }

  function enqueuePlaceholder(el) {
    if (!isActive || !el || !el.isConnected) return;
    if (el.closest('[translate="no"], .notranslate, #txz-tr-pill')) return;
    const ph = el.getAttribute("placeholder");
    if (!ph) return;
    const rec = placeholderState.get(el);
    if (rec && (ph === rec.translated || ph === rec.orig)) return;
    if (!needsTranslation(ph)) return;
    pendingPlaceholders.add(el);
    scheduleFlush();
  }

  function scanRoot(root) {
    if (!isActive || !root) return;
    if (root.nodeType === Node.TEXT_NODE) {
      enqueueNode(root);
      return;
    }
    if (root.nodeType !== Node.ELEMENT_NODE && root !== document.body) return;
    if (root.nodeType === Node.ELEMENT_NODE && isExcludedElement(root)) {
      if ((root.tagName === "INPUT" || root.tagName === "TEXTAREA") && root.hasAttribute("placeholder")) {
        enqueuePlaceholder(root);
      }
      return;
    }

    if (root.querySelectorAll) {
      for (const inp of root.querySelectorAll("input[placeholder], textarea[placeholder]")) {
        enqueuePlaceholder(inp);
      }
    }

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        const p = n.parentElement;
        if (!p || isExcludedElement(p)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    let n;
    while ((n = walker.nextNode())) {
      enqueueNode(n);
    }
  }

  function scheduleFlush(delayMs = 40) {
    if (flushScheduled) return;
    flushScheduled = true;
    setTimeout(() => {
      flushScheduled = false;
      flushPending();
    }, delayMs);
  }

  async function flushPending() {
    if (!isActive || isFlushing || (pendingSet.size === 0 && pendingPlaceholders.size === 0)) return;
    isFlushing = true;
    try {
      while (isActive && (pendingSet.size > 0 || pendingPlaceholders.size > 0)) {
        const all = [];
        for (const n of pendingSet) {
          if (!n.isConnected || !isInTranslateWindow(n)) {
            pendingSet.delete(n);
            continue;
          }
          all.push(n);
        }

        const phList = [];
        for (const el of pendingPlaceholders) {
          if (!el.isConnected) {
            pendingPlaceholders.delete(el);
            continue;
          }
          phList.push(el);
        }

        if (all.length === 0 && phList.length === 0) break;

        all.sort((a, b) => viewportDistance(a) - viewportDistance(b));
        const batchNodes = all.slice(0, BATCH_MAX_ITEMS);
        for (const n of batchNodes) pendingSet.delete(n);

        const entries = [];
        for (const n of batchNodes) {
          const val = n.nodeValue;
          if (!needsTranslation(val)) continue;
          const lead = val.match(/^\s*/)[0];
          const trail = val.match(/\s*$/)[0];
          const core = val.trim();
          entries.push({ kind: "text", node: n, orig: val, lead, core, trail });
        }

        const room = Math.max(0, BATCH_MAX_ITEMS - entries.length);
        const batchPh = phList.slice(0, room);
        for (const el of batchPh) {
          pendingPlaceholders.delete(el);
          const ph = el.getAttribute("placeholder") || "";
          if (needsTranslation(ph)) {
            entries.push({ kind: "placeholder", el, orig: ph, core: ph.trim() });
          }
        }

        if (entries.length === 0) continue;

        const bigIdx = entries.findIndex(
          (e) => e.kind === "text" && (e.core.match(/\r?\n+/g) || []).length >= 6
        );
        if (bigIdx !== -1) {
          for (let k = 0; k < entries.length; k++) {
            if (k === bigIdx) continue;
            const other = entries[k];
            if (other.kind === "text" && other.node.isConnected) pendingSet.add(other.node);
            if (other.kind === "placeholder" && other.el.isConnected) pendingPlaceholders.add(other.el);
          }
          const big = entries[bigIdx];
          const parts = big.orig.split(/(\r?\n+)/);
          const transLineIndices = [];
          for (let p = 0; p < parts.length; p += 2) {
            if (needsTranslationSingle(parts[p])) transLineIndices.push(p);
          }
          for (let offset = 0; offset < transLineIndices.length; offset += BATCH_MAX_ITEMS) {
            if (!isActive || !big.node.isConnected) break;
            const sliceIdxs = transLineIndices.slice(offset, offset + BATCH_MAX_ITEMS);
            const sliceTexts = sliceIdxs.map((idx) => parts[idx].trim());
            const outPart = await translateBatch(sliceTexts);
            if (!isActive || !big.node.isConnected) break;
            if (big.node.nodeValue !== parts.join("")) break;
            for (let j = 0; j < sliceIdxs.length; j++) {
              const pIdx = sliceIdxs[j];
              const origSeg = parts[pIdx];
              const leadSeg = origSeg.match(/^\s*/)[0];
              const trailSeg = origSeg.match(/\s*$/)[0];
              const tr = (outPart[j] || origSeg.trim()).trim();
              if (tr) parts[pIdx] = leadSeg + tr + trailSeg;
            }
            const nextVal = parts.join("");
            isApplying = true;
            try {
              nodeState.set(big.node, { orig: big.orig, translated: nextVal });
              trackedNodes.add(big.node);
              big.node.nodeValue = nextVal;
            } finally {
              isApplying = false;
            }
          }
          continue;
        }

        const translations = await translateBatch(entries.map((e) => e.core));
        if (!isActive) break;

        isApplying = true;
        try {
          for (let i = 0; i < entries.length; i++) {
            const entry = entries[i];
            const transCore = (translations[i] || entry.core).trim();
            if (entry.kind === "text") {
              if (!entry.node.isConnected || entry.node.nodeValue !== entry.orig) continue;
              if (!transCore || transCore === entry.core) {
                nodeState.set(entry.node, { orig: entry.orig, translated: entry.orig });
                continue;
              }
              const nextVal = entry.lead + transCore + entry.trail;
              nodeState.set(entry.node, { orig: entry.orig, translated: nextVal });
              trackedNodes.add(entry.node);
              entry.node.nodeValue = nextVal;
            } else if (entry.kind === "placeholder") {
              if (!entry.el.isConnected) continue;
              if (!transCore || transCore === entry.core) {
                placeholderState.set(entry.el, { orig: entry.orig, translated: entry.orig });
                continue;
              }
              placeholderState.set(entry.el, { orig: entry.orig, translated: transCore });
              trackedPlaceholders.add(entry.el);
              entry.el.setAttribute("placeholder", transCore);
            }
          }
        } finally {
          isApplying = false;
        }
      }
    } catch (_) {
      // 虚拟滚动销毁节点或网络波动一律静默兜底，绝不报错弹窗
    } finally {
      isFlushing = false;
      if (isActive && (pendingSet.size > 0 || pendingPlaceholders.size > 0)) {
        scheduleFlush(60);
      }
    }
  }

  function restoreOriginals() {
    pendingSet.clear();
    pendingPlaceholders.clear();
    isApplying = true;
    try {
      for (const node of trackedNodes) {
        if (!node.isConnected) {
          trackedNodes.delete(node);
          continue;
        }
        const rec = nodeState.get(node);
        if (rec && node.nodeValue === rec.translated) {
          node.nodeValue = rec.orig;
        }
      }
      for (const el of trackedPlaceholders) {
        if (!el.isConnected) {
          trackedPlaceholders.delete(el);
          continue;
        }
        const rec = placeholderState.get(el);
        if (rec && el.getAttribute("placeholder") === rec.translated) {
          el.setAttribute("placeholder", rec.orig);
        }
      }
    } finally {
      isApplying = false;
    }
  }

  function startObserver() {
    if (observer || !document.body) return;
    observer = new MutationObserver((mutations) => {
      if (!isActive || isApplying) return;
      for (const m of mutations) {
        if (m.type === "characterData") {
          enqueueNode(m.target);
        } else if (m.type === "childList") {
          for (const added of m.addedNodes) {
            scanRoot(added);
          }
        }
      }
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true
    });
  }

  function scheduleRescan(delayMs = 180) {
    if (!isActive) return;
    clearTimeout(rescanTimer);
    rescanTimer = setTimeout(() => {
      if (isActive && document.body) {
        scanRoot(document.body);
      }
    }, delayMs);
  }

  function activate() {
    isActive = true;
    try { localStorage.setItem(ENABLED_STORAGE_KEY, "1"); } catch (_) {}
    startObserver();
    if (document.body) scanRoot(document.body);
    updatePillUI();
  }

  function deactivate() {
    isActive = false;
    try { localStorage.setItem(ENABLED_STORAGE_KEY, "0"); } catch (_) {}
    restoreOriginals();
    updatePillUI();
  }

  let pillEl = null;
  function ensurePillUI() {
    if (pillEl && pillEl.isConnected) return pillEl;
    if (!document.body) return null;
    pillEl = document.createElement("button");
    pillEl.id = "txz-tr-pill";
    pillEl.type = "button";
    Object.assign(pillEl.style, {
      position: "fixed",
      left: "14px",
      bottom: "14px",
      zIndex: "2147483640",
      height: "28px",
      padding: "0 11px",
      borderRadius: "999px",
      border: "1px solid rgba(255,255,255,0.16)",
      background: "rgba(18,22,28,0.78)",
      backdropFilter: "blur(14px)",
      WebkitBackdropFilter: "blur(14px)",
      color: "#f5f7fa",
      fontSize: "12px",
      fontWeight: "600",
      fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif',
      cursor: "pointer",
      boxShadow: "0 6px 20px rgba(0,0,0,0.28)",
      opacity: "0.78",
      transition: "opacity 0.16s ease, transform 0.16s ease"
    });
    pillEl.addEventListener("mouseenter", () => { pillEl.style.opacity = "1"; });
    pillEl.addEventListener("mouseleave", () => { pillEl.style.opacity = "0.78"; });
    pillEl.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (isActive) deactivate();
      else activate();
    });
    document.body.appendChild(pillEl);
    updatePillUI();
    return pillEl;
  }

  function updatePillUI() {
    if (!pillEl) return;
    if (isActive) {
      pillEl.textContent = `译 · ${lastEngineLabel}`;
      pillEl.title = "点击切换回原文（当前使用本机千问4零报错翻译）";
      pillEl.style.borderColor = "rgba(110,231,183,0.45)";
    } else {
      pillEl.textContent = "原文";
      pillEl.title = "点击开启推特离线自动翻译";
      pillEl.style.borderColor = "rgba(255,255,255,0.16)";
    }
  }

  function checkUrlChange() {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      pendingSet.clear();
      pendingPlaceholders.clear();
      if (isActive) {
        setTimeout(() => scheduleRescan(50), 150);
        setTimeout(() => scheduleRescan(50), 700);
        setTimeout(() => scheduleRescan(50), 1600);
      }
    }
  }

  window.addEventListener("popstate", checkUrlChange);
  window.addEventListener("hashchange", checkUrlChange);
  setInterval(checkUrlChange, 350);
  setInterval(() => {
    if (isActive && document.body && !isFlushing) {
      scanRoot(document.body);
    }
  }, 1100);

  let lastScrollAt = 0;
  window.addEventListener("scroll", () => {
    if (!isActive) return;
    const now = performance.now();
    if (now - lastScrollAt >= 150) {
      lastScrollAt = now;
      if (document.body && !isFlushing) scanRoot(document.body);
    }
    scheduleRescan(120);
  }, { passive: true });

  function init() {
    ensurePillUI();
    if (isActive) {
      activate();
      setTimeout(() => scheduleRescan(80), 700);
      setTimeout(() => scheduleRescan(80), 1800);
    }
  }

  if (document.body) {
    init();
  } else {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  }
})();
