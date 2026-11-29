// 畫布的像素預算（`src/screens/reader/canvasBudget.ts`）的測試。
// 執行：node --test scripts/canvasbudget-test.mjs（在 app 底下）

import assert from "node:assert/strict";
import { test } from "node:test";
import { fitDpr, MAX_CANVAS_PIXELS } from "../src/screens/reader/canvasBudget.ts";

/** 參考算法：從 min(像素比, 3) 起，每次減 0.25 直到不超過上限。 */
function original(w, h, devicePixelRatio) {
  let dpr = Math.min(devicePixelRatio || 1, 3);
  while (w * dpr * h * dpr > MAX_CANVAS_PIXELS && dpr > 0.5) dpr -= 0.25;
  return { dpr, width: Math.floor(w * dpr), height: Math.floor(h * dpr) };
}

test("和參考的降階算法一致", () => {
  for (const [w, h, r] of [
    [396, 560, 2.625],
    [1584, 2240, 2.625],
    [800, 1131, 3],
    [595, 842, 1],
    [3000, 4000, 2],
    [100, 100, 0],
  ]) {
    assert.deepEqual(fitDpr(w, h, Math.min(r || 1, 3)), original(w, h, r));
  }
});

test("放得下就不降", () => {
  assert.equal(fitDpr(396, 560, 2.625).dpr, 2.625);
});

test("4 倍縮放：頁面與筆跡的畫布都不超過預算", () => {
  const page = fitDpr(1584, 2240, Math.min(2.625, 3));
  const ink = fitDpr(1584, 2240, Math.min(2.625, 2));
  assert.ok(page.width * page.height <= MAX_CANVAS_PIXELS);
  assert.ok(ink.width * ink.height <= MAX_CANVAS_PIXELS);
});

test("太大的頁最低降到 0.5", () => {
  const r = fitDpr(100000, 100000, 3);
  assert.equal(r.dpr, 0.5);
});
