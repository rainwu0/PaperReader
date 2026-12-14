// 真實 App、導覽堆疊與還原：只以合成的 Tauri IPC 控制資料、錯誤和完成順序。
import { PDFDocument, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { mockIPC } from "@tauri-apps/api/mocks";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { App } from "../src/App";
import { DEFAULT_PREFS } from "../src/prefs";
import { t } from "../src/strings";
import { withPdf } from "../src/pdf/pdfSource";
import "../src/ui/theme.css";
import "../src/ui/settings.css";
import "../src/ui/home.css";
import "../src/ui/generate.css";
import "../src/ui/reader.css";

// 單頁空白 PDF，全部在測試端組出。讓真正的閱讀器建立位置，無須使用個人檔案。
function blankPdf() {
  let pdf = "%PDF-1.4\n";
  const offsets = [];
  for (const body of [
    "/Type /Catalog /Pages 2 0 R",
    "/Type /Pages /Count 1 /Kids [3 0 R]",
    "/Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources <<>>",
  ]) {
    offsets.push(pdf.length);
    pdf += offsets.length + " 0 obj\n<< " + body + " >>\nendobj\n";
  }
  const start = pdf.length;
  pdf += "xref\n0 4\n0000000000 65535 f \n";
  for (const at of offsets) pdf += String(at).padStart(10, "0") + " 00000 n \n";
  return new TextEncoder().encode(pdf + "trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n" + start + "\n%%EOF\n");
}
// 兩庫同路徑、同篇同材料，第二筆位置不同。只暫停 X 復原的第一個回覆。
const inkCommands = ["read_ink", "add_stroke", "delete_stroke", "clear_ink_page"];
const stroke = (x) => ({ id: "s-" + x, page: 0, material: "M", width: 2, color: "#124488", opacity: 1,
  points: [[x, 1], [x, 3]], created: "2024-01-01T00:00:00Z" });

async function inkFlow() {
  const [, mode, outcome] = q.kind.split("-");
  const reader = async () => {
    get(".cont-card").click();
    for (let i = 0; i < 60 && !q.opens.includes(q.lib + ":common:M"); i++) await tick(100);
    check(q.opens.includes(q.lib + ":common:M"), "real reader " + q.lib);
    await settle();
    [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "知道了")?.click();
    await settle();
  };
  const redraw = async () => {
    await reader();
    await click("reader.tool.brush");
    await click("reader.brush.clear");
    await click("reader.brush.undo");
  };
  if (mode === "export" || mode === "print") {
    if (mode === "export") {
      get('button[aria-label="' + t("home.row.menu", { title: "Synthetic-X" }) + '"]').click();
      await settle();
      await click("info.title");
    } else await reader();
    await click("export.title");
    q.exporting = true;
    await click("export.annotated");
    if (mode === "print") {
      check(q.files.join() === "2", "two actual PDF annotations");
      await click("export.print");
    }
    const stale = outcome === "stale";
    const expected = mode === "print" ? stale ? "2" : "2,flat" : stale ? "" : "2";
    const sends = mode === "print" && !stale ? 1 : 0;
    const calls = q.log.filter((s) => s === "deliver_export").length;
    const summary = "PDF writes=" + q.files + "; delivery=" + calls + "; reads=" + q.exportReads;
    if (q.files.join() !== expected || calls !== sends || q.exportReads !== (mode === "print" ? 2 : 1)) violations.push(q.kind + " " + summary);
    else check(true, summary);
    return;
  }
  await redraw();
  check(q.held && q.ink.join() === "X:read_ink,X:clear_ink_page,X:add_stroke:10", "first IPC already sent " + q.ink);
  if (mode === "local") {
    window.dispatchEvent(new Event("focus"));
    await settle();
    check(q.log.includes("library_rescan"), "normal refresh");
  } else {
    const home = async () => {
      for (let i = 0; i < 5 && history.state?.depth > 0; i++) { history.back(); await settle(); }
      check(history.state?.depth === 0 && !!get(".home"), "home");
    };
    await home();
    for (let n = 0; n < (mode === "aba" ? 2 : 1); n++) {
      await click("home.menu");
      await click("settings.title");
      await click("backup.restore");
      if (mode === "locked") q.fail = 1;
      await click("backup.confirm.go");
      check(q.lib === (n ? "X2" : "Y") && q.restores === n + 1, "same path and IDs, receipt " + q.lib);
      if (mode === "locked") check(!!get(".restore-gate [role=alert]"), "Y locked");
      else {
        check(current() === "Synthetic-" + q.lib && result(), "snapshot " + q.lib);
        await click("common.confirm");
        await home();
      }
    }
  }
  const mark = q.ink.length;
  if (outcome === "ok") q.block.resolve(q.held);
  else q.block.reject({ kind: outcome === "stale" ? "StaleLibrary" : "Unreadable" });
  await settle();
  const after = q.ink.slice(mark).join();
  const expected = mode !== "local" || outcome === "stale" ? "" : outcome === "ok" ? "X:add_stroke:20" : "X:read_ink";
  if (after !== expected) violations.push(q.kind + " after reply=" + after);
  else check(true, "after reply=" + after);
  if (mode === "live") {
    const start = q.ink.length;
    await redraw();
    check(q.ink.slice(start).join() === "Y:read_ink,Y:clear_ink_page,Y:add_stroke:10,Y:add_stroke:40", "fresh Y writes its own two strokes");
  }
}

async function readThenRestore(local) {
  get(".cont-card").click();
  for (let i = 0; i < 60 && !q.log.includes("record_open"); i++) await tick(100);
  check(q.log.includes("record_open"), "real PDF opened");
  if (q.kind === "reader-open-stale") {
    await settle();
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("pagehide"));
    await settle();
    history.back();
    await settle();
    check(q.log.includes("library_rescan") && q.opens.length === 1 && !q.positions.length, "stale open never retried or saved");
    return;
  }
  if (q.kind === "reader-stale") {
    window.dispatchEvent(new Event("pagehide"));
    await settle();
    const before = q.positions.length;
    window.dispatchEvent(new Event("pagehide"));
    history.back();
    await settle();
    check(before === 1 && q.positions.length === 1, "stale position not retried: " + q.positions.length);
    return;
  }
  if (local) {
    window.dispatchEvent(new Event("focus"));
    await settle();
    check(q.log.includes("library_rescan") && q.opens.length === 1, "refresh does not reopen the reader");
    window.dispatchEvent(new Event("pagehide"));
    history.back();
    await settle();
    check(q.positions.includes("X"), "regular pagehide saves X");
    return;
  }
  await settle();
  [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "知道了")?.click();
  await click("settings.theme.dark");
  await click("reader.darkPages.toAppearance");
  await click("backup.restore");
  q.fail = 1;
  await click("backup.confirm.go");
  check(q.lib === "Y" && !!get(".restore-gate [role=alert]"), "reader below restore, Y locked");
  check(!q.positions.includes("Y"), "no X record_position after switch: " + q.positions);
  if (q.openGate) {
    q.openGate.reject({ kind: "StaleLibrary" });
    await settle();
    check(q.opens.join() === "X:common:M" && !!get(".restore-gate [role=alert]"), "late X rejection cannot retry or unlock Y");
    await click("common.retry");
    check(result() && q.restores === 1 && current() === "Synthetic-Y", "Y catalog, same paper ID");
    await click("common.confirm");
    history.back();
    await settle();
    check(!q.positions.includes("Y") && q.opens.length === 1, "no old save or open on Y");
    get(".cont-card").click();
    for (let i = 0; i < 60 && q.opens.length < 2; i++) await tick(100);
    check(q.opens.join() === "X:common:M,Y:common:M", "fresh Y reader opens once");
    window.dispatchEvent(new Event("pagehide"));
    await settle();
    check(q.positions.includes("Y"), "fresh Y reader can save");
  }
}

