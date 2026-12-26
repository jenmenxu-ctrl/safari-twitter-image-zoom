import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

const ROOT = "/Users/ovo/Desktop/ANT/safari-twitter-image-zoom";
const OUT_DIR = path.join(ROOT, "test", "screenshots");
fs.mkdirSync(OUT_DIR, { recursive: true });

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
};

const server = http.createServer((req, res) => {
  const cleanUrl = (req.url || "/").split("?")[0];
  const rel = cleanUrl === "/" ? "/test/harness.html" : cleanUrl;
  const full = path.resolve(ROOT, "." + rel);
  if (!full.startsWith(ROOT) || !fs.existsSync(full)) {
    res.writeHead(404);
    res.end("Not found");
    return;
  }
  const ext = path.extname(full);
  res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
  fs.createReadStream(full).pipe(res);
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
const baseUrl = `http://127.0.0.1:${port}`;

const userDataDir = path.join(ROOT, "test", ".chrome-profile");
fs.rmSync(userDataDir, { recursive: true, force: true });

const chrome = spawn(
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  [
    "--headless=new",
    "--disable-gpu",
    "--remote-debugging-port=0",
    `--user-data-dir=${userDataDir}`,
    "--window-size=1280,820",
    "about:blank",
  ],
  { stdio: ["ignore", "pipe", "pipe"] }
);

let wsUrl = null;
await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("Chrome CDP timeout")), 10000);
  chrome.stderr.on("data", (chunk) => {
    const text = chunk.toString();
    const m = text.match(/DevTools listening on (ws:\/\/[^\s]+)/);
    if (m) {
      wsUrl = m[1];
      clearTimeout(timer);
      resolve();
    }
  });
});

// 获取 page target
const infoRes = await fetch(wsUrl.replace("ws://", "http://").replace(/\/devtools\/browser\/.*/, "/json/list"));
const targets = await infoRes.json();
const pageTarget = targets.find((t) => t.type === "page");
if (!pageTarget) throw new Error("No page target");

const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
await new Promise((resolve) => ws.addEventListener("open", resolve));

let nextId = 1;
const pending = new Map();
ws.addEventListener("message", (evt) => {
  const msg = JSON.parse(evt.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(msg.error.message));
    else resolve(msg.result);
  }
});

function cdp(method, params = {}) {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}

