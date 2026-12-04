// 実ブラウザでの再現テスト（架空データのみ）：総合評価 →「改善版を作成」／自由入力の改善／共有リンク／ライブラリ公開
// 使い方: npm run build && node tests/privacy.e2e.mjs [distフォルダ]
// サーバー（/api/ai, /api/app）は偽物に差し替え、送られてきた中身に実名が入っていないかを調べる。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_PATH || 'playwright');
const LZString = require('lz-string');

const dist = path.resolve(process.argv[2] || 'dist');
const REAL = ['仮田花子', '架空一郎', '架空 一郎', '指導太郎', '架空市立サンプル小学校', 'kakuu@example.com'];
const captured = [];
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  let body = ''; for await (const c of req) body += c;
  if (url.pathname === '/api/app' && req.method === 'GET') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ ai: true, store: true })); }
  if (url.pathname === '/api/app') { captured.push({ to: 'app', body }); res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ id: 'lib1', plan: {}, price: 0 })); }
  if (url.pathname === '/api/ai') {
    captured.push({ to: 'ai', body });
    // AIの返事：受け取った仮名をそのまま使って返す（実際のAIと同じ振る舞い）
    const alias = (body.match(/生徒\d+/) || ['生徒1'])[0];
    const result = { improvementSummary: `${alias}への支援を強化`, title: '分数のたし算（改善版）', flow: `${alias}にヒントカードを渡す`, objective: 'ねらい' };
    res.setHeader('content-type', 'text/event-stream');
    res.write(`data: ${JSON.stringify({ t: JSON.stringify(result) })}\n\n`);
    return res.end(`data: ${JSON.stringify({ done: true, stop: 'end_turn' })}\n\n`);
  }
  let p = path.join(dist, decodeURIComponent(url.pathname));
  if (!p.startsWith(dist) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) p = path.join(dist, 'index.html');
  res.setHeader('content-type', types[path.extname(p)] || 'application/octet-stream');
  fs.createReadStream(p).pipe(res);
}).listen(0);
const base = `http://127.0.0.1:${server.address().port}`;

const now = new Date().toISOString();
const seed = {
  profile: { id: 'u-test', deviceKey: 'dk-test', aiConsentAt: now, createdAt: now, plan: 'free', name: '指導太郎' },
  roster: [{ id: 'r1', number: 1, name: '仮田花子', createdAt: now }, { id: 'r2', number: 2, name: '架空 一郎', createdAt: now }],
  plans: [{ id: 'p1', title: '分数のたし算', subject: '算数', instructorName: '指導太郎', schoolName: '架空市立サンプル小学校', createdAt: now, updatedAt: now,
    generatedContent: { title: '分数のたし算', flow: '導入→展開→まとめ', objective: '分数のたし算ができる' } }],
  // 最初の評価は仮名で送られ、端末内では実名に戻して保存されている（＝報告の状態）
  evaluations: [{ id: 'e1', planId: 'p1', createdAt: now, demo: false, sources: {}, result: {
    overallScore: 72, overallAssessment: '仮田花子さんは意欲的。架空 一郎さんは支援が必要（連絡: kakuu@example.com）',
    improvements: ['仮田花子さんへの発問を工夫'], ineffectiveInterventions: ['架空 一郎さんへの声かけが遅い'],
    improvementPlanSuggestions: { supportChanges: '仮田花子と架空 一郎にヒントカード' }, strengths: [], categoryScores: {} } }],
};

