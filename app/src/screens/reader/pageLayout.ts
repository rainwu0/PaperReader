// 每頁各自的尺寸（`pdfView.ts` 分出來的一塊）：混合頁面尺寸（橫向頁、附錄的大圖）的 PDF，
// 每頁用自己的寬高，不是都用第一頁的。只做算術，不碰畫面。

/** 一頁在縮放 1 倍時的大小（PDF 的點，已經照頁面的旋轉換過）。 */
export interface PageSize {
  w: number;
  h: number;
}

/** 一頁的頁框大小（CSS 像素）；`scale` 是一個 PDF 點對應幾個 CSS 像素。 */
export function boxSize(size: PageSize, scale: number): { width: number; height: number } {
  return { width: size.w * scale, height: size.h * scale };
}

/** 兩份頁面尺寸每一頁都相同（誤差 0.5 點以內）：相同就不必重排。 */
export function sameSizes(a: readonly PageSize[], b: readonly PageSize[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((s, i) => Math.abs(s.w - (b[i]?.w ?? NaN)) < 0.5 && Math.abs(s.h - (b[i]?.h ?? NaN)) < 0.5);
}
