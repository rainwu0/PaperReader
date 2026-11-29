// 閱讀畫面下一頁畫哪一頁的挑法（`src/screens/reader/pdfQueue.ts`）的測試。
// 執行：node --test scripts/pdfqueue-test.mjs（在 app 底下）

import assert from "node:assert/strict";
import { test } from "node:test";
import { pickNext, spanAt } from "../src/screens/reader/pdfQueue.ts";

/** n 頁、每頁高 h、頁距 gap，第一頁頂端在 gap。 */
function layout(n, h = 100, gap = 10) {
  return { count: n, top: (i) => gap + i * (h + gap), height: () => h };
}
const all = () => true;

test("範圍：與區間有重疊的頁，頭尾都含", () => {
  const p = layout(10); // 頁 i 占 [10 + 110i, 110 + 110i]
  assert.deepEqual(spanAt(p, 0, 5), { first: 0, last: -1 });
  assert.deepEqual(spanAt(p, 111, 230), { first: 1, last: 2 });
  // 剛好碰到頁緣算有重疊；頁距裡（110 到 120）兩頁都不在
  assert.deepEqual(spanAt(p, 110, 110), { first: 0, last: 0 });
  assert.deepEqual(spanAt(p, 111, 119), { first: 1, last: 0 });
  assert.deepEqual(spanAt(p, 1000, 5000), { first: 9, last: 9 });
  assert.deepEqual(spanAt(p, -50, 9), { first: 0, last: -1 });
  assert.deepEqual(spanAt(p, 5000, 6000), { first: 10, last: 9 });
});

test("沒有頁時沒有範圍、也挑不出頁", () => {
  const p = layout(0);
  assert.equal(pickNext(p, all, { top: 0, height: 500 }, 100, 0), null);
});

test("離畫面中間最近的先；沒要畫的頁跳過", () => {
  const p = layout(60); // 頁 i 的中間是 60 + 110i
  const view = { top: 3300, height: 500 }; // 中間 3550，最近的是頁 32（中間 3580）
  assert.equal(pickNext(p, all, view, 100, 0), 32);
  assert.equal(pickNext(p, (i) => i !== 32, view, 100, 0), 31);
});

test("不挑範圍外的頁", () => {
  const p = layout(60);
  const view = { top: 3300, height: 500 };
  // 範圍是 [3200, 3900]：頁 28 的底端 3190、頁 37 的頂端 4080 都在外面
  assert.equal(pickNext(p, (i) => i === 28 || i === 37, view, 100, 0), null);
});

test("畫面裡的先於預先畫的，即使預先畫的離中間較近", () => {
  // 一頁很高：畫面只看到它的下角，它的中間離畫面中間很遠；下一頁短，貼著畫面下緣、離中間近
  const tops = [0, 1000];
  const heights = [1000, 50];
  const p = { count: 2, top: (i) => tops[i], height: (i) => heights[i] };
  assert.equal(pickNext(p, all, { top: 900, height: 90 }, 200, 1), 0);
});

test("預先畫的：順著捲動方向的先；畫面裡一樣近時也順著方向", () => {
  const p = layout(10);
  // 畫面 [450, 550] 在頁 4 的中間（頁 4 占 [450, 550]，中間 500）；頁 3、5 與它等距
  const view = { top: 450, height: 100 };
  const only = (...xs) => (i) => xs.includes(i);
  assert.equal(pickNext(p, only(3, 5), view, 250, 1), 5);
  assert.equal(pickNext(p, only(3, 5), view, 250, -1), 3);
  // 不知道方向：同樣近時取頁序小的（穩定）
  assert.equal(pickNext(p, only(3, 5), view, 250, 0), 3);
  // 順著方向的比反方向的近一點也先
  assert.equal(pickNext(p, only(3, 6), view, 400, 1), 6);
  assert.equal(pickNext(p, only(3, 6), view, 400, -1), 3);
});

test("全部畫好或沒有要畫的：交回 null", () => {
  const p = layout(10);
  assert.equal(pickNext(p, () => false, { top: 0, height: 500 }, 100, 1), null);
});

test("快速滑過去之後：挑的是眼前的頁，不是先進來的頁", () => {
  const p = layout(60);
  // 一直滑到頁 40 附近停下：頁 10 到 39 都曾經在範圍裡，但現在範圍只剩頁 40 一帶
  const view = { top: 40 * 110, height: 300 };
  const n = pickNext(p, all, view, 180, 1);
  assert.ok(n !== null && n >= 39 && n <= 43, `挑到頁 ${n}`);
  const { first, last } = spanAt(p, view.top - 180, view.top + 300 + 180);
  assert.ok(n >= first && n <= last);
});
