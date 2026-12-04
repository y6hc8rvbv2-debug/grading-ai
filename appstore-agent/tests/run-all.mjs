// 全機能の自動テスト（node tests/run-all.mjs）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import handler, { isPrivateIp, validateTargetUrl, parseHtml } from '../../api/appstore-analyze.js';
import { deriveDefaults, runChecks, selfImprove, validateOptions, LIMITS } from '../generator.js';
import { makeZip, verifyZip } from '../zip.js';
import { html } from './fixture.mjs';

let pass = 0, fail = 0;
const results = [];
async function t(name, fn) {
  try { await fn(); pass++; results.push('✅ ' + name); } catch (e) { fail++; results.push('❌ ' + name + '\n    ' + (e.stack || e).toString().split('\n').slice(0, 3).join('\n    ')); }
}
const has = (cmd) => { try { execFileSync('which', [cmd], { stdio: 'ignore' }); return true; } catch { return false; } };

// ---- サーバー（SSRF対策・入力検査） ----
await t('プライベートIPを拒否', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.1', '172.16.5.5', '169.254.169.254', '100.64.0.1', '::1', 'fd00::1', '::ffff:127.0.0.1', '0.0.0.0']) assert.ok(isPrivateIp(ip), ip);
  for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700::1111']) assert.ok(!isPrivateIp(ip), ip);
});
await t('URL検査', () => {
  assert.ok(validateTargetUrl('https://example.com/app'));
  for (const u of ['http://example.com', 'https://localhost', 'https://127.0.0.1', 'https://a.local', 'https://example.com:8443', 'https://u:p@example.com', 'javascript:alert(1)', 'ftp://x', '', 'https://[::1]/']) assert.equal(validateTargetUrl(u), null, u);
});
await t('HTML解析', () => {
  const p = parseHtml(html, 'https://agent.example.com/');
  assert.equal(p.title, 'タスク自動化エージェント | Example');
  assert.equal(p.privacyUrl, 'https://agent.example.com/privacy');
  assert.equal(p.supportUrl, 'https://agent.example.com/contact');
  assert.equal(p.manifestHref, 'https://agent.example.com/manifest.json');
  assert.ok(p.signals.login && p.signals.signup && p.signals.analytics && p.signals.photos && p.signals.ai);
  assert.ok(p.headings.includes('AIが予定を自動整理'));
  assert.deepEqual(p.internalPages, ['https://agent.example.com/features']);
});
function mockRes() {
  const r = { code: 0, body: null, headers: {} };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.setHeader = (k, v) => { r.headers[k] = v; };
  return r;
}
await t('HTML解析: 無いものは空のまま', () => { const p = parseHtml('<html><title>x</title></html>', 'https://a.example.com/'); assert.equal(p.ogImage, ''); assert.equal(p.manifestHref, ''); });
await t('API: GETは405', async () => { const r = mockRes(); await handler({ method: 'GET', headers: {} }, r); assert.equal(r.code, 405); });
await t('API: 危険なURLは400', async () => {
  for (const url of ['http://localhost', 'https://169.254.169.254/latest', 'not a url']) {
    const r = mockRes(); await handler({ method: 'POST', headers: { 'x-real-ip': 'a' + url }, body: { url } }, r); assert.equal(r.code, 400, url);
  }
});
await t('API: 回数制限で429', async () => {
  let last;
  for (let i = 0; i < 25; i++) { last = mockRes(); await handler({ method: 'POST', headers: { 'x-real-ip': '9.9.9.9' }, body: { url: 'x' } }, last); }
  assert.equal(last.code, 429);
});
await t('API: アクセスコード', async () => {
  process.env.APPSTORE_AGENT_ACCESS_CODE = 'secret';
  const r = mockRes(); await handler({ method: 'POST', headers: { 'x-real-ip': 'z' }, body: { url: 'https://example.com' } }, r);
  delete process.env.APPSTORE_AGENT_ACCESS_CODE;
  assert.equal(r.code, 401);
});
await t('API: セキュリティヘッダー', async () => { const r = mockRes(); await handler({ method: 'GET', headers: {} }, r); assert.equal(r.headers['X-Content-Type-Options'], 'nosniff'); });

