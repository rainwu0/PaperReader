// 譯本 PDF 的產生工作：組裝在畫面這一側進行，所以放在整個應用共用的一處，離開「產生」畫面也會繼續。
//   - `startBuild`：開始（或重新）產生；一次只做一份，進行中再呼叫會被略過；
//   - `expectTranslation`：翻譯開始時呼叫，之後翻完（全部成功）就自動產生；取消、中途停下就不產生；
//   - 狀態用 `subscribeBuild`／`getBuild` 讀（畫面用 `useSyncExternalStore`）。

import { AppError, type ErrorKind, type PdfBuildScope, type TranslationScope } from "../api";
import { generateTranslationPdf, type GenerateOutcome, type GenerateStage } from "./generate";

export type BuildState =
  | { phase: "idle" }
  | { phase: "working"; paperId: string; overlayId: string; stage: GenerateStage; n: number; total: number; cancel: () => void }
  | { phase: "done"; paperId: string; overlayId: string; out: GenerateOutcome }
  | { phase: "failed"; paperId: string; overlayId: string; kind: ErrorKind };

const idle: BuildState = { phase: "idle" };
let state: BuildState = idle;
// 同一篇、同一疊加檔在還原前後可能同名。只接受目前這次工作的進度與回執。
let owner: { scope: PdfBuildScope; stopped: boolean } | null = null;
const listeners = new Set<() => void>();

/** 材料清單變了（產生好、更新了譯本 PDF）：首頁與閱讀畫面聽這個事件重新讀。 */
export const MATERIALS_CHANGED = "pr-materials-changed";

function set(next: BuildState) {
  if (next.phase === "idle") owner = null;
  state = next;
  for (const l of listeners) l();
}

export const getBuild = (): BuildState => owner?.scope.isCurrent() ? state : idle;

export function subscribeBuild(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export async function startBuild(scope: PdfBuildScope, paperId: string, overlayId: string): Promise<void> {
  if (!scope.isCurrent() || getBuild().phase === "working") return;
  const mine = { scope, stopped: false };
  owner = mine;
  const current = () => owner === mine && scope.isCurrent();
  const cancel = () => {
    if (current()) mine.stopped = true;
  };
  set({ phase: "working", paperId, overlayId, stage: "reading", n: 0, total: 0, cancel });
  try {
    const out = await generateTranslationPdf(scope, paperId, overlayId, {
      onStage: (stage) => {
        if (current() && state.phase === "working") set({ ...state, stage });
      },
      onPage: (n, total) => {
        if (current() && state.phase === "working") set({ ...state, n, total });
      },
      cancelled: () => mine.stopped || !current(),
    });
    if (!current()) return;
    if (out === null) {
      set(idle);
      return;
    }
    window.dispatchEvent(new CustomEvent(MATERIALS_CHANGED, { detail: { paperId } }));
    if (current()) set({ phase: "done", paperId, overlayId, out });
  } catch (e) {
    if (current()) set({ phase: "failed", paperId, overlayId, kind: e instanceof AppError ? e.kind : "Unknown" });
  } finally {
    if (owner === mine && !scope.isCurrent()) set(idle);
  }
}

// ---------- 翻完自動產生 ----------

// 每次只允許自己的回覆收尾；舊查詢不可關掉下一次期待。
let expecting: { timer: number; scope: TranslationScope } | null = null;

export function expectTranslation(scope: TranslationScope, paperId: string, materialId: string) {
  if (!scope.isCurrent()) return;
  if (expecting) window.clearTimeout(expecting.timer);
  const mine = { timer: 0, scope };
  expecting = mine;
  let gaps = 0;
  const close = () => {
    if (expecting === mine) {
      window.clearTimeout(mine.timer);
      expecting = null;
    }
  };
  const current = () => expecting === mine && scope.isCurrent();
  const schedule = () => {
    mine.timer = window.setTimeout(() => void tick(), 1500);
  };
  const tick = async () => {
    if (!current()) return close();
    let s;
    try {
      s = await scope.translateStatus();
    } catch {
      s = null;
    }
    if (!current()) return close();
    // 短暫查不到時留給登記接手；連續查不到則結束，不永久阻塞其他工作。
    if (!s) return ++gaps < 3 ? schedule() : close();
    if (s.paperId !== paperId || s.materialId !== materialId) return close();
    gaps = 0;
    if (s.state === "running") return schedule();
    close();
    if (s.state === "finished" && s.failed === 0 && s.total > 0 && s.done >= s.total && scope.isCurrent()) {
      void startBuild(scope, paperId, materialId);
    }
  };
  schedule();
}

export const isExpecting = () => expecting?.scope.isCurrent() ?? false;
