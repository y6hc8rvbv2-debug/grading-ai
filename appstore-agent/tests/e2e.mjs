// 画面の通しテスト：URL入力 → エージェント実行 → 編集 → 再生成 → ZIPダウンロード
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import handler, { parseHtml } from '../../api/appstore-analyze.js';
import { html } from './fixture.mjs';

const root = path.resolve(new URL('../..', import.meta.url).pathname);
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript' };
const server = http.createServer(async (req, res) => {
  if (req.url.startsWith('/api/appstore-analyze')) {
    let body = ''; for await (const c of req) body += c;
    const r = { status(c) { res.statusCode = c; return r; }, json(b) { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(b)); return r; }, setHeader: (k, v) => res.setHeader(k, v) };
    return handler({ method: req.method, headers: req.headers, body }, r);
  }
  const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/\/$/, '/index.html'));
  if (!p.startsWith(root) || !fs.existsSync(p)) { res.statusCode = 404; return res.end(); }
  res.setHeader('Content-Type', types[path.extname(p)] || 'application/octet-stream');
  fs.createReadStream(p).pipe(res);
}).listen(0);
const base = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch();
const page = await browser.newPage({ acceptDownloads: true });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
await page.route('**/api/appstore-analyze', async (route) => {
  const body = route.request().postData() || '';
  if (body.includes('localhost')) return route.continue();
  if (body.includes('broken')) return route.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ error: 'ページを読み取れませんでした' }) });
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
    ok: true, status: 200, https: true, requestedUrl: 'https://agent.example.com/', finalUrl: 'https://agent.example.com/',
    page: parseHtml(html, 'https://agent.example.com/'), manifest: { name: 'タスク自動化エージェント', icons: [] },
  }) });
});
await page.route('https://agent.example.com/**', (r) => r.fulfill({ status: 404 }));

const fail = (m) => { console.error('❌', m); process.exitCode = 1; };
await page.goto(base + '/appstore-agent/');
await page.fill('#url', 'https://agent.example.com/');
await page.click('#startBtn');
await page.waitForSelector('#dlCard:not(.hidden)', { timeout: 15000 });
const stepText = await page.locator('#steps').innerText();
console.log(stepText);
if (/❌/.test(stepText)) fail('失敗した工程があります');
if (!/8\/8 合格/.test(stepText)) fail('セルフテストが全合格でない');
if ((await page.inputValue('#f_appName')) !== 'タスク自動化エージェント') fail('アプリ名の自動入力');
console.log('スコア:', await page.locator('#scoreNum').innerText());

await page.fill('#f_appName', 'あ'.repeat(35));
await page.click('#regenBtn');
await page.waitForFunction(() => document.querySelector('#f_appName').value.length === 30, null, { timeout: 10000 });
console.log('✅ 再生成で30文字に自動修正');

const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#dlBtn')]);
const out = path.join(process.env.SHOT_DIR || '/tmp', dl.suggestedFilename());
await dl.saveAs(out);
console.log('✅ ダウンロード', dl.suggestedFilename(), fs.statSync(out).size, 'bytes');

await page.fill('#f_appName', 'タスク自動化エージェント');
await page.click('#regenBtn');
await page.waitForTimeout(800);
await page.setViewportSize({ width: 900, height: 1400 });
await page.screenshot({ path: path.join(process.env.SHOT_DIR || '/tmp', 'desktop.png'), fullPage: true });

// 読み取り失敗でも止まらずに最後まで進むか
await page.fill('#url', 'https://broken.example.com/');
await page.waitForTimeout(3100);
await page.click('#startBtn');
await page.waitForSelector('#dlCard:not(.hidden)', { timeout: 20000 });
console.log('✅ 読み取り失敗時も止まらず完走:', (await page.locator('#step_fetch .msg').innerText()).slice(0, 40));

const m = await browser.newPage({ viewport: { width: 390, height: 844 } });
await m.goto(base + '/appstore-agent/');
await m.screenshot({ path: path.join(process.env.SHOT_DIR || '/tmp', 'mobile.png') });
if (errors.length) fail('コンソールエラー: ' + errors.join(' | '));
await browser.close(); server.close();
console.log(process.exitCode ? '不合格あり' : '画面テスト 全合格');