async function evalJS(expression) {
  const res = await cdp("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (res.exceptionDetails) {
    throw new Error("JS exception: " + JSON.stringify(res.exceptionDetails));
  }
  return res.result?.value;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  await cdp("Page.enable");
  await cdp("Runtime.enable");
  await cdp("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 820,
    deviceScaleFactor: 2,
    mobile: false,
  });

  // 1. 加载 harness.html
  await cdp("Page.navigate", { url: `${baseUrl}/test/harness.html` });
  await sleep(600);

  // 获取各个区域中心坐标
  const boxes = await evalJS(`(() => {
    const r1 = document.getElementById('lightbox-photo').getBoundingClientRect();
    const r2 = document.getElementById('reply-sidebar').getBoundingClientRect();
    const r3 = document.getElementById('feed-photo').getBoundingClientRect();
    return {
      lightbox: { x: r1.left + r1.width / 2, y: r1.top + r1.height / 2 },
      sidebar: { x: r2.left + r2.width / 2, y: r2.top + r2.height / 2 },
      feed: { x: r3.left + r3.width / 2, y: r3.top + r3.height / 2 }
    };
  })()`);

  const assertions = [];

  // Test A: 右侧评论区滚轮不应触发放大舞台
  await cdp("Input.dispatchMouseEvent", {
    type: "mouseWheel",
    x: boxes.sidebar.x,
    y: boxes.sidebar.y,
    deltaX: 0,
    deltaY: 120,
  });
  await sleep(150);
  const stageAfterSidebar = await evalJS("Boolean(document.getElementById('txz-stage'))");
  assertions.push({ name: "评论区滚轮不劫持", pass: stageAfterSidebar === false, value: stageAfterSidebar });

  // Test B: 大图弹窗内向上滚轮（deltaY < 0）触发放大
  await cdp("Input.dispatchMouseEvent", {
    type: "mouseWheel",
    x: boxes.lightbox.x,
    y: boxes.lightbox.y,
    deltaX: 0,
    deltaY: -180,
  });
  await sleep(200);
  const zoomInState = await evalJS(`(() => {
    const stage = document.getElementById('txz-stage');
    const img = document.getElementById('txz-stage-img');
    const pct = document.querySelector('#txz-hud .txz-pct')?.textContent;
    return {
      hasStage: Boolean(stage),
      transform: img?.style.transform || '',
      pct
    };
  })()`);
  const pctNum1 = parseInt(zoomInState.pct || "0", 10);
  assertions.push({
    name: "大图滚轮向上放大",
    pass: zoomInState.hasStage && pctNum1 > 110,
    value: zoomInState,
  });

  // 截图保存放大状态
  const shotZoom = await cdp("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(OUT_DIR, "01-zoom-stage.png"), Buffer.from(shotZoom.data, "base64"));

  // Test C: 拖拽平移（从中心拖动 60px）
  await cdp("Input.dispatchMouseEvent", { type: "mousePressed", x: boxes.lightbox.x, y: boxes.lightbox.y, button: "left", clickCount: 1 });
  await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: boxes.lightbox.x + 60, y: boxes.lightbox.y + 40, button: "left" });
  await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x: boxes.lightbox.x + 60, y: boxes.lightbox.y + 40, button: "left", clickCount: 1 });
  await sleep(120);
  const afterDrag = await evalJS(`document.getElementById('txz-stage-img')?.style.transform || ''`);
  assertions.push({
    name: "拖拽平移后舞台仍保持且位移变化",
    pass: afterDrag !== zoomInState.transform && afterDrag.includes("translate3d"),
    value: { before: zoomInState.transform, after: afterDrag },
  });

  // Test D: 向下滚轮缩小（低于 100%）
  for (let i = 0; i < 4; i++) {
    await cdp("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x: boxes.lightbox.x,
      y: boxes.lightbox.y,
      deltaX: 0,
      deltaY: 160,
    });
  }
  await sleep(150);
  const pctAfterOut = await evalJS(`parseInt(document.querySelector('#txz-hud .txz-pct')?.textContent || '999', 10)`);
  assertions.push({ name: "大图滚轮向下缩小", pass: pctAfterOut < 100, value: pctAfterOut });

  // Test E: 按 Esc 退出并恢复原图可见性
  await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await sleep(250);
  const afterEsc = await evalJS(`(() => ({
    stageExists: Boolean(document.getElementById('txz-stage')),
    bgVis: document.getElementById('lightbox-bg').style.visibility,
    imgVis: document.getElementById('lightbox-img').style.visibility
  }))()`);
  assertions.push({
    name: "Esc退出并恢复原图可见性",
    pass: !afterEsc.stageExists && afterEsc.bgVis === "" && afterEsc.imgVis === "",
    value: afterEsc,
  });

  // Test F: 信息流默认裸滚轮不劫持；按住 Option(Alt=1) 滚轮缩放
  await cdp("Input.dispatchMouseEvent", {
    type: "mouseWheel",
    x: boxes.feed.x,
    y: boxes.feed.y,
    deltaX: 0,
    deltaY: -150,
  });
  await sleep(150);
  const feedBare = await evalJS(`Boolean(document.getElementById('txz-stage'))`);
  assertions.push({ name: "信息流默认不拦截普通滚动", pass: feedBare === false, value: feedBare });

  await cdp("Input.dispatchMouseEvent", {
    type: "mouseWheel",
    x: boxes.feed.x,
    y: boxes.feed.y,
    deltaX: 0,
    deltaY: -150,
    modifiers: 1, // Alt / Option
  });
  await sleep(200);
  const feedAlt = await evalJS(`Boolean(document.getElementById('txz-stage'))`);
  assertions.push({ name: "信息流 Option+滚轮触发缩放", pass: feedAlt === true, value: feedAlt });

  // Test G: 截一张 popup.html 视觉检查图
  await cdp("Emulation.setDeviceMetricsOverride", {
    width: 320,
    height: 410,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await cdp("Page.navigate", { url: `${baseUrl}/extension/popup.html` });
  await sleep(400);
  const shotPopup = await cdp("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(OUT_DIR, "02-popup.png"), Buffer.from(shotPopup.data, "base64"));

  console.log(JSON.stringify({ ok: assertions.every((a) => a.pass), assertions }, null, 2));
  if (!assertions.every((a) => a.pass)) {
    process.exitCode = 1;
  }
} finally {
  ws.close();
  chrome.kill("SIGKILL");
  server.close();
  try { fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (_) {}
}