const browser = await chromium.launch();
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(base + '/');
await page.evaluate(async (seed) => {
  const db = await new Promise((ok, ng) => { const r = indexedDB.open('jugyo-studio', 2); r.onupgradeneeded = () => { const d = r.result; if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv'); if (!d.objectStoreNames.contains('blobs')) d.createObjectStore('blobs'); }; r.onsuccess = () => ok(r.result); r.onerror = ng; });
  await new Promise((ok) => { const tx = db.transaction('kv', 'readwrite'); for (const [k, v] of Object.entries(seed)) tx.objectStore('kv').put(v, k); tx.oncomplete = ok; });
  db.close();
}, seed);

const results = [];
const check = (label, from) => {
  const bodies = captured.slice(from).map((c) => c.body).join('\n');
  const leaked = REAL.filter((n) => bodies.includes(n));
  results.push({ label, sent: captured.length - from, leaked });
};

// 1) 総合評価 →「この改善案で指導案を作り直す」（報告された操作）
let from = captured.length;
await page.goto(base + '/#/plans/p1?tab=evaluation');
await page.reload();
await page.getByRole('button', { name: 'この改善案で指導案を作り直す' }).click();
await page.waitForFunction(() => /tab=versions/.test(location.hash), null, { timeout: 15000 }).catch(() => {});
await page.waitForTimeout(800);
check('総合評価 → 改善版を作成', from);
await page.waitForTimeout(500); // 端末への保存（少し遅れて書き込まれる）を待つ
const saved = await page.evaluate(async () => {
  const db = await new Promise((ok) => { const r = indexedDB.open('jugyo-studio', 2); r.onsuccess = () => ok(r.result); });
  const get = (k) => new Promise((ok) => { const q = db.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => ok(q.result); });
  return { plans: await get('plans'), versions: await get('versions') };
});
const savedText = JSON.stringify(saved);
results.push({ label: '端末内に保存された改善版は実名に戻っている（端末の外には出ない）', ok: savedText.includes('仮田花子にヒントカード') || savedText.includes('架空 一郎にヒントカード') || /仮田花子|架空 一郎/.test(savedText.replace(/"(generatedContent|content)"/g, '')) && /への支援を強化/.test(savedText) && !/生徒\d+への支援/.test(savedText) });

// 2) 版の画面で、実名を含む自由な指示から「改善版をつくる」
from = captured.length;
await page.goto(base + '/#/plans/p1?tab=versions');
const ta = page.locator('textarea').first();
if (await ta.count()) {
  await ta.fill('仮田花子さんと架空 一郎さんへの支援を増やしてください。保護者連絡は kakuu@example.com');
  await page.getByRole('button', { name: '改善版をつくる' }).click();
  await page.waitForTimeout(1500);
}
check('自由入力から改善版を作成', from);

// 3) 共有リンク
await page.goto(base + '/#/plans/p1');
await page.getByRole('button', { name: '共有リンクをつくる' }).click();
const link = await page.locator('textarea[readonly]').inputValue().catch(() => '');
const d = new URL(link || 'http://x/?d=').hash.split('d=')[1] || new URL(link || 'http://x/?d=').searchParams.get('d') || '';
const decoded = d ? LZString.decompressFromEncodedURIComponent(decodeURIComponent(d)) || '' : '';
results.push({ label: '共有リンク', sent: decoded ? 1 : 0, leaked: REAL.filter((n) => decoded.includes(n)) });
await page.keyboard.press('Escape');

// 4) ライブラリ公開
from = captured.length;
await page.goto(base + '/#/plans/p1');
const pubBtn = page.getByRole('button', { name: 'ライブラリに公開' });
if (await pubBtn.count()) {
  await pubBtn.click();
  const modalBtn = page.getByRole('dialog').getByRole('button', { name: /公開する|公開/ }).last();
  if (await modalBtn.count()) { await modalBtn.click(); await page.waitForTimeout(1000); }
}
check('ライブラリ公開', from);

await browser.close(); server.close();
let bad = false;
for (const r of results) {
  if ('ok' in r) { console.log(`${r.ok ? '✅' : '❌'} ${r.label}`); bad ||= !r.ok; continue; }
  const ok = r.sent > 0 && r.leaked.length === 0;
  console.log(`${ok ? '✅' : r.sent === 0 ? '⚠️ ' : '❌'} ${r.label}：送信${r.sent}件・実名等の混入 ${r.leaked.length ? r.leaked.join(' / ') : 'なし'}`);
  bad ||= r.leaked.length > 0 || r.sent === 0;
}
if (errors.length) { console.log('画面のエラー:', errors.slice(0, 3)); bad = true; }
process.exit(bad ? 1 : 0);