const report = [];
const post = (s) => parent.postMessage([...report, s].join("\n"), "*");
const get = (s) => document.querySelector(s);
const named = (key) => [...document.querySelectorAll("button")].find(
  (b) => b.getAttribute("aria-label") === t(key) || b.textContent.trim().startsWith(t(key)),
);
const tick = (n = 150) => new Promise((resolve) => setTimeout(resolve, n));
async function settle() {
  await tick();
  for (const a of document.getAnimations()) if (Number.isFinite(a.effect?.getComputedTiming().endTime)) a.finish();
  await tick(80);
}
let q;
window.addEventListener("pr-goto", (event) => q.gotos.push(event.detail.page));
const id = (lib) => q.flow ? (lib === "X" ? "A" : "B") : (q.same || q.epoch || q.openGate) ? "common" : lib;
const paper = (lib) => ({
  id: id(lib), folder: lib, bib: { title: "Synthetic-" + lib, authors: [] }, progress: { status: "Unread" },
  groups: [], materials: [], has_notes: false, added: null,
});
const current = () => get(".cont-card .cc-title")?.textContent;
const result = () => [...document.querySelectorAll('[role="dialog"] h2')].some((h) => h.textContent === t("backup.result.title"));
function check(ok, label) {
  if (!ok) throw Error(q.kind + ": " + label);
  report.push("ok " + q.kind + " " + label);
}
async function click(key) {
  const b = named(key);
  if (!b || b.disabled) throw Error("missing button: " + key);
  b.click();
  await settle();
}

