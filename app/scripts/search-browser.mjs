// 在 app 下執行 node scripts/search-browser.mjs --restore [Chromium 執行檔路徑]。
// 獨立暫存設定檔、靜態本機頁面、合成 IPC；不需要開伺服器、ADB 或另外裝套件。
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "vite";
import react from "@vitejs/plugin-react";

if (process.argv[2] !== "--restore" || process.argv.length > 4) {
  console.error("用法：node scripts/search-browser.mjs --restore [Chromium 執行檔路徑]");
  process.exit(2);
}
const browser = process.argv[3] ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
mkdirSync("dist", { recursive: true });
const temp = mkdtempDisposableSync(resolve("dist", "restore-"));
try {
  await build({
    define: { "process.env.NODE_ENV": '"production"' }, configFile: false, publicDir: false, plugins: [react()], logLevel: "error",
    build: {
      lib: { entry: "scripts/restore-browser.jsx", formats: ["iife"], name: "Restore", fileName: () => "restore.js", cssFileName: "restore" },
      outDir: temp.path, emptyOutDir: false,
    },
  });
  // 每組各自用新的歷史紀錄，避免多次系統返回、舊分頁與導覽頻率限制干擾下一組。
  for (const suite of ["first", "ink", "inkSwitch", "inkExport", "opening", "detail", "reader", "flows", "batches", "controls", "handoff", "late"]) run(suite);
} finally {
  await cleanTemp();
}

async function cleanTemp() {
  // Windows 上 Chrome 已結束時，暫存設定檔可能還有短暫的檔案鎖。
  for (let attempt = 0; ; attempt++) {
    try {
      temp.remove();
      break;
    } catch (e) {
      if (attempt >= 5 || !["EBUSY", "ENOTEMPTY", "EPERM"].includes(e.code)) throw e;
      await delay(250);
    }
  }
}

function run(suite) {
  const page = resolve(temp.path, "index.html");
  // 桌機瀏覽器有最小視窗尺寸，使用獨立的 360 × 640 CSS 畫面。
  writeFileSync(page, '<meta charset="utf-8"><pre id="report"></pre><script>window.onmessage=(e)=>{' +
    'if(e.source===frames[0])document.querySelector("#report").textContent=e.data}</script><iframe width="360" height="640" src="home.html#' + suite + '"></iframe>');
  writeFileSync(resolve(temp.path, "home.html"), '<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="connect-src \'none\'">' +
    '<link rel="stylesheet" href="restore.css"><div id="root"></div><pre id="report"></pre><script>window.onerror=(e)=>parent.postMessage(String(e),"*")</script><script src="restore.js"></script>');
  const html = execFileSync(browser, [
    "--force-prefers-reduced-motion=reduce",
    "--headless", "--no-first-run", "--disable-background-networking", "--disable-component-update",
    "--disable-sync", "--disable-extensions", "--host-resolver-rules=MAP * ~NOTFOUND",
    "--user-data-dir=" + resolve(temp.path, "profile-" + suite), "--window-size=800,900",
    "--virtual-time-budget=45000", "--dump-dom", pathToFileURL(page).href,
  ], { encoding: "utf8", windowsHide: true, timeout: 45000, stdio: ["ignore", "pipe", "inherit"] });
  const report = html.match(/<pre id="report">([^<]*)<\/pre>/)?.[1] ?? "";
  console.log(report || html.slice(-500));
  if (!report.endsWith("PASS")) {
    console.error("還原切庫回歸未通過：" + suite);
    process.exitCode = 1;
  }
}
