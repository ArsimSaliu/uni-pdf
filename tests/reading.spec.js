// Tests for "Bold word starts", the bionic-style reading aid.
const { test, expect } = require('@playwright/test');
const path = require('path');

const APP = '/app/?nosw';
const EXPORTED = path.join(__dirname, '..', 'site', 'assets', 'example-export.pdf');

async function openDemo(page) {
  await page.goto(APP);
  await page.click('#btnSample');
  await expect(page.locator('#pageCount')).toHaveText('6');
  await expect(page.locator('.page[data-page="1"] .textLayer span').first()).toBeVisible();
}

async function gotoPage(page, n) {
  await page.fill('#pageInput', String(n));
  await page.press('#pageInput', 'Enter');
  await expect(page.locator(`.page[data-page="${n}"] .textLayer span`).first()).toBeAttached();
  await expect(page.locator('#sbPageNum')).toHaveText(String(n));
}

// How much ink is on a page: the number of dark pixels on its canvas.
const ink = (page, n) => page.evaluate((n) => {
  const c = document.querySelector(`.page[data-page="${n}"] canvas`);
  if (!c) return -1;
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let dark = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] < 240) dark++;
  return dark;
}, n);

const annotations = (page) => page.evaluate(() => new Promise((resolve, reject) => {
  const r = indexedDB.open('lecture-pdf-notes');
  r.onerror = reject;
  r.onsuccess = () => {
    const q = r.result.transaction('docs').objectStore('docs').getAll();
    q.onsuccess = () => { r.result.close(); resolve(q.result[0].annotations); };
  };
}));

async function highlight(page, needle) {
  await page.evaluate((needle) => {
    const s = [...document.querySelectorAll('.page[data-page="2"] .textLayer span')].find((x) => x.textContent.includes(needle));
    const t = s.firstChild;
    const i = t.data.indexOf(needle);
    const r = document.createRange();
    r.setStart(t, i);
    r.setEnd(t, i + needle.length);
    getSelection().removeAllRanges();
    getSelection().addRange(r);
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, shiftKey: true }));
  }, needle);
  await expect(page.locator('#selToolbar')).toBeVisible();
  await page.click('#selToolbar .swatch[data-color="yellow"]');
}

test('word-start rule: short words get one letter, numbers stay plain', async ({ page }) => {
  await page.goto(APP);
  const r = await page.evaluate(() => {
    const B = window.BoldStarts;
    const kinds = (w) => [...w].map(B.kindOf);
    return {
      lens: [1, 2, 3, 4, 5, 10].map(B.prefixLen),
      word: B.emphasis(kinds('process')),
      umlaut: B.emphasis(kinds('Übung')),
      greek: B.emphasis(kinds('λόγος')),
      number: B.emphasis(kinds('2026')),
      ordinal: B.emphasis(kinds('3rd')),
      pua: B.kindOf(''),
    };
  });
  expect(r.lens).toEqual([1, 1, 1, 2, 2, 4]);
  expect(r.word).toEqual([0, 1, 2]);
  expect(r.umlaut).toEqual([0, 1]);
  expect(r.greek).toEqual([0, 1]);
  expect(r.number).toEqual([]);
  expect(r.ordinal).toEqual([]);
  expect(r.pua).toBe('letter');
});

test('toggle from the menu, the B key and the palette, and it is remembered', async ({ page }) => {
  await openDemo(page);
  const toggle = page.locator('#boldStartsToggle');
  await page.click('#btnMore');
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('#moreMenu')).toBeVisible(); // stays open while choosing
  await page.keyboard.press('Escape');

  await page.reload();
  await expect(page.locator('#pageCount')).toHaveText('6');
  await expect(toggle).toHaveAttribute('aria-checked', 'true');

  await page.keyboard.press('b');
  await expect(toggle).toHaveAttribute('aria-checked', 'false');

  await page.keyboard.press('Control+k');
  await page.fill('#cmdkInput', 'bold word');
  await page.keyboard.press('Enter');
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
});

test('word starts are drawn heavier on the slide and back to normal when off', async ({ page }) => {
  await openDemo(page);
  await gotoPage(page, 2);
  const before = await ink(page, 2);
  expect(before).toBeGreaterThan(0);
  await page.keyboard.press('b');
  await expect.poll(() => ink(page, 2)).toBeGreaterThan(before * 1.05);
  await page.keyboard.press('b');
  await expect.poll(() => ink(page, 2)).toBe(before);
});

test('highlights land in exactly the same place with the mode on or off', async ({ page }) => {
  await openDemo(page);
  await gotoPage(page, 2);
  await highlight(page, 'program in execution');
  await expect(page.locator('.page[data-page="2"] .hl')).toHaveCount(1);

  const before = await ink(page, 2);
  await page.keyboard.press('b');
  await expect.poll(() => ink(page, 2)).toBeGreaterThan(before);
  await expect(page.locator('.page[data-page="2"] .textLayer span').first()).toBeAttached();
  await highlight(page, 'program in execution');
  await expect(page.locator('.page[data-page="2"] .hl')).toHaveCount(2);
  await expect(page.locator('#saveState')).toHaveText('Saved ✓');

  const saved = await annotations(page);
  expect(saved).toHaveLength(2);
  expect(saved[1].rects).toEqual(saved[0].rects);
  expect(saved[1].text).toBe(saved[0].text);
});

test('toggling while text is selected drops the selection instead of keeping a stale one', async ({ page }) => {
  await openDemo(page);
  await gotoPage(page, 2);
  await page.evaluate(() => {
    const s = [...document.querySelectorAll('.page[data-page="2"] .textLayer span')].find((x) => x.textContent.includes('context switch'));
    const r = document.createRange();
    r.selectNodeContents(s);
    getSelection().removeAllRanges();
    getSelection().addRange(r);
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, shiftKey: true }));
  });
  await expect(page.locator('#selToolbar')).toBeVisible();
  await page.keyboard.press('b');
  await expect(page.locator('#selToolbar')).toBeHidden();
  expect(await page.evaluate(() => getSelection().isCollapsed)).toBe(true);
});

test('works on a PDF with embedded fonts', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(APP);
  await page.setInputFiles('#fileInput2', EXPORTED);
  await expect(page.locator('.page[data-page="1"] canvas')).toBeAttached();
  await expect(page.locator('.page[data-page="1"] .textLayer span').first()).toBeAttached();
  const before = await ink(page, 1);
  await page.keyboard.press('b');
  await expect.poll(() => ink(page, 1)).toBeGreaterThan(before);
  expect(errors).toEqual([]);
});