mockIPC(async (cmd, args) => {
  const lib = q.lib;
  q.log.push(cmd);
  if (q.ink && inkCommands.includes(cmd)) q.ink.push(lib + ":" + cmd + (args.draft ? ":" + args.draft.points[0][0] : ""));
  if ((q.ink && inkCommands.includes(cmd)) || cmd === "record_open" || cmd === "record_position" || cmd === "set_read") {
    const actual = args.openingId;
    if (actual !== "opening-" + lib) violations.push(q.kind + " " + cmd + " wrong opening: " + actual);
    else report.push("ok " + q.kind + " " + cmd + " bound to " + actual);
  }
  switch (cmd) {
    case "read_ink":
      if (q.exporting) {
        q.exportReads++;
        if (q.kind.endsWith("-stale") && q.exportReads === (q.kind.includes("-print-") ? 2 : 1)) throw { kind: "StaleLibrary" };
      }
      return { strokes: q.ink ? [stroke(10), stroke(lib === "Y" ? 40 : 20)] : [] };
    case "clear_ink_page": return;
    case "add_stroke": {
      const saved = { ...stroke(args.draft.points[0][0]), id: "new-" + q.ink.length };
      if (lib === "X" && !q.held) { q.held = saved; return q.block.promise; }
      return saved;
    }
    case "read_notes":
      if (!q.ink) throw { kind: "Unreadable" };
      return { doc: { highlights: [], thoughts: "" }, token: "notes" };
    case "export_put_bytes": {
      const pdf = await PDFDocument.load(args);
      const annotations = pdf.getPages()[0].node.Annots()?.size() ?? 0;
      const lines = pdf.context.enumerateIndirectObjects().flatMap(([, o]) =>
        o instanceof PDFRawStream ? [new TextDecoder().decode(decodePDFRawStream(o).decode())] : []).join("\n");
      q.files.push(annotations || (lines.includes("10 1 m") && lines.includes("20 1 m") ? "flat" : "empty"));
      return { name: "mock.pdf", path: "/mock/output" };
    }
    case "deliver_export": return "cancelled";
    case "set_read":
      q.writes.push([lib, args.paperId, args.read].join(":"));
      if (q.kind.startsWith("toggle")) {
        q.infoWait = "set_read";
        return q.block.promise;
      }
      return !args.read && args.paperId === "A" ? q.block.promise : undefined;
    case "shared_pending":
      if (q.kind.startsWith("batch")) return 1;
      return q.kind.startsWith("share") ? q.block.promise : 0;
    case "add_shared_papers":
      return { cancelled: false, items: q.kind.startsWith("batch") ? ["A", "B"].map((paperId) => ({ paperId, name: paperId, outcome: "added" })) : [] };
    case "delete_group": q.deleted = true; return { skipped: [] };
    case "create_group": return { id: "G2", name: args.name };
    case "set_group_member":
      q.writes.push(lib + ":" + args.paperId + ":member");
      return args.paperId === "A" ? q.block.promise : undefined;
    case "update_bib": q.detail.paper.bib = args.draft; return "saved";
    case "remove_material": q.material = q.detail.paper.materials.pop(); return "removed";
    case "list_removed_materials":
      q.infoWait = cmd;
      q.delayedValue = [{ paper_id: "B", material: q.material, folder: "X-folder" }];
      return q.block.promise;
    case "restore_material": return "restored";
    case "get_paper":
      q.reads.push(args.id);
      if (q.waitBib) {
        q.infoWait = cmd;
        q.delayedValue = q.detail;
        q.waitBib = false;
        return q.block.promise;
      }
      if (q.detail) return structuredClone(q.detail);
      if (!q.pdf) throw { kind: "Unreadable" };
      return { paper: { ...paper(lib), materials: [{ id: "M", role: "source", form: "pdf", pages: 1, status: "Ok" }] }, token: "synthetic" };
    case "set_prefs": return;
    case "record_open":
      q.opens.push([lib, args.paperId, args.materialId].join(":"));
      if (q.kind === "reader-open-stale") throw { kind: "StaleLibrary" };
      if (lib === "X" && q.openGate) return q.openGate.promise;
      return;
    case "reading_progress": return { position: null, device_positions: [], furthest_pages: {}, status: "Unread" };
    case "material_size": return q.size?.promise ?? q.pdf.length;
    case "read_material_range": return q.pdf.slice(args.offset, args.offset + args.len).buffer;
    case "record_position":
      q.positions.push(lib);
      if (q.kind === "reader-stale") throw { kind: "StaleLibrary" };
      if (q.kind === "reader") throw { kind: "Unreadable" };
      return true;
    case "get_prefs":
      if (lib === "X" && q.prefs) return q.prefs.promise;
      return { ...DEFAULT_PREFS, toolbox_mode: q.pdf ? "docked" : DEFAULT_PREFS.toolbox_mode, open_to: q.same ? "last" : "home", organize_paused: true };
    case "get_theme": return q.pdf ? "light" : "system";
    case "startup_notice": return q.notice?.promise ?? { settingsRecovered: false };
    case "take_link":
      if (lib === "X" && q.same) return q.oldLinks[q.sentLinks++].promise;
      return q.newLink ?? null;
    case "library_status":
      if (q.first && lib === "X") {
        const state = q.first;
        const storage = state === "not_created" ? null : state === "access_lost" ? "shared" : "private";
        return { state, storage, allFilesAccess: q.shared, path: state === "ready" ? "/mock/X" : null,
          openingId: state === "ready" ? "opening-X" : null };
      }
      return { state: "ready", path: "/mock/" + (q.epoch || q.wrongPath ? "X" : lib), storage: q.shared ? "shared" : "private",
        openingId: lib === "Y" && q.wrongOpening ? (q.kind === "epoch-missing" ? null : "opening-X") : "opening-" + lib };
    case "library_rescan": return {};
    case "remove_paper": q.removed = args.id; return;
    case "restore_paper":
      if (!q.flow) { q.undoId = args.id; return q.undo.promise; }
      q.writes.push(lib + ":" + args.id + ":restore");
      return args.id === "A" ? q.block.promise : undefined;
    case "list_trash":
    case "list_groups":
      if (cmd === "list_groups" && q.kind.startsWith("group") && !q.deleted) return [{ id: "G", name: "X-group" }];
      if (cmd === "list_trash" && lib === "X" && q.removed) return [{ id: q.removed }];
      if (lib === "Y" && q.kind === "partial") throw { kind: "Unreadable" };
      return [];
    case "continue_reading":
      if (q.first && lib === "X") return null;
      if (lib === "Y" && q.badContinue) throw { kind: "Unreadable" };
      return id(lib);
    case "list_papers":
      if (q.first && lib === "X") return [];
      if (lib === "X" && q.removed) return [];
      if (q.flow && lib === "X") {
        const groups = q.kind.startsWith("group") && !q.deleted ? ["G"] : [];
        return [{ ...paper(lib), groups }, { ...paper(lib), id: "B", bib: { title: "X-other", authors: [] }, groups }];
      }
      if (lib === "X" && q.old) { q.sent = true; return q.old.promise; }
      if (lib === "Y" && q.hold) { q.waiting = true; return q.hold.promise; }
      if (q.fail > 0) { q.fail--; throw { kind: "Unreadable" }; }
      return [paper(lib)];
    case "restore_backup_from_picker":
      q.restores++;
      q.request = args;
      if (q.kind === "first-cancel") return { cancelled: true };
      if (q.kind === "first-sync") throw { kind: "RestoreGotSyncPackage" };
      if (q.kind === "first-bad") throw { kind: "NotBackupFile" };
      if (q.kind === "cancel") return { cancelled: true };
      if (q.kind === "sync") throw { kind: "RestoreGotSyncPackage" };
      if (q.kind === "invalid") throw { kind: "NotBackupFile" };
      q.lib = lib === "Y" && q.ink ? "X2" : "Y";
      return { cancelled: false, kind: "backup", files: 1, bytes: 1711, problems: 0, mismatches: 0,
        openingId: "opening-" + q.lib, oldPath: q.first ? null : "/mock/X", newPath: q.epoch ? "/mock/X" : "/mock/Y" };
    default: throw Error("synthetic IPC unavailable: " + cmd);
  }
});

