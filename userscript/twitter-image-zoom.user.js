// ==UserScript==
// @name         推特滚轮看图
// @namespace    com.ant.twitterimagezoom
// @version      1.0.1
// @description  刷推特时用鼠标滚轮丝滑放大缩小图片，支持拖拽平移、双击还原与自动加载原图。
// @match        https://x.com/*
// @match        https://*.x.com/*
// @match        https://twitter.com/*
// @match        https://*.twitter.com/*
// @match        https://pbs.twimg.com/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(() => {
  "use strict";

  const STYLE_ID = "txz-userscript-style";
  if (!document.getElementById(STYLE_ID)) {
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `/* 推特滚轮看图 - 悬浮缩放舞台与极简磨砂 HUD 样式 */

#txz-stage {
  position: fixed;
  inset: 0;
  z-index: 2147483647;
  background: rgba(8, 10, 14, 0.72);
  -webkit-backdrop-filter: blur(8px);
  backdrop-filter: blur(8px);
  overflow: hidden;
  user-select: none;
  -webkit-user-select: none;
  touch-action: none;
  opacity: 0;
  transition: opacity 0.14s cubic-bezier(0.2, 0.8, 0.2, 1);
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Helvetica Neue", sans-serif;
}

#txz-stage.txz-open {
  opacity: 1;
}

#txz-stage-img {
  position: fixed;
  top: 0;
  left: 0;
  transform-origin: 0 0;
  will-change: transform;
  cursor: grab;
  max-width: none !important;
  max-height: none !important;
  min-width: 0 !important;
  min-height: 0 !important;
  margin: 0 !important;
  padding: 0 !important;
  border: 0 !important;
  border-radius: 6px;
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.52), 0 0 0 1px rgba(255, 255, 255, 0.08);
  pointer-events: auto;
  -webkit-user-drag: none;
  user-drag: none;
}

#txz-stage-img.txz-dragging {
  cursor: grabbing;
}

#txz-stage-img.txz-smooth {
  transition: transform 0.18s cubic-bezier(0.2, 0.8, 0.2, 1);
}

#txz-hud {
  position: fixed;
  left: 50%;
  bottom: 24px;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 5px 8px;
  border-radius: 999px;
  background: rgba(20, 22, 27, 0.82);
  -webkit-backdrop-filter: blur(20px) saturate(160%);
  backdrop-filter: blur(20px) saturate(160%);
  border: 1px solid rgba(255, 255, 255, 0.14);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.42);
  color: #f5f6f8;
  font-size: 12px;
  font-weight: 500;
  letter-spacing: 0.01em;
  z-index: 2147483647;
  opacity: 0.96;
  transition: opacity 0.25s ease, transform 0.2s ease;
}

#txz-hud.txz-idle {
  opacity: 0.34;
}

#txz-hud:hover {
  opacity: 1 !important;
}

.txz-btn {
  appearance: none;
  -webkit-appearance: none;
  border: 0;
  background: transparent;
  color: rgba(245, 246, 248, 0.9);
  height: 26px;
  min-width: 26px;
  padding: 0 8px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background-color 0.12s ease, color 0.12s ease;
}

.txz-btn:hover {
  background: rgba(255, 255, 255, 0.14);
  color: #ffffff;
}

.txz-btn:active {
  background: rgba(255, 255, 255, 0.22);
}

.txz-pct {
  min-width: 48px;
  text-align: center;
  font-variant-numeric: tabular-nums;
  color: #ffffff;
  font-weight: 600;
  padding: 0 6px;
  cursor: pointer;
}

.txz-sep {
  width: 1px;
  height: 14px;
  background: rgba(255, 255, 255, 0.14);
  margin: 0 3px;
}

.txz-badge {
  font-size: 11px;
  color: rgba(255, 255, 255, 0.6);
  padding: 0 6px;
  white-space: nowrap;
}

.txz-badge.txz-orig-ready {
  color: #6ee7b7;
}
`;
    (document.head || document.documentElement).appendChild(style);
  }

  const api = globalThis.browser || globalThis.chrome;
  const DEFAULT_SETTINGS = {
    enabled: true,
    directFeedZoom: false,
    invertWheel: false,
    loadOrig: true,
    sensitivity: 1.0,
  };

  let settings = { ...DEFAULT_SETTINGS };

  function loadSettings() {
    try {
      if (!api || !api.storage || !api.storage.local) return;
      const res = api.storage.local.get(DEFAULT_SETTINGS, (items) => {
        if (items) settings = { ...DEFAULT_SETTINGS, ...items };
      });
      if (res && typeof res.then === "function") {
        res.then((items) => {
          if (items) settings = { ...DEFAULT_SETTINGS, ...items };
        }).catch(() => {});
      }
      if (api.storage.onChanged) {
        api.storage.onChanged.addListener((changes, area) => {
          if (area && area !== "local") return;
          for (const key of Object.keys(changes)) {
            if (key in DEFAULT_SETTINGS) {
              settings[key] = changes[key].newValue;
            }
          }
        });
      }
    } catch (_) {}
  }

  loadSettings();

  const MIN_SCALE = 0.35;
  const MAX_SCALE = 8.0;

  const state = {
    active: false,
    stage: null,
    img: null,
    hud: null,
    pctEl: null,
    origBadge: null,
    sourceEl: null,
    prevVisibility: "",
    baseRect: null,
    srcUrl: "",
    origRequested: false,
    origLoaded: false,
    scale: 1,
    tx: 0,
    ty: 0,
    dragging: false,
    dragMoved: false,
    dragStartX: 0,
    dragStartY: 0,
    dragOriginTx: 0,
    dragOriginTy: 0,
    idleTimer: null,
    closeTimer: null,
  };

  function clamp(val, min, max) {
    return Math.min(max, Math.max(min, val));
  }

  function extractBgUrl(el) {
    if (!el) return "";
    const style = el.style && el.style.backgroundImage
      ? el.style.backgroundImage
      : getComputedStyle(el).backgroundImage;
    if (!style || style === "none") return "";
    const m = style.match(/url\(["']?(.*?)["']?\)/i);
    return m ? m[1] : "";
  }

  function isPbsDirectPage() {
    return location.hostname === "pbs.twimg.com";
  }

  function isLightboxContext() {
    if (isPbsDirectPage()) return true;
    if (/\/(photo\/\d+|header_photo)(\/|$|\?)/.test(location.pathname)) {
      return true;
    }
    return Boolean(
      document.querySelector(
        'div[aria-modal="true"][role="dialog"], div[data-testid="swipe-to-dismiss"]'
      )
    );
  }

  function isInsideReplySidebar(target) {
    if (!(target instanceof Element)) return false;
    // 在点开大图页面时，右侧推文与评论栏位于 article / primaryColumn 内且不在图片容器中
    const inPhoto = target.closest(
      '[data-testid="tweetPhoto"], [data-testid="swipe-to-dismiss"]'
    );
    if (inPhoto && !target.closest("article")) {
      return false;
    }
    if (target.closest("article") && isLightboxContext()) {
      // 评论区的头像/配图如果在右侧栏里，不拦截右侧栏的正常滚动（除非显式按住 Option）
      const modal = target.closest('div[aria-modal="true"]');
      if (modal) {
        const swipe = modal.querySelector('[data-testid="swipe-to-dismiss"]');
        if (swipe && !swipe.contains(target)) {
          return true;
        }
      }
    }
    return false;
  }

  function resolveImageFromContainer(container) {
    if (!container) return null;

    // 1. 直接就是可见 <img>
    if (container instanceof HTMLImageElement) {
      const rect = container.getBoundingClientRect();
      if (rect.width >= 80 && rect.height >= 80 && (container.currentSrc || container.src)) {
        return {
          url: container.currentSrc || container.src,
          rect,
          hideEl: container,
        };
      }
    }

    // 2. 容器内的 <img>（X.com 常用 opacity:0 的 img 配一个 background-image div）
    const imgs = container.querySelectorAll("img");
    for (const img of imgs) {
      const url = img.currentSrc || img.src;
      if (!url) continue;
      if (url.includes("profile_images") || url.includes("/emoji/")) continue;
      const rect = img.getBoundingClientRect();
      if (rect.width >= 80 && rect.height >= 80) {
        // 如果这个 img 是透明的，把整个图文容器作为隐藏目标避免重影
        const isTransparent = parseFloat(getComputedStyle(img).opacity || "1") < 0.05;
        let hideEl = img;
        if (isTransparent) {
          const bgSibling = container.querySelector('[style*="background-image"]');
          hideEl = bgSibling || container;
        }
        return { url, rect, hideEl };
      }
    }

    // 3. 容器或子元素上的 background-image
    const bgCandidates = [container, ...container.querySelectorAll('[style*="background-image"]')];
    for (const el of bgCandidates) {
      const url = extractBgUrl(el);
      if (!url || url.includes("profile_images") || url.includes("/emoji/")) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width >= 80 && rect.height >= 80) {
        return { url, rect, hideEl: el };
      }
    }

    return null;
  }

  function findTwitterImageAt(target, clientX, clientY) {
    if (!(target instanceof Element)) return null;

    // 0. 直接打开 pbs.twimg.com 图片页
    if (isPbsDirectPage()) {
      const img = target.closest("img") || document.querySelector("body > img, img");
      if (img) {
        const rect = img.getBoundingClientRect();
        if (rect.width >= 40 && rect.height >= 40) {
          return {
            url: img.currentSrc || img.src,
            rect,
            hideEl: img,
            inLightbox: true,
          };
        }
      }
      return null;
    }

    // 1. 判断指针命中的容器
    const tweetPhoto = target.closest('[data-testid="tweetPhoto"]');
    if (tweetPhoto) {
      const resolved = resolveImageFromContainer(tweetPhoto);
      if (resolved) {
        const inModal = Boolean(
          target.closest('div[aria-modal="true"], div[role="dialog"], div[data-testid="swipe-to-dismiss"]')
        );
        const onPhotoRoute =
          /\/(photo\/\d+|header_photo)(\/|$|\?)/.test(location.pathname) &&
          !isInsideReplySidebar(target);
        return {
          ...resolved,
          inLightbox: inModal || onPhotoRoute,
        };
      }
    }

    // 2. X.com 大图预览弹窗（有时图片容器不带 tweetPhoto，而是位于 swipe-to-dismiss / dialog / aria-modal 内）
    const modal = target.closest('div[aria-modal="true"], div[role="dialog"], div[data-testid="swipe-to-dismiss"]');
    if (modal) {
      if (isInsideReplySidebar(target)) return null;

      // 先从 target 向上找含图节点
      let cur = target;
      while (cur && cur !== modal.parentElement) {
        if (cur instanceof HTMLImageElement) {
          const res = resolveImageFromContainer(cur);
          if (res) return { ...res, inLightbox: true };
        }
        const bg = extractBgUrl(cur);
        if (bg && !bg.includes("profile_images")) {
          const rect = cur.getBoundingClientRect();
          if (rect.width >= 80 && rect.height >= 80) {
            return { url: bg, rect, hideEl: cur, inLightbox: true };
          }
        }
        cur = cur.parentElement;
      }

      // 兜底：通过坐标命中检测 modal 内所有媒体图片（应对上层透明遮罩层）
      const mediaNodes = modal.querySelectorAll('img, [style*="background-image"]');
      let best = null;
      let bestArea = 0;
      for (const node of mediaNodes) {
        const rect = node.getBoundingClientRect();
        if (
          rect.width >= 100 &&
          rect.height >= 100 &&
          clientX >= rect.left &&
          clientX <= rect.right &&
          clientY >= rect.top &&
          clientY <= rect.bottom
        ) {
          const url = node instanceof HTMLImageElement ? node.currentSrc || node.src : extractBgUrl(node);
          if (!url || url.includes("profile_images") || url.includes("/emoji/")) continue;
          const area = rect.width * rect.height;
          if (area > bestArea) {
            bestArea = area;
            best = { url, rect, hideEl: node, inLightbox: true };
          }
        }
      }
      if (best) return best;
    }

    // 3. 普通图片标签兜底（如信息流中含 pbs.twimg.com/media 或卡片图）
    const directImg = target.closest("img");
    if (directImg) {
      const url = directImg.currentSrc || directImg.src || "";
      if (
        (url.includes("pbs.twimg.com/media") ||
          url.includes("pbs.twimg.com/ext_tw_video_thumb") ||
          target.closest('a[href*="/photo/"]')) &&
        !url.includes("profile_images")
      ) {
        const rect = directImg.getBoundingClientRect();
        if (rect.width >= 80 && rect.height >= 80) {
          const onPhotoRoute =
            /\/(photo\/\d+|header_photo)(\/|$|\?)/.test(location.pathname) &&
            !isInsideReplySidebar(target);
          return { url, rect, hideEl: directImg, inLightbox: onPhotoRoute };
        }
      }
    }

    return null;
  }

  function toOrigUrl(url) {
    if (!url || !url.includes("pbs.twimg.com/")) return url;
    try {
      const u = new URL(url);
      if (u.pathname.startsWith("/media/")) {
        const curName = u.searchParams.get("name");
        if (curName !== "orig") {
          u.searchParams.set("name", "orig");
          return u.toString();
        }
      }
    } catch (_) {}
    return url;
  }

  function maybeLoadOrig() {
    if (!settings.loadOrig || state.origRequested || !state.srcUrl) return;
    const orig = toOrigUrl(state.srcUrl);
    if (!orig || orig === state.srcUrl) {
      state.origLoaded = true;
      updateHud();
      return;
    }
    state.origRequested = true;
    const preloader = new Image();
    preloader.onload = () => {
      if (!state.active || !state.img) return;
      state.img.src = orig;
      state.origLoaded = true;
      updateHud();
    };
    preloader.src = orig;
  }

  function normalizeWheelDelta(e) {
    let dy = e.deltaY;
    if (e.deltaMode === 1) dy *= 32;
    else if (e.deltaMode === 2) dy *= window.innerHeight;
    // 支持仅横向或 Shift+滚轮的微调情况
    if (dy === 0 && e.deltaX !== 0) dy = e.deltaX;
    // 对单次极高突刺做柔和限制，保持触控板与滚轮都顺滑
    dy = clamp(dy, -240, 240);
    return settings.invertWheel ? -dy : dy;
  }

  function applyTransform(smooth) {
    if (!state.img) return;
    state.img.classList.toggle("txz-smooth", Boolean(smooth));
    state.img.style.transform = `translate3d(${state.tx.toFixed(2)}px, ${state.ty.toFixed(2)}px, 0) scale(${state.scale.toFixed(5)})`;
    updateHud();
  }

  function updateHud() {
    if (!state.pctEl) return;
    state.pctEl.textContent = `${Math.round(state.scale * 100)}%`;
    if (state.origBadge) {
      if (state.origLoaded) {
        state.origBadge.textContent = "原图";
        state.origBadge.classList.add("txz-orig-ready");
      } else if (state.origRequested) {
        state.origBadge.textContent = "加载原图…";
        state.origBadge.classList.remove("txz-orig-ready");
      } else {
        state.origBadge.textContent = toOrigUrl(state.srcUrl) !== state.srcUrl ? "标清" : "原图";
        state.origBadge.classList.remove("txz-orig-ready");
      }
    }
  }

  function bumpHudActivity() {
    if (!state.hud) return;
    state.hud.classList.remove("txz-idle");
    clearTimeout(state.idleTimer);
    state.idleTimer = setTimeout(() => {
      if (state.hud) state.hud.classList.add("txz-idle");
    }, 1700);
  }

  function zoomAt(clientX, clientY, nextScale, smooth = false) {
    const clamped = clamp(nextScale, MIN_SCALE, MAX_SCALE);
    const lx = (clientX - state.tx) / state.scale;
    const ly = (clientY - state.ty) / state.scale;
    state.scale = clamped;
    state.tx = clientX - lx * clamped;
    state.ty = clientY - ly * clamped;
    applyTransform(smooth);
    bumpHudActivity();
    if (state.scale > 1.12) {
      maybeLoadOrig();
    }
  }

  function resetToFit(smooth = true) {
    if (!state.baseRect) return;
    state.scale = 1;
    state.tx = state.baseRect.left;
    state.ty = state.baseRect.top;
    applyTransform(smooth);
    bumpHudActivity();
  }

  function createStage() {
    if (state.stage) return;

    const stage = document.createElement("div");
    stage.id = "txz-stage";

    const img = document.createElement("img");
    img.id = "txz-stage-img";
    img.alt = "";
    img.draggable = false;

    const hud = document.createElement("div");
    hud.id = "txz-hud";

    const btnOut = document.createElement("button");
    btnOut.type = "button";
    btnOut.className = "txz-btn";
    btnOut.textContent = "−";
    btnOut.title = "缩小";
    btnOut.addEventListener("click", (e) => {
      e.stopPropagation();
      zoomAt(window.innerWidth / 2, window.innerHeight / 2, state.scale / 1.25, true);
    });

    const pct = document.createElement("span");
    pct.className = "txz-pct";
    pct.title = "点击还原 100%";
    pct.textContent = "100%";
    pct.addEventListener("click", (e) => {
      e.stopPropagation();
      resetToFit(true);
    });

    const btnIn = document.createElement("button");
    btnIn.type = "button";
    btnIn.className = "txz-btn";
    btnIn.textContent = "+";
    btnIn.title = "放大";
    btnIn.addEventListener("click", (e) => {
      e.stopPropagation();
      zoomAt(window.innerWidth / 2, window.innerHeight / 2, state.scale * 1.25, true);
    });

    const sep = document.createElement("span");
    sep.className = "txz-sep";

    const origBadge = document.createElement("span");
    origBadge.className = "txz-badge";
    origBadge.textContent = "原图";

    const btnClose = document.createElement("button");
    btnClose.type = "button";
    btnClose.className = "txz-btn";
    btnClose.textContent = "×";
    btnClose.title = "退出缩放 (Esc)";
    btnClose.addEventListener("click", (e) => {
      e.stopPropagation();
      closeStage();
    });

    hud.append(btnOut, pct, btnIn, sep, origBadge, btnClose);
    stage.append(img, hud);

    // 拖拽平移
    img.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      state.dragging = true;
      state.dragMoved = false;
      state.dragStartX = e.clientX;
      state.dragStartY = e.clientY;
      state.dragOriginTx = state.tx;
      state.dragOriginTy = state.ty;
      img.classList.add("txz-dragging");
      img.classList.remove("txz-smooth");
      try {
        img.setPointerCapture(e.pointerId);
      } catch (_) {}
    });

    img.addEventListener("pointermove", (e) => {
      if (!state.dragging) return;
      const dx = e.clientX - state.dragStartX;
      const dy = e.clientY - state.dragStartY;
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
        state.dragMoved = true;
      }
      state.tx = state.dragOriginTx + dx;
      state.ty = state.dragOriginTy + dy;
      applyTransform(false);
      bumpHudActivity();
    });

    const endDrag = (e) => {
      if (!state.dragging) return;
      state.dragging = false;
      img.classList.remove("txz-dragging");
      try {
        img.releasePointerCapture(e.pointerId);
      } catch (_) {}
    };
    img.addEventListener("pointerup", endDrag);
    img.addEventListener("pointercancel", endDrag);

    // 双击图片在 100% 和 250% 之间切换
    img.addEventListener("dblclick", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (Math.abs(state.scale - 1.0) < 0.08) {
        zoomAt(e.clientX, e.clientY, 2.5, true);
      } else {
        resetToFit(true);
      }
    });

    // 点击背景关闭（拖拽松手不误关闭）
    stage.addEventListener("click", (e) => {
      if (state.dragMoved) {
        state.dragMoved = false;
        return;
      }
      if (e.target === stage) {
        closeStage();
      }
    });

    state.stage = stage;
    state.img = img;
    state.hud = hud;
    state.pctEl = pct;
    state.origBadge = origBadge;
  }

  function openStage(hit) {
    clearTimeout(state.closeTimer);
    createStage();

    state.active = true;
    state.sourceEl = hit.hideEl;
    state.baseRect = hit.rect;
    state.srcUrl = hit.url;
    state.origRequested = false;
    state.origLoaded = toOrigUrl(hit.url) === hit.url;
    state.scale = 1;
    state.tx = hit.rect.left;
    state.ty = hit.rect.top;

    if (state.sourceEl) {
      state.prevVisibility = state.sourceEl.style.visibility || "";
      state.sourceEl.style.visibility = "hidden";
    }

    state.img.src = hit.url;
    state.img.style.width = `${hit.rect.width}px`;
    state.img.style.height = `${hit.rect.height}px`;
    state.img.style.objectFit = "contain";

    if (!state.stage.isConnected) {
      document.documentElement.appendChild(state.stage);
    }

    applyTransform(false);
    requestAnimationFrame(() => {
      if (state.stage && state.active) {
        state.stage.classList.add("txz-open");
      }
    });
    bumpHudActivity();
  }

  function closeStage() {
    if (!state.active) return;
    state.active = false;
    state.dragging = false;
    clearTimeout(state.idleTimer);

    if (state.sourceEl) {
      state.sourceEl.style.visibility = state.prevVisibility;
      state.sourceEl = null;
    }

    if (state.stage) {
      state.stage.classList.remove("txz-open");
      state.closeTimer = setTimeout(() => {
        if (!state.active && state.stage && state.stage.isConnected) {
          state.stage.remove();
        }
      }, 150);
    }
  }

  function onWheel(e) {
    if (!settings.enabled) return;

    // 已经打开缩放舞台：全权接管滚轮缩放
    if (state.active) {
      e.preventDefault();
      e.stopPropagation();
      const dy = normalizeWheelDelta(e);
      if (dy === 0) return;
      const factor = Math.exp(-dy * 0.0022 * (settings.sensitivity || 1.0));
      zoomAt(e.clientX, e.clientY, state.scale * factor, false);
      return;
    }

    // 尚未打开舞台：检测鼠标下是否有推特图片
    const hit = findTwitterImageAt(e.target, e.clientX, e.clientY);
    if (!hit) return;

    const modifierPressed = e.altKey || e.metaKey || e.ctrlKey;
    const allowDirect = hit.inLightbox || isPbsDirectPage() || settings.directFeedZoom;
    if (!allowDirect && !modifierPressed) {
      return;
    }

    e.preventDefault();
    e.stopPropagation();

    openStage(hit);
    const dy = normalizeWheelDelta(e);
    if (dy !== 0) {
      const factor = Math.exp(-dy * 0.0022 * (settings.sensitivity || 1.0));
      zoomAt(e.clientX, e.clientY, state.scale * factor, false);
    }
  }

  function onKeyDown(e) {
    if (!state.active) return;

    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeStage();
      return;
    }

    if (e.key === "0" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      resetToFit(true);
      return;
    }

    if (e.key === "=" || e.key === "+") {
      e.preventDefault();
      zoomAt(window.innerWidth / 2, window.innerHeight / 2, state.scale * 1.25, true);
      return;
    }

    if (e.key === "-") {
      e.preventDefault();
      zoomAt(window.innerWidth / 2, window.innerHeight / 2, state.scale / 1.25, true);
      return;
    }

    // 多图切换时自动退回大图轮播并触发上一张/下一张
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      closeStage();
      const isPrev = e.key === "ArrowLeft";
      const btn = document.querySelector(
        isPrev
          ? 'div[aria-modal="true"] button[aria-label*="Previous"], div[aria-modal="true"] button[aria-label*="上一"]'
          : 'div[aria-modal="true"] button[aria-label*="Next"], div[aria-modal="true"] button[aria-label*="下一"]'
      );
      if (btn instanceof HTMLElement) {
        e.preventDefault();
        btn.click();
      }
    }
  }

  // 如果用户点击了推文/切图导致 URL 变化，自动收起舞台
  let lastHref = location.href;
  const checkRouteChange = () => {
    if (location.href !== lastHref) {
      lastHref = location.href;
      if (state.active) closeStage();
    }
  };
  window.addEventListener("popstate", checkRouteChange);
  const origPushState = history.pushState;
  history.pushState = function (...args) {
    origPushState.apply(this, args);
    checkRouteChange();
  };

  window.addEventListener("wheel", onWheel, { passive: false, capture: true });
  window.addEventListener("keydown", onKeyDown, { capture: true });
})();
