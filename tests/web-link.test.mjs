// iPhone アプリの中に「Web版の授業スタジオ」へのリンクがあること（Web 版には出さないこと）を、画面を動かして確かめる。
// アプリの判定は、iPhone のネイティブ側が用意する通信の窓口（webkit.messageHandlers.bridge）を画面に用意してまねる。
// Apple の決まりに沿って、リンクに購入・価格を案内する言葉がないことも確かめる。Playwright がない環境では省略する。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let chromium = null;
try { ({ chromium } = require('playwright')); } catch { /* Playwright がない環境 */ }
const WEB = 'https://jugyo.example.invalid'; // テスト用の公開URL（実在しない）

test('iPhone アプリに Web版へのリンクがあり、Web 版には出ない', { skip: !chromium && 'Playwright がない', timeout: 240000 }, async () => {
  process.env.VITE_PUBLIC_URL = WEB; process.env.VITE_API_BASE = WEB;
  const { createServer } = await import('vite');
  const server = await createServer({ root: new URL('..', import.meta.url).pathname, server: { port: 0, host: '127.0.0.1' }, logLevel: 'silent' });
  await server.listen();
  const url = server.resolvedUrls.local[0];
  const browser = await chromium.launch();
  const open = async (app) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const page = await ctx.newPage();
    if (app) await page.addInitScript(() => { window.webkit = { messageHandlers: { bridge: { postMessage() {} } } }; });
    await page.route('**/api/**', (r) => r.fulfill({ json: r.request().method() === 'GET' ? { ai: false } : {} }));
    await page.goto(url);
    await page.fill('input[aria-label="お名前"]', 'テスト'); await page.check('input[type=checkbox]'); await page.click('text=無料ではじめる');
    await page.waitForSelector('footer');
    return { ctx, page };
  };
  try {
    const app = await open(true);
    // 画面下：Web版へのリンク（Safari で開く＝新しいウィンドウ）
    const foot = app.page.locator('footer [data-web-link]');
    assert.equal(await foot.count(), 1, '画面下に Web版へのリンクがない');
    assert.equal(await foot.getAttribute('href'), `${WEB}/#/`);
    assert.equal(await foot.getAttribute('target'), '_blank');
    // 「Web版の機能」の画面（ライブラリ）：Web版を開くボタン
    await app.page.goto(`${url}#/library`);
    await app.page.waitForSelector('text=この機能はWeb版でご利用いただけます');
    assert.equal(await app.page.locator('main [data-web-link]').getAttribute('href'), `${WEB}/#/`, 'ライブラリの行き先はトップページにする');
    // 設定：Web版の案内
    await app.page.goto(`${url}#/settings`);
    await app.page.waitForSelector('[data-web-card]');
    assert.equal(await app.page.locator('[data-web-card] [data-web-link]').getAttribute('href'), `${WEB}/#/`);
    // 購入・価格を案内する言葉がない
    for (const t of await app.page.locator('[data-web-link], [data-web-card]').allInnerTexts()) assert.doesNotMatch(t, /購入|価格|円|安く|課金/, `リンクの文言：${t}`);
    await app.ctx.close();

    const web = await open(false);
    assert.equal(await web.page.locator('[data-web-link]').count(), 0, 'Web 版にリンクが出ている');
    await web.page.goto(`${url}#/settings`); await web.page.waitForTimeout(500);
    assert.equal(await web.page.locator('[data-web-card]').count(), 0, 'Web 版に設定の案内が出ている');
    await web.ctx.close();
  } finally {
    await browser.close(); await server.close();
  }
});