const root = createRoot(get("#root"));
// 舊命令已送，成功與拒絕都不得帶出下一筆。兩庫刻意都有 B，但內容不同。
const violations = [];
async function suspendInfo(kind) {
  get('button[aria-label="' + t("home.row.menu", { title: "X-other" }) + '"]').click();
  await settle();
  await click("info.title");
  if (kind.startsWith("toggle")) {
    get('.switch-row input[type=checkbox]').click();
    await settle();
  } else {
    if (kind.startsWith("material")) {
      get(".info-materials button").click();
      await settle();
    } else {
      const title = get(".field .input");
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(title), "value").set.call(title, "edited");
      title.dispatchEvent(new Event("input", { bubbles: true }));
      await settle();
      await click("common.save");
      q.waitBib = true;
    }
    await click("common.undo");
  }
  check(!!q.infoWait, "X detail command sent: " + q.infoWait);
  history.back();
  await settle();
}

async function flow(kind) {
  const local = kind.includes("-local");
  const share = kind.startsWith("share");
  let job;
  if (q.detail) await suspendInfo(kind);
  else if (kind.startsWith("queued")) {
    q.size = Promise.withResolvers();
    job = withPdf("A", "M", async () => true, () => q.lib !== "X").catch(() => false);
    await settle();
    check(q.log.includes("material_size"), "PDF size requested in X");
  } else if (kind.startsWith("bulk")) {
    const row = get(".paper-main");
    row.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    await tick(620);
    row.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    row.click(); // 長按放開產生的點擊
    get('.paper-main[aria-checked="false"]').click();
    await settle();
    await click("select.more");
    await click("info.markRead");
    await click("common.undo");
    check(q.writes.join() === "X:A:true,X:B:true,X:A:false", "A/B marked, undo A pending");
  } else if (kind.startsWith("group")) {
    await click("home.menu");
    get('button[aria-label="' + t("sidebar.groupMenu", { name: "X-group" }) + '"]').click();
    await settle();
    await click("group.delete");
    await click("common.undo");
    if (history.state.depth) { history.back(); await settle(); }
    check(q.writes.join() === "X:A:member", "group recreated, first member pending");
  } else if (kind.startsWith("batch")) {
    [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === t("add.batch.removeAdded", { n: 2 })).click();
    await settle();
    await click("common.undo");
    check(q.writes.join() === "X:A:restore", "shared batch undo A pending");
  } else check(q.log.includes("shared_pending"), "shared_pending sent");

  if (local) {
    window.dispatchEvent(new Event("focus"));
    await settle();
    check(q.log.includes("library_rescan"), "same-library refresh");
  } else {
    await click("home.menu");
    await click("settings.title");
    await click("backup.restore");
    q.fail = 1;
    await click("backup.confirm.go");
    check(q.lib === "Y" && !q.fail && !!get(".restore-gate [role=alert]"), "Y receipt, snapshot failed");
  }
  const before = q.log.length;
  if (job) {
    if (kind.endsWith("-reject")) q.size.reject({ kind: "Unreadable" });
    else q.size.resolve(512);
    await job;
  } else if (kind.endsWith("-stale")) q.block.reject({ kind: "StaleLibrary" });
  else if (kind.endsWith("-reject")) q.block.reject({ kind: "Unreadable" });
  else q.block.resolve(share ? 1 : q.delayedValue);
  await settle();
  // 橋接器 ondevice_next 屬應用全域，不是文獻庫命令。
  const resumed = q.log.slice(before).filter((cmd) => cmd !== "ondevice_next");
  if (kind.endsWith("-stale")) {
    const emitted = resumed.filter((cmd) => ["set_read", "reading_progress", "library_status"].includes(cmd));
    check(!emitted.length, "no late continuation after StaleLibrary: " + emitted.join());
  } else if (local) {
    const expected = share ? "add_shared_papers" : q.detail ? "update_bib" : "set_read";
    check(resumed.includes(expected), "same X continues");
  } else {
    const evidence = kind + " after Y: " + JSON.stringify({ resumed, writes: q.writes });
    if (resumed.length) violations.push(evidence);
    else check(true, evidence);
    await click("common.retry");
    check(current() === "Synthetic-Y" && q.restores === 1 && result(), "same-id B belongs to Y");
  }
}

