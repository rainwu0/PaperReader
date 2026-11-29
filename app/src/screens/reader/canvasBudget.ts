// 畫布的像素預算（`pdfView.ts` 與 `pdfInk.ts` 共用）：一頁的畫布最多幾個像素、超過時降到幾倍的清晰度。只做算術。

/**
 * 一頁畫布最多幾個像素（超過就降低清晰度）。放大後上下預先畫的幾頁加起來很重（1,200 萬像素每頁約 48 MB）；
 * PDF.js 官方檢視器在手機上限 524 萬（`web/app_options.js` 的 `maxCanvasPixels`，再用局部的細節畫布補清晰度）。
 * 這裡沒有局部畫布，取 800 萬：放大到 2.5 倍仍接近螢幕的像素比，4 倍時略降。頁面畫布與筆跡畫布都照這個上限。
 */
export const MAX_CANVAS_PIXELS = 8_000_000;

/** 畫布的像素比降一次減多少、最低到多少。 */
const DPR_STEP = 0.25;
const DPR_MIN = 0.5;

/**
 * 寬 `w`、高 `h`（CSS 像素）的畫布，從像素比 `dpr` 開始，超過 `budget` 像素就一次減一階，直到放得下（或到最低）。
 * 交回最後的像素比與畫布的像素尺寸。
 */
export function fitDpr(w: number, h: number, dpr: number, budget: number = MAX_CANVAS_PIXELS): { dpr: number; width: number; height: number } {
  let d = dpr;
  while (w * d * h * d > budget && d > DPR_MIN) d -= DPR_STEP;
  return { dpr: d, width: Math.floor(w * d), height: Math.floor(h * d) };
}