// ---- 生成エンジン ----
const analysis = {
  ok: true, status: 200, https: true, finalUrl: 'https://agent.example.com/',
  page: parseHtml(html, 'https://agent.example.com/'),
  manifest: { name: 'タスク自動化エージェント', icons: [{ href: 'https://agent.example.com/icon-512.png', sizes: '512x512' }] },
};
const shared = { ...analysis, finalUrl: 'https://my-cool-app.vercel.app/' };
await t('初期値の推測', () => {
  const o = deriveDefaults(analysis);
  assert.equal(o.appName, 'タスク自動化エージェント');
  assert.equal(o.bundleId, 'com.example.agent.app');
  assert.equal(o.category, 'PRODUCTIVITY');
  assert.ok(o.keywords.length > 0 && Array.from(o.keywords).length <= LIMITS.keywords);
  assert.equal(deriveDefaults(shared).bundleId, 'com.my.app');
  const hashed = { ok: true, finalUrl: 'https://grading-kow6s9kiy-y6hc8rvbv2-debugs-projects.vercel.app/x/', page: { title: 'Task Pilot', signals: {} }, manifest: null };
  assert.equal(deriveDefaults(hashed).bundleId, 'com.taskpilot.app');
  const jp = { ok: true, finalUrl: 'https://grading-kow6s9kiy-y6hc8rvbv2-debugs-projects.vercel.app/x/', page: { title: '守りダッシュボード', description: '不正ログイン検知とフィッシング判定', signals: {} }, manifest: null };
  assert.equal(deriveDefaults(jp).bundleId, 'com.grading.app');
  assert.equal(deriveDefaults(jp).category, 'UTILITIES');
});
await t('審査予測', () => {
  const ids = runChecks(analysis, deriveDefaults(analysis)).map((c) => c.level + ':' + c.id);
  for (const id of ['ok:privacy', 'warn:demo', 'warn:deletion', 'warn:ugc', 'warn:tracking', 'auto:usage', 'auto:icon']) assert.ok(ids.includes(id), id);
  const noPriv = deriveDefaults(analysis); noPriv.privacyUrl = '';
  assert.ok(runChecks(analysis, noPriv).some((c) => c.level === 'block' && c.id === 'privacy'));
});
await t('自己改善ループで壊れた入力を修復', () => {
  const o = deriveDefaults(analysis);
  Object.assign(o, { appName: 'あ'.repeat(40), subtitle: 'い'.repeat(40), keywords: 'AI, AI,タスク,' + 'k'.repeat(120), description: 'Android と Google Play でも使えます。連絡は taro@example.com まで', bundleId: 'my app', version: 'v1', copyright: 'me', category: 'X', promo: 'p'.repeat(300) });
  const r = selfImprove(analysis, o);
  assert.equal(r.remaining.length, 0, JSON.stringify(r.remaining.map((x) => x.field + x.msg)));
  assert.ok(r.log.length >= 2);
  assert.equal(validateOptions(r.opts).length, 0);
  assert.ok(!/android|google play|@example/i.test(r.opts.description), r.opts.description);
  assert.equal(r.opts.bundleId, 'myapp.app.app');
});
const { files, opts } = selfImprove(analysis, deriveDefaults(analysis));
await t('Info.plist 用の利用目的', () => { const c = JSON.parse(files['app.config.json']); assert.ok(c.usageDescriptions.NSPhotoLibraryUsageDescription); assert.equal(c.needsDemoAccount, true); });
await t('キットに秘密情報・個人情報なし', () => { for (const [p, b] of Object.entries(files)) { assert.ok(!/PRIVATE KEY-----|@example\.com/.test(b), p); } });

// ---- 生成ファイルの文法チェック ----
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-'));
for (const [p, b] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(tmp, p)), { recursive: true }); fs.writeFileSync(path.join(tmp, p), b); }
await t('シェルスクリプトの文法', () => { for (const f of ['setup.sh', 'scripts/prepare-ios.sh']) execFileSync('bash', ['-n', path.join(tmp, f)]); });
await t('Node スクリプトの文法', () => { for (const f of ['scripts/fetch-icon.mjs', 'scripts/screenshots.mjs', 'scripts/preflight.mjs']) execFileSync('node', ['--check', path.join(tmp, f)]); });
await t('preflight が実際に通る', () => { execFileSync('node', ['scripts/preflight.mjs'], { cwd: tmp, env: { ...process.env, CI: '' } }); });
await t('preflight が不正を検出して止まる', () => {
  fs.writeFileSync(path.join(tmp, 'fastlane/metadata/ja/name.txt'), 'x'.repeat(40));
  assert.throws(() => execFileSync('node', ['scripts/preflight.mjs'], { cwd: tmp, stdio: 'pipe', env: { ...process.env, CI: '' } }));
  fs.writeFileSync(path.join(tmp, 'fastlane/metadata/ja/name.txt'), files['fastlane/metadata/ja/name.txt']);
});
await t('Fastfile (Ruby) の文法', () => { if (!has('ruby')) return; execFileSync('ruby', ['-c', path.join(tmp, 'fastlane/Fastfile')], { stdio: 'pipe' }); });
await t('ワークフロー YAML の文法', () => {
  const py = 'import sys,yaml; d=yaml.safe_load(open(sys.argv[1])); assert d["jobs"]["release"]["needs"]=="setup"; yaml.safe_load(open(sys.argv[2]))';
  try { execFileSync('python3', ['-c', 'import yaml']); } catch { return; }
  execFileSync('python3', ['-c', py, path.join(tmp, '.github/workflows/appstore.yml'), path.join(tmp, '.github/dependabot.yml')], { stdio: 'pipe' });
});
await t('www/offline.html にURLが安全に埋め込まれる', () => { assert.ok(files['www/offline.html'].includes(JSON.stringify(opts.url))); });

// ---- ZIP ----
await t('ZIP 作成と検証', () => {
  const z = makeZip(files, 'kit');
  assert.ok(verifyZip(z).ok);
  const zp = path.join(tmp, 'kit.zip'); fs.writeFileSync(zp, z);
  if (has('unzip')) {
    execFileSync('unzip', ['-tq', zp]);
    const out = path.join(tmp, 'unz'); execFileSync('unzip', ['-q', zp, '-d', out]);
    assert.equal(fs.readFileSync(path.join(out, 'kit/fastlane/metadata/ja/name.txt'), 'utf8'), files['fastlane/metadata/ja/name.txt']);
    assert.ok(fs.statSync(path.join(out, 'kit/setup.sh')).mode & 0o100, 'setup.sh 実行権限');
  }
  const broken = z.slice(); const nlen = new DataView(z.buffer).getUint16(26, true); broken[30 + nlen + 2] ^= 0xff; assert.equal(verifyZip(broken).ok, false);
});

console.log(results.join('\n'));
console.log(`\n合計 ${pass + fail} / 合格 ${pass} / 不合格 ${fail}`);
process.exit(fail ? 1 : 0);
