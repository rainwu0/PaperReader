// 每頁各自尺寸的算法（`src/screens/reader/pageLayout.ts`）的測試。
// 執行：node --test scripts/pagelayout-test.mjs（在 app 底下）

import assert from "node:assert/strict";
import { test } from "node:test";
import { boxSize, sameSizes } from "../src/screens/reader/pageLayout.ts";

const A4 = { w: 595, h: 842 };
const LAND = { w: 842, h: 595 };

test("頁框大小：寬高各乘上比例，橫向頁照自己的寬高", () => {
  assert.deepEqual(boxSize(A4, 2), { width: 1190, height: 1684 });
  assert.deepEqual(boxSize(LAND, 0.5), { width: 421, height: 297.5 });
});

test("尺寸相同不必重排（誤差 0.5 點內）；一頁不同就要；頁數不同就要", () => {
  assert.equal(sameSizes([A4, A4], [A4, { w: 595.2, h: 841.9 }]), true);
  assert.equal(sameSizes([A4, A4], [A4, LAND]), false);
  assert.equal(sameSizes([A4], [A4, A4]), false);
  assert.equal(sameSizes([], []), true);
});
