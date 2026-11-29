// 一頁的文字只向 worker 取一次：文字層串流經過的文字（`streamTextContent`，不帶標記內容）與逐篇處理、
// 雙擊放大、可點區域讀的那份（`getTextContent` 帶標記內容）轉成的 `toRawItems` 逐項相同，
// 帶蓋住範圍（產生的譯本 PDF）時也相同。
// 執行：node --test scripts/textcollect-test.mjs（在 app 底下）

import assert from "node:assert/strict";
import { test } from "node:test";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { filterChunk } from "../src/translate/textFilter.ts";

/** `translate/extract.ts` 的 `toRawItems`（那個檔引了開 PDF 的模組，Node 直接載入不了）：只留有文字的項目與它要的欄位。 */
function toRawItems(content) {
  const items = [];
  for (const it of content.items) {
    if (typeof it === "object" && it !== null && "str" in it) {
      items.push({ str: it.str, transform: it.transform, width: it.width, height: it.height, fontName: it.fontName, hasEOL: it.hasEOL });
    }
  }
  return items;
}

/** 兩頁的 PDF：第一頁帶標記內容（BDC / EMC，巢狀、有 MCID），第二頁沒有；兩種字型、字體大小，換行與同一行的多段。 */
function build() {
  const objs = [];
  const add = (body) => objs.push(body) && objs.length;
  const catalog = add(null);
  const pages = add(null);
  const f1 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const f2 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman >>");
  const page1 = [
    "/P <</MCID 0>> BDC",
    "BT /F1 12 Tf 50 750 Td (Marked heading) Tj ET",
    "/Span <</MCID 1>> BDC BT /F2 9 Tf 50 720 Td 11 TL (first line of text) Tj T* (second line of text) Tj T* [(kerned ) -120 (words) 60 ( here)] TJ ET EMC",
    "EMC",
    "/Artifact BMC BT /F1 8 Tf 50 40 Td (page 1) Tj ET EMC",
    "BT /F2 9 Tf 300 720 Td (right column) Tj 0 -11 Td (more right) Tj ET",
  ].join("\n");
  const page2 = ["BT /F1 10 Tf 60 700 Td 12 TL (plain page line one) Tj T* (plain page line two) Tj ET", "BT /F2 7 Tf 60 500 Td (small print) Tj ET"].join("\n");
  const kids = [];
  for (const text of [page1, page2]) {
    const c = add(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${c} 0 R >>`));
  }
  objs[pages - 1] = `<< /Type /Pages /Count 2 /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] >>`;
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pages} 0 R >>`;
  let out = "%PDF-1.7\n";
  const offsets = [];
  objs.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, "latin1"));
}

async function open() {
  const url = new URL("../node_modules/pdfjs-dist/standard_fonts/", import.meta.url).href;
  return pdfjs.getDocument({ data: build(), standardFontDataUrl: url, useWorkerFetch: false, isEvalSupported: false, verbosity: 0 }).promise;
}

/** 讀完一個串流，交回每一段（`chunk.items`）接起來的項目。 */
async function drain(stream, onChunk = (c) => c) {
  const reader = stream.getReader();
  const items = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const c = onChunk(value);
    for (const it of c.items) items.push(it);
  }
  return items;
}

test("文字層串流收到的文字，和 getTextContent 帶標記內容讀到的，轉成的項目逐項相同", async () => {
  const doc = await open();
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const whole = toRawItems(await page.getTextContent({ includeMarkedContent: true }));
    const streamed = toRawItems({ items: await drain(page.streamTextContent({})) });
    assert.ok(whole.length > 0, `第 ${n} 頁有文字`);
    assert.deepEqual(streamed, whole, `第 ${n} 頁`);
  }
  await doc.loadingTask.destroy();
});

test("第一頁真的有標記內容（測試不是空轉）", async () => {
  const doc = await open();
  const page = await doc.getPage(1);
  const content = await page.getTextContent({ includeMarkedContent: true });
  const marked = content.items.filter((it) => !("str" in it));
  assert.ok(marked.length >= 2, `標記項目 ${marked.length} 個`);
  await doc.loadingTask.destroy();
});

test("產生的譯本 PDF 蓋住一塊範圍時：串流過濾後收到的，和整份讀到再過濾的逐項相同", async () => {
  const doc = await open();
  // 蓋住第一頁右欄那兩行
  const covers = [[290, 700, 420, 740]];
  const page = await doc.getPage(1);
  const content = await page.getTextContent({ includeMarkedContent: true });
  const whole = toRawItems({ items: filterChunk(content, covers, []).items });
  const stack = [];
  const streamed = toRawItems({ items: await drain(page.streamTextContent({ includeMarkedContent: true }), (c) => filterChunk(c, covers, stack)) });
  assert.deepEqual(streamed, whole);
  const all = toRawItems(content);
  assert.ok(whole.length < all.length, "有東西被蓋掉");
  await doc.loadingTask.destroy();
});
