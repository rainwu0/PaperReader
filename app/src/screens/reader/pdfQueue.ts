// 閱讀畫面「下一頁畫哪一頁」的挑法（`pdfView.ts` 分出來的一塊）：只做算術，不碰畫面。
//
// 每次要畫的時候照現在的捲動位置挑一頁：在範圍內（畫面加上下各 `margin`）、還沒畫好的，
// 畫面裡的先於預先畫的；同一組裡離畫面中間近的先畫，一樣近時順著捲動的方向。
// 不留一條會過期的佇列：快速滑過去的頁不會排在眼前那一頁前面，也不會被畫完才發現已經不需要。

/** 排好的頁：依頁序，頂端由上而下遞增。 */
export interface QueueLayout {
  count: number;
  /** 第 `i` 頁（從 0 起）的頂端與高度（CSS 像素）。 */
  top: (i: number) => number;
  height: (i: number) => number;
}

/** 範圍 [`first`, `last`]（含頭尾）；範圍裡沒有頁時 `first` 大於 `last`。 */
export interface PageSpan {
  first: number;
  last: number;
}

/** 與 [`from`, `to`] 有重疊的頁：頂端遞增，所以兩端用二分搜尋找。 */
export function spanAt(p: QueueLayout, from: number, to: number): PageSpan {
  let lo = 0;
  let hi = p.count;
  // 第一頁：底端不低於 from
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (p.top(m) + p.height(m) < from) lo = m + 1;
    else hi = m;
  }
  const first = lo;
  hi = p.count;
  // 最後一頁的下一頁：頂端高於 to
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (p.top(m) <= to) lo = m + 1;
    else hi = m;
  }
  return { first, last: lo - 1 };
}

/**
 * 下一頁要畫哪一頁（頁序從 0 起）；範圍內沒有要畫的交回 `null`。
 * `need(i)` 回答這一頁要不要（還沒畫好、或比例不對、而且沒有剛失敗過）。`dir` 是捲動的方向：1 往下、-1 往上、0 不知道。
 */
export function pickNext(
  p: QueueLayout,
  need: (i: number) => boolean,
  view: { top: number; height: number },
  margin: number,
  dir: -1 | 0 | 1,
): number | null {
  const bottom = view.top + view.height;
  const { first, last } = spanAt(p, view.top - margin, bottom + margin);
  const center = view.top + view.height / 2;
  let best: number | null = null;
  let bestKey: number[] = [];
  for (let i = first; i <= last; i++) {
    if (!need(i)) continue;
    const y0 = p.top(i);
    const y1 = y0 + p.height(i);
    const mid = (y0 + y1) / 2;
    const inView = y1 >= view.top && y0 <= bottom;
    const ahead = dir === 0 || (dir > 0 ? mid >= center : mid <= center);
    // 先是畫面裡的，再是預先畫的；預先畫的裡順著捲動方向的先於反方向的；然後離中間近的先；一樣近時順著方向
    const key = [inView ? 0 : 1, inView || ahead ? 0 : 1, Math.abs(mid - center), ahead ? 0 : 1];
    if (best === null || before(key, bestKey)) {
      best = i;
      bestKey = key;
    }
  }
  return best;
}

/** 兩組排序用的數字，由前往後比；`a` 排在 `b` 前面時是真。 */
function before(a: readonly number[], b: readonly number[]): boolean {
  for (let k = 0; k < a.length; k++) {
    const x = a[k] ?? 0;
    const y = b[k] ?? 0;
    if (x !== y) return x < y;
  }
  return false;
}
