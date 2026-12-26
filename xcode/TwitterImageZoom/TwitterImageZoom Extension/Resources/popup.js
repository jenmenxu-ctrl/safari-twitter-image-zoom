(() => {
  "use strict";

  const api = globalThis.browser || globalThis.chrome;
  const DEFAULT_SETTINGS = {
    enabled: true,
    directFeedZoom: false,
    invertWheel: false,
    loadOrig: true,
    sensitivity: 1.0,
  };

  const els = {
    enabled: document.getElementById("opt-enabled"),
    directFeedZoom: document.getElementById("opt-directFeedZoom"),
    invertWheel: document.getElementById("opt-invertWheel"),
    loadOrig: document.getElementById("opt-loadOrig"),
    sensitivity: document.getElementById("opt-sensitivity"),
    sensitivityVal: document.getElementById("val-sensitivity"),
  };

  function render(items) {
    const cfg = { ...DEFAULT_SETTINGS, ...items };
    els.enabled.checked = Boolean(cfg.enabled);
    els.directFeedZoom.checked = Boolean(cfg.directFeedZoom);
    els.invertWheel.checked = Boolean(cfg.invertWheel);
    els.loadOrig.checked = Boolean(cfg.loadOrig);
    const sens = Number(cfg.sensitivity) || 1.0;
    els.sensitivity.value = sens.toFixed(1);
    els.sensitivityVal.textContent = `${sens.toFixed(1)}x`;
  }

  function save(patch) {
    if (!api || !api.storage || !api.storage.local) return;
    try {
      api.storage.local.set(patch);
    } catch (_) {}
  }

  if (api && api.storage && api.storage.local) {
    try {
      const res = api.storage.local.get(DEFAULT_SETTINGS, (items) => {
        if (items) render(items);
      });
      if (res && typeof res.then === "function") {
        res.then((items) => {
          if (items) render(items);
        }).catch(() => {});
      }
    } catch (_) {
      render(DEFAULT_SETTINGS);
    }
  } else {
    render(DEFAULT_SETTINGS);
  }

  els.enabled.addEventListener("change", () => save({ enabled: els.enabled.checked }));
  els.directFeedZoom.addEventListener("change", () => save({ directFeedZoom: els.directFeedZoom.checked }));
  els.invertWheel.addEventListener("change", () => save({ invertWheel: els.invertWheel.checked }));
  els.loadOrig.addEventListener("change", () => save({ loadOrig: els.loadOrig.checked }));
  els.sensitivity.addEventListener("input", () => {
    const val = parseFloat(els.sensitivity.value) || 1.0;
    els.sensitivityVal.textContent = `${val.toFixed(1)}x`;
    save({ sensitivity: val });
  });
})();