// 這層只核對真正 App 送出的選檔意圖與接管；不替原生判定無庫或決定目的地。
async function firstRestore(kind) {
  q.first = kind === "first-empty" ? "ready" : kind === "first-lost" ? "access_lost" :
    kind === "first-missing" ? "missing" : "not_created";
  q.shared = kind === "first-shared";
  flushSync(() => root.render(<App key={kind} />));
  await settle();
  await click("home.menu");
  await click("settings.title");
  await click("backup.restore");
  if (q.first === "access_lost" || q.first === "missing") {
    check(!named("backup.confirm.go") && !q.restores && !result(), "not a first library");
    return;
  }
  const dialog = [...document.querySelectorAll('[role="dialog"]')].find((el) => el.contains(named("backup.confirm.go")));
  check(!!dialog && !q.restores, "confirmation before picker");
  const empty = q.first === "ready";
  const dest = q.shared ? "shared" : "private";
  if (!empty) {
    check(dialog.textContent.includes(t("settings.library." + dest)), "destination shown: " + dest);
    check(q.shared || dialog.textContent.includes(t("settings.library.privateNote")), "uninstall warning if private");
  }
  if (kind === "first-back") await click("common.cancel");
  else await click("backup.confirm.go");
  check(!q.log.some((c) => /library_create|library_join|open_all_files/.test(c)), "no create, join or access escalation");
  if (kind === "first-back") {
    check(!q.restores && !result(), "close without picker");
    return;
  }
  check(q.restores === 1 && q.request?.openingId === (empty ? "opening-X" : null) &&
    q.request?.storageIfNone === (empty ? null : dest), "exactly one targeted request");
  if (["first-cancel", "first-sync", "first-bad"].includes(kind)) {
    // 啟動時背景整理也會呼叫 list_papers；核對選檔返回後有沒有觸發接管。
    const after = q.log.slice(q.log.indexOf("restore_backup_from_picker") + 1);
    check(q.lib === "X" && !result() && !current() && !after.includes("library_status"), "no switch");
  } else {
    check(result() && current() === "Synthetic-Y", "new receipt and catalog");
  }
}
async function run(kind) {
  q = { kind, lib: "X", restores: 0, fail: 0, log: [], reads: [], same: kind === "same-id" };
  if (kind.startsWith("first-")) return firstRestore(kind);
  if (/^(bulk|share|batch|group|queued|info|toggle|material)/.test(kind)) {
    q.flow = true;
    if (/^(info|toggle|material)/.test(kind)) {
      q.detail = { paper: { ...paper("X"), id: "B", bib: { title: "X-other", authors: [] },
        materials: [{ id: "T", role: "translation", form: "pdf" }] }, token: "mock" };
    }
    q.writes = [];
    q.block = Promise.withResolvers();
  }
  if (q.same) {
    q.sentLinks = 0;
    q.oldLinks = [Promise.withResolvers(), Promise.withResolvers()];
    q.gotos = [];
    q.prefs = Promise.withResolvers();
  }
  if (kind.startsWith("ink-")) {
    q.epoch = true;
    q.ink = [];
    q.files = [];
    q.exportReads = 0;
    q.block = Promise.withResolvers();
  }
  if (kind.startsWith("reader") || q.ink) {
    q.pdf = blankPdf();
    q.positions = [];
    q.opens = [];
    if (kind === "reader-open-switch") q.openGate = Promise.withResolvers();
  }
  if (kind === "late-notice") q.notice = Promise.withResolvers();
  if (kind === "mismatch") q.wrongPath = true;
  if (kind.startsWith("epoch-")) { q.epoch = true; q.wrongOpening = true; q.writes = []; }
  flushSync(() => root.render(<App key={kind} />));
  await settle();
  check(current() === "Synthetic-X", "initial X");
  if (q.ink) return inkFlow();
  if (q.pdf) return readThenRestore(kind === "reader-local");
  if (q.flow) return flow(kind);
  const oldCard = get(".cont-card");
  const bounds = oldCard.getBoundingClientRect();
  const oldPosition = () => document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2);
  check(oldCard.contains(oldPosition()), "X card hit target");
  if (kind === "same-library") {
    q.fail = 1;
    window.dispatchEvent(new Event("focus"));
    await settle();
    check(!q.fail && current() === "Synthetic-X" && !!named("common.retry"), "stale X stays usable");
    return;
  }
  if (q.same || kind === "late") {
    q.old = Promise.withResolvers();
    window.dispatchEvent(new Event("focus"));
    await settle();
    check(q.sent && (!q.same || q.sentLinks === 2), "X reads already in flight");
  }
  if (kind === "late-undo") {
    q.undo = Promise.withResolvers();
    get('button[aria-label="' + t("home.row.menu", { title: "Synthetic-X" }) + '"]').click();
    await settle();
    await click("paper.remove");
    await click("common.undo");
    check(q.removed === "X" && q.undoId === "X", "X undo sent before switch");
  }
  await click("home.menu");
  await click("settings.title");
  await click("backup.restore");
  if (kind === "open") q.fail = 1;
  if (kind === "retry" || kind === "late" || q.undo || q.same) q.hold = Promise.withResolvers();
  await click("backup.confirm.go");
  check(q.restores === 1, "one picker");
  if (["cancel", "sync", "invalid"].includes(kind)) {
    check(q.lib === "X" && current() === "Synthetic-X" && !result(), "no switch or lock");
    return;
  }
  if (q.epoch) {
    check(!!get(".restore-gate [role=alert]") && !result() && !current(), "same path/ID but wrong or missing opening locked");
    q.wrongOpening = false;
    await click("common.retry");
  }
  if (kind === "mismatch") {
    check(!!get(".restore-gate [role=alert]") && !result() && !current(), "wrong library status cannot unlock");
    q.wrongPath = false;
    q.badContinue = true;
    await click("common.retry");
    check(!!get(".restore-gate [role=alert]") && !result() && !current(), "continue_reading is required");
    q.badContinue = false;
    await click("common.retry");
  }
  if (kind === "open") {
    check(q.lib === "Y" && !q.fail, "Y list failed");
    if (result()) {
      await click("common.confirm");
      history.back();
      await settle();
    }
    if (oldCard.isConnected) {
      const b = oldCard.getBoundingClientRect();
      const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      check(oldCard.contains(hit), "old X card still a hit target: " + hit?.className);
      hit.click();
    } else oldPosition()?.click();
    await settle();
    check(!q.reads.length && !oldCard.isConnected && !!get(".restore-gate [role=alert]"), "blocked reader after failure; observed get_paper ids=" + q.reads.join(","));
    return;
  }
  if (q.hold) {
    check(q.waiting && q.lib === "Y", "native Y acknowledged, list pending");
    check(!oldCard.isConnected && !get(".home") && !result() && !!get(".restore-gate [role=status]"), "loading isolates X");
    const hold = q.hold;
    q.hold = null;
    hold.reject({ kind: "Unreadable" });
    await settle();
    const locked = () => !get(".home") && !get(".cont-card") && !result() && !!get(".restore-gate [role=alert]") && !!named("common.retry");
    check(locked(), "first failure stays locked");
    if (q.undo) {
      const before = q.log.filter((cmd) => cmd === "library_status").length;
      q.undo.reject({ kind: "Unreadable" });
      await settle();
      check(locked() && q.log.filter((cmd) => cmd === "library_status").length === before, "old undo failure cannot retry Y or reopen X");
    }
    if (kind === "late") {
      q.old.resolve([paper("X")]);
      await settle();
      check(locked(), "late X while locked cannot unlock");
    }
    const depth = history.state?.depth;
    oldCard.click();
    oldPosition()?.click();
    await settle();
    check(locked() && history.state?.depth === depth, "old target cannot route");
    history.back();
    await settle();
    check(locked(), "back cannot reveal X");
    q.fail = 1;
    await click("common.retry");
    check(!q.fail && locked() && q.restores === 1, "second failure stays locked");
    await click("common.retry");
  }
  check(q.lib === "Y" && current() === "Synthetic-Y" && result() && q.restores === 1, "Y and receipt without another restore");
  await click("common.confirm");
  history.back();
  await settle();
  if (q.same) {
    q.old.resolve([paper("X")]);
    q.oldLinks[0].resolve("paperreader://open?paper=common&page=9");
    q.prefs.resolve({ ...DEFAULT_PREFS, organize_paused: true, open_to: "last" });
    await settle();
    check(q.reads.length === 0 && !q.gotos.length, "late X prefs and link cannot open Y");
  }
  if (q.notice) {
    q.notice.resolve({ settingsRecovered: true });
    await settle();
  }
  check(current() === "Synthetic-Y" && !get("#root").textContent.includes("Synthetic-X") && history.state?.depth === 0, "only Y home; depth=" + history.state?.depth);
  if (q.epoch) {
    get('button[aria-label="' + t("home.row.menu", { title: "Synthetic-Y" }) + '"]').click();
    await settle();
    await click("info.markRead");
    check(q.writes.join() === "Y:common:true", "fresh Y action works");
  }
  if (q.same) {
    q.newLink = "paperreader://open?paper=common&page=4";
    window.dispatchEvent(new Event("focus"));
    await settle();
    check(q.reads.join() === "common" && history.state.depth === 1, "new link opens Y reader");
    q.oldLinks[1].resolve("paperreader://open?paper=common&page=12");
    await settle();
    check(!q.gotos.length, "late same-id X link cannot dispatch pr-goto");
    q.newLink = "paperreader://open?paper=common&page=6";
    window.dispatchEvent(new Event("focus"));
    await settle();
    check(q.gotos.join() === "6", "fresh Y link dispatches pr-goto");
  }
}
async function main() {
  const suites = {
    first: ["first-private", "first-shared", "first-back", "first-cancel", "first-sync", "first-bad", "first-lost", "first-missing", "first-empty"],
    ink: ["ink-local-ok", "ink-local-fail", "ink-local-stale", "ink-locked-ok", "ink-locked-fail"],
    inkSwitch: ["ink-live-ok", "ink-live-fail", "ink-aba-ok", "ink-aba-fail"],
    inkExport: ["ink-export-ok", "ink-export-stale", "ink-print-ok", "ink-print-stale"],
    opening: ["epoch-change", "epoch-missing", "bulk-local-stale", "toggle-local-stale", "reader-stale"],
    detail: ["info-local", "info", "info-reject", "material", "material-reject", "toggle", "toggle-reject"],
    reader: ["reader-local", "reader", "reader-open-stale", "reader-open-switch"],
    flows: ["bulk-local", "bulk-local-reject", "bulk", "bulk-reject", "share-local", "share", "share-reject"],
    batches: ["group", "group-reject", "batch", "batch-reject", "queued", "queued-reject"],
    controls: ["success", "cancel", "sync", "invalid", "same-library", "open"],
    handoff: ["retry", "same-id", "partial", "mismatch"],
    late: ["late", "late-notice", "late-undo"],
  };
  for (const kind of suites[location.hash.slice(1)]) {
    await run(kind);
    flushSync(() => root.render(null));
    await tick(80);
    post("RUNNING");
  }
  post(violations.length ? violations.join("\n") : "PASS");
}
main().catch((e) => post(String(e) + " | " + q.log.join(",") + " | " + document.body.innerText.slice(0, 300)));
