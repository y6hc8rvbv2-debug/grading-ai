// ストア申請エージェント：生成エンジン（ブラウザでも Node でも動く純粋な関数だけ）
// 1) 解析結果から申請情報の初期値を推測  2) 審査で止まりそうな点をストアごとに予測
// 3) 申請キット（アプリ化・メタデータ・自動申請パイプライン）を App Store / Google Play / 両方 で生成
// 4) 生成物をストアのルールで検証し、自動修正 → 再検証を繰り返す（自己改善ループ）
import {
  LIMITS, CATEGORIES, PLATFORMS, PLAY_TRACKS, cut, slug, isHttps, jsonStr, rbq, htmlEsc, hostOf, sig, has,
  forIos, forPlay, deriveDefaults, guessCategory, buildDescription, buildKeywords, validateOptions,
} from './common.js';
import { IOS_SECRETS, REVIEW_SECRETS, IOS_REQUIRED, iosChecks, iosFiles, iosFastlane, buildReviewNotes, buildManualStepsIos } from './ios.js';
import { ANDROID_SECRETS, ANDROID_REQUIRED, androidChecks, androidFiles, androidFastlane, androidPermissions, buildManualStepsAndroid } from './play.js';

export {
  LIMITS, CATEGORIES, PLATFORMS, PLAY_TRACKS, cut, deriveDefaults, guessCategory, buildDescription, buildKeywords, validateOptions,
  buildReviewNotes, buildManualStepsIos, buildManualStepsAndroid,
};

// ---------- 審査で止まりそうな点を予測 ----------
// level: block = 直さないと申請不可 / warn = 却下リスク / ok = 問題なし / auto = エージェントが自動対応
// platform: common = 両ストア共通 / ios / android
export function runChecks(analysis, opts) {
  const p = (analysis && analysis.page) || {};
  const c = [];
  const adder = (platform) => (level, id, title, detail) => c.push({ level, id, title, detail, platform });
  const add = adder('common');

  if (!analysis || !analysis.ok) add('block', 'reach', 'ページを読み取れませんでした', 'URLが一般公開されているか確認してください。');
  else if (analysis.status !== 200) add('block', 'status', `ページが正常に開けません（HTTP ${analysis.status}）`, '審査担当者が開いたときにエラーだと必ず却下されます。');
  else add('ok', 'status', 'ページが正常に開けます', '');

  if (analysis && analysis.https) add('ok', 'https', 'HTTPS（暗号化通信）に対応しています', '');
  else add('block', 'https', 'HTTPS ではありません', 'スマホアプリは原則 https のページしか読み込めません。');

  if (p.viewport && /width\s*=\s*device-width/i.test(p.viewport)) add('ok', 'viewport', 'スマホ表示に対応しています', '');
  else add('warn', 'viewport', 'スマホ向けの表示設定（viewport）が見つかりません', 'スマホで文字が小さく表示され、審査で「使いにくい」と判断されることがあります。');

  if (isHttps(opts.privacyUrl)) add('ok', 'privacy', 'プライバシーポリシーがあります', opts.privacyUrl);
  else add('block', 'privacy', 'プライバシーポリシーのURLが必要です', '両ストアとも必須です。キット内の docs/privacy-policy.html（自動作成済みのひな形）をサイトに載せ、そのURLを「確認・編集」に入力してください。');

  if (isHttps(opts.supportUrl)) add(p.supportUrl ? 'ok' : 'warn', 'support', p.supportUrl ? 'サポート（問い合わせ）ページがあります' : 'サポートURLはトップページで代用しました', p.supportUrl ? '' : '問い合わせ方法が載ったページがあれば差し替えると安全です。');

  if (has(opts, 'ios')) iosChecks(analysis, opts, adder('ios'));
  if (has(opts, 'android')) androidChecks(analysis, opts, adder('android'));
  return c;
}

// ストアごとの通過しやすさ（100点満点）
export function scoreChecks(checks, platform) {
  let score = 100;
  for (const c of checks) {
    if (platform && c.platform !== 'common' && c.platform !== platform) continue;
    score -= c.level === 'block' ? 25 : c.level === 'warn' ? (['wrapper', 'firstupload', 'testers'].includes(c.id) ? 4 : 7) : 0;
  }
  return Math.max(0, Math.min(100, score));
}

// ---------- 検証（生成ファイル） ----------
export function validateFiles(files, platforms = ['ios', 'android']) {
  const issues = [];
  const add = (path, msg, fix) => issues.push({ field: path, msg, fix });
  const required = ['README.md', 'setup.sh', 'app.config.json', 'capacitor.config.json', 'package.json', 'Gemfile', 'www/index.html', 'www/offline.html',
    'fastlane/Fastfile', 'fastlane/Appfile', 'scripts/fetch-icon.mjs', 'scripts/screenshots.mjs', 'scripts/preflight.mjs', 'docs/privacy-policy.html', '.gitignore',
    ...(platforms.includes('ios') ? IOS_REQUIRED : []), ...(platforms.includes('android') ? ANDROID_REQUIRED : [])];
  for (const r of required) if (!(r in files)) add(r, '必須ファイルがありません', null);
  for (const [path, body] of Object.entries(files)) {
    if (typeof body !== 'string') { add(path, '中身が文字列ではありません', null); continue; }
    if (path.endsWith('.json')) { try { JSON.parse(body); } catch { add(path, 'JSONとして読めません', null); } }
    if (path.endsWith('.sh') && !body.startsWith('#!/usr/bin/env bash')) add(path, 'シェルスクリプトの先頭行がありません', (f) => { f[path] = '#!/usr/bin/env bash\n' + f[path]; });
    if (/\.ya?ml$/.test(path) && /\t/.test(body)) add(path, 'YAMLにタブ文字があります', (f) => { f[path] = f[path].replace(/\t/g, '  '); });
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(body) || /"private_key"\s*:/.test(body)) add(path, '秘密鍵が含まれています（危険）', (f) => { f[path] = f[path].replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[削除しました]').replace(/"private_key"\s*:\s*"[^"]*"/g, '"private_key": "[削除しました]"'); });
    if (!body.endsWith('\n')) add(path, '末尾の改行がありません', (f) => { f[path] += '\n'; });
  }
  // 選んでいないストアのファイルが混ざっていないか
  if (!platforms.includes('ios') && files['.github/workflows/appstore.yml']) add('.github/workflows/appstore.yml', 'App Store を選んでいないのに App Store 用ファイルがあります', null);
  if (!platforms.includes('android') && files['.github/workflows/googleplay.yml']) add('.github/workflows/googleplay.yml', 'Google Play を選んでいないのに Google Play 用ファイルがあります', null);
  // パイプラインと setup.sh で、秘密情報の名前が食い違っていないか
  const setup = files['setup.sh'] || '';
  const pairs = [];
  if (platforms.includes('ios')) pairs.push(['.github/workflows/appstore.yml', [...IOS_SECRETS, ...REVIEW_SECRETS]]);
  if (platforms.includes('android')) pairs.push(['.github/workflows/googleplay.yml', ANDROID_SECRETS]);
  for (const [wfPath, names] of pairs) {
    const wf = files[wfPath] || '';
    for (const n of names) {
      if (!wf.includes('secrets.' + n)) add(wfPath, `秘密情報 ${n} が渡されていません`, null);
      if (!setup.includes(n)) add('setup.sh', `秘密情報 ${n} の登録手順がありません`, null);
    }
  }
  // 書き出した後のファイルでも、ストアごとの文字数を再確認
  const len = (p) => Array.from(String(files[p] || '').trim()).length;
  const limits = [];
  if (platforms.includes('ios')) limits.push(['fastlane/metadata/ios/ja/name.txt', LIMITS.name], ['fastlane/metadata/ios/ja/subtitle.txt', LIMITS.subtitle], ['fastlane/metadata/ios/ja/keywords.txt', LIMITS.keywords]);
  if (platforms.includes('android')) limits.push(['fastlane/metadata/android/ja-JP/title.txt', LIMITS.name], ['fastlane/metadata/android/ja-JP/short_description.txt', LIMITS.shortDescription], ['fastlane/metadata/android/ja-JP/full_description.txt', LIMITS.description]);
  for (const [p, max] of limits) if (len(p) > max) add(p, `${max}文字を超えています`, (f) => { f[p] = cut(String(f[p]).trim(), max) + '\n'; });
  return issues;
}

// 検証 → 修正 → 再検証 を最大 maxRounds 回。修正できない問題は残して報告する
export function selfImprove(analysis, inputOpts, maxRounds = 5) {
  const opts = { ...inputOpts, platforms: (inputOpts.platforms || ['ios', 'android']).slice() };
  const log = [];
  let files = null;
  let remaining = [];
  for (let round = 1; round <= maxRounds; round++) {
    const optIssues = validateOptions(opts);
    files = buildFiles(analysis, opts);
    const fileIssues = validateFiles(files, opts.platforms);
    const all = [...optIssues, ...fileIssues];
    const fixable = all.filter((i) => i.fix);
    log.push({ round, found: all.length, fixed: fixable.length, items: all.map((i) => `${i.field}: ${i.msg}${i.fix ? '（自動修正）' : ''}`) });
    if (!fixable.length) { remaining = all; break; }
    for (const i of optIssues) if (i.fix) i.fix(opts);
    for (const i of fileIssues) if (i.fix) i.fix(files);
    if (!optIssues.some((i) => i.fix)) {
      // ファイルだけ直した場合：作り直さずに、直した結果をそのまま再検証して終わる
      remaining = [...validateOptions(opts), ...validateFiles(files, opts.platforms)];
      log.push({ round: round + 0.5, found: remaining.length, fixed: 0, items: remaining.map((i) => `${i.field}: ${i.msg}`) });
      break;
    }
    remaining = [...validateOptions(opts), ...validateFiles(buildFiles(analysis, opts), opts.platforms)];
  }
  return { opts, files, log, remaining };
}

// ---------- 申請キットのファイルを生成 ----------
export function buildFiles(analysis, o) {
  const p = (analysis && analysis.page) || {};
  const mf = (analysis && analysis.manifest) || {};
  const host = hostOf(o.url);
  const ios = has(o, 'ios');
  const android = has(o, 'android');
  const s = sig(analysis);
  const shots = [o.url, ...((p.internalPages || []).slice(0, 2))].filter(isHttps);
  const icons = [...((mf.icons) || []), ...(p.icons || [])]
    .map((i) => ({ href: i.href, size: Math.max(...String(i.sizes || '0').split(/\s+/).map((x) => parseInt(x, 10) || 0)) }))
    .filter((i) => isHttps(i.href))
    .sort((a, b) => b.size - a.size)
    .map((i) => i.href);

  const usage = {};
  if (s.camera) usage.NSCameraUsageDescription = `${o.appName}で写真を撮影して読み込むためにカメラを使用します。`;
  if (s.microphone) usage.NSMicrophoneUsageDescription = `${o.appName}で音声を入力するためにマイクを使用します。`;
  if (s.photos) usage.NSPhotoLibraryUsageDescription = `${o.appName}で画像を選んでアップロードするために写真へアクセスします。`;
  if (s.location) usage.NSLocationWhenInUseUsageDescription = `${o.appName}で現在地に合わせた情報を表示するために位置情報を使用します。`;

  const config = {
    platforms: o.platforms, appName: o.appName, bundleId: o.bundleId, version: o.version, sku: o.sku, url: o.url, host,
    category: o.category, releaseMode: o.releaseMode, playTrack: o.playTrack, locale: 'ja',
    themeColor: o.themeColor, backgroundColor: o.backgroundColor,
    iconCandidates: icons.slice(0, 5), screenshotUrls: shots,
    usageDescriptions: ios ? usage : {}, androidPermissions: android ? androidPermissions(analysis) : [],
    needsDemoAccount: Boolean(s.login),
  };

  const files = {};
  files['app.config.json'] = jsonStr(config);
  files['capacitor.config.json'] = jsonStr({
    appId: o.bundleId,
    appName: o.appName,
    webDir: 'www',
    server: { url: o.url, cleartext: false, errorPath: 'offline.html', allowNavigation: host ? [host] : [] },
    ...(ios ? { ios: { contentInset: 'automatic', scrollEnabled: true, backgroundColor: o.backgroundColor } } : {}),
    ...(android ? { android: { backgroundColor: o.backgroundColor, allowMixedContent: false } } : {}),
  });
  const deps = { '@capacitor/core': '^7.0.0' };
  if (ios) deps['@capacitor/ios'] = '^7.0.0';
  if (android) deps['@capacitor/android'] = '^7.0.0';
  files['package.json'] = jsonStr({
    name: repoName(o), private: true, version: o.version,
    scripts: { preflight: 'node scripts/preflight.mjs', screenshots: 'node scripts/screenshots.mjs' },
    dependencies: deps,
    devDependencies: { '@capacitor/cli': '^7.0.0', '@capacitor/assets': '^3.0.5', sharp: '^0.33.5', playwright: '^1.49.0' },
  });
  files['Gemfile'] = "source \"https://rubygems.org\"\ngem \"fastlane\", \"~> 2.225\"\n";
  files['.gitignore'] = ['node_modules/', 'ios/', 'android/', 'build/', 'assets/', '*.p8', '*.p12', '*.jks', '*.keystore', '*.ipa', '*.aab', '*.apk', '*.dSYM.zip',
    'play-service-account*.json', '.env', 'fastlane/report.xml', 'fastlane/README.md', 'fastlane/screenshots/', 'fastlane/metadata/android/*/images/', ''].join('\n');

  files['www/index.html'] = `<!DOCTYPE html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${htmlEsc(o.appName)}</title>
<style>body{margin:0;display:grid;place-items:center;height:100vh;font-family:-apple-system,sans-serif;background:${htmlEsc(o.backgroundColor)}}</style>
</head><body><p>読み込み中…</p></body></html>
`;
  files['www/offline.html'] = `<!DOCTYPE html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${htmlEsc(o.appName)}</title>
<style>
body{margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:24px;
font-family:-apple-system,BlinkMacSystemFont,"Hiragino Sans","Noto Sans JP",sans-serif;background:${htmlEsc(o.backgroundColor)};color:#1f2430;text-align:center}
h1{font-size:20px;margin:0}p{margin:0;color:#5b6475;line-height:1.6}
button{font-size:17px;padding:12px 28px;border-radius:12px;border:0;background:#3b5bdb;color:#fff}
@media (prefers-color-scheme:dark){body{background:#0f131c;color:#e9edf5}p{color:#9aa4b8}}
</style></head><body>
<div style="font-size:48px">📶</div>
<h1>インターネットに接続できません</h1>
<p>通信環境の良い場所で、もう一度お試しください。</p>
<button id="retry">再読み込み</button>
<script>
document.getElementById('retry').addEventListener('click',function(){location.href=${JSON.stringify(o.url)};});
window.addEventListener('online',function(){location.href=${JSON.stringify(o.url)};});
</script>
</body></html>
`;

  files['fastlane/Appfile'] = `app_identifier(${rbq(o.bundleId)})\nteam_id(ENV["APPLE_TEAM_ID"]) if ENV["APPLE_TEAM_ID"]\npackage_name(${rbq(o.bundleId)})\n`;
  files['fastlane/Fastfile'] = buildFastfile(ios, android);
  files['scripts/fetch-icon.mjs'] = buildIconScript();
  files['scripts/screenshots.mjs'] = buildScreenshotScript();
  files['scripts/preflight.mjs'] = buildPreflight();
  if (ios) iosFiles(analysis, o, files, forIos);
  if (android) androidFiles(analysis, o, files, forPlay);
  files['.github/dependabot.yml'] = `version: 2
updates:
  - package-ecosystem: npm
    directory: "/"
    schedule:
      interval: weekly
  - package-ecosystem: bundler
    directory: "/"
    schedule:
      interval: weekly
  - package-ecosystem: github-actions
    directory: "/"
    schedule:
      interval: weekly
`;
  files['setup.sh'] = buildSetupScript(o);
  files['docs/privacy-policy.html'] = buildPrivacyPolicy(analysis, o);
  files['README.md'] = buildReadme(o);
  return files;
}

function repoName(o) {
  const s = slug(o.appName);
  return (s === 'app' ? o.bundleId.replace(/\./g, '-') : s) + '-app';
}

function buildFastfile(ios, android) {
  return `# ストアへの自動申請（GitHub Actions から呼ばれます）
# 秘密情報はすべて環境変数（GitHub Secrets）から読みます。ここには書きません。
require "json"

ROOT = File.exist?("app.config.json") ? Dir.pwd : File.expand_path("..", Dir.pwd)
CFG = JSON.parse(File.read(File.join(ROOT, "app.config.json")))

def output(key, value)
  return unless ENV["GITHUB_OUTPUT"]
  File.open(ENV["GITHUB_OUTPUT"], "a") { |f| f.puts("#{key}=#{value}") }
end

def summary(text)
  return unless ENV["GITHUB_STEP_SUMMARY"]
  File.open(ENV["GITHUB_STEP_SUMMARY"], "a") { |f| f.puts(text) }
end

default_platform(${ios ? ':ios' : ':android'})

${ios ? iosFastlane() : ''}${ios && android ? '\n' : ''}${android ? androidFastlane() : ''}`;
}

function buildIconScript() {
  return `// アプリアイコン・スプラッシュ画像（共通）と、Google Play 用のアイコン512・フィーチャーグラフィックを自動で用意する
// 使い方: node scripts/fetch-icon.mjs [android]
import fs from 'node:fs';
import sharp from 'sharp';

const cfg = JSON.parse(fs.readFileSync(new URL('../app.config.json', import.meta.url)));
const forAndroid = process.argv[2] === 'android';
fs.mkdirSync('assets', { recursive: true });
const bg = cfg.backgroundColor || '#ffffff';
const brand = cfg.themeColor && cfg.themeColor.toLowerCase() !== '#ffffff' ? cfg.themeColor : '#3b5bdb';
const esc = (s) => String(s).replace(/[&<>"']/g, '');

async function fromUrl(url) {
  const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > 10_000_000) throw new Error('too large');
  return sharp(buf).resize(1024, 1024, { fit: 'contain', background: bg }).flatten({ background: bg }).png().toBuffer();
}

function letterIcon() {
  const ch = Array.from(cfg.appName || 'A')[0];
  const svg = \`<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024"><rect width="1024" height="1024" fill="\${esc(brand)}"/><text x="512" y="560" font-size="560" text-anchor="middle" dominant-baseline="middle" fill="#ffffff" font-family="Hiragino Sans, Noto Sans CJK JP, Helvetica, sans-serif" font-weight="700">\${esc(ch)}</text></svg>\`;
  return sharp(Buffer.from(svg)).flatten({ background: brand }).png().toBuffer();
}

if (fs.existsSync('assets/icon-only.png')) {
  console.log('assets/icon-only.png があるのでそれを使います');
} else {
  let icon = null;
  for (const url of cfg.iconCandidates || []) {
    try { icon = await fromUrl(url); console.log('アイコンを取得:', url); break; } catch (e) { console.log('取得失敗:', url, e.message); }
  }
  if (!icon) { icon = await letterIcon(); console.log('頭文字アイコンを作成しました'); }
  fs.writeFileSync('assets/icon-only.png', icon);
}

if (!fs.existsSync('assets/splash.png')) {
  const logo = await sharp('assets/icon-only.png').resize(600, 600).png().toBuffer();
  const sp = await sharp({ create: { width: 2732, height: 2732, channels: 3, background: bg } })
    .composite([{ input: logo, gravity: 'center' }]).png().toBuffer();
  await sharp(sp).flatten({ background: bg }).removeAlpha().png().toFile('assets/splash.png');
  fs.copyFileSync('assets/splash.png', 'assets/splash-dark.png');
}

if (forAndroid) {
  const dir = 'fastlane/metadata/android/ja-JP/images';
  fs.mkdirSync(dir, { recursive: true });
  await sharp('assets/icon-only.png').resize(512, 512).removeAlpha().png().toFile(dir + '/icon.png');
  const logo = await sharp('assets/icon-only.png').resize(300, 300).png().toBuffer();
  const name = Array.from(esc(cfg.appName)).slice(0, 16).join('');
  const size = Array.from(name).length > 10 ? 44 : 64;
  const svg = \`<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="500"><rect width="1024" height="500" fill="\${esc(brand)}"/><text x="410" y="260" font-size="\${size}" fill="#ffffff" font-family="Noto Sans CJK JP, Hiragino Sans, sans-serif" font-weight="700" dominant-baseline="middle">\${name}</text></svg>\`;
  // Google Play は透過（アルファ）付きの画像を受け付けないため、合成後に透過を取り除く
  const fg = await sharp(Buffer.from(svg)).composite([{ input: logo, left: 70, top: 100 }]).png().toBuffer();
  await sharp(fg).flatten({ background: brand }).removeAlpha().png().toFile(dir + '/featureGraphic.png');
  console.log('Google Play 用のアイコンとフィーチャーグラフィックを作成しました');
}
`;
}

function buildScreenshotScript() {
  return `// ストア用スクリーンショットを自動撮影
// 使い方: node scripts/screenshots.mjs ios|android
//   ios     → iPhone 6.9インチ枠 1290×2796（JPEG）
//   android → スマホ 1080×1920（PNG、Google Play は最低2枚）
import fs from 'node:fs';
import { chromium } from 'playwright';

const platform = process.argv[2] === 'android' ? 'android' : 'ios';
const cfg = JSON.parse(fs.readFileSync(new URL('../app.config.json', import.meta.url)));
const spec = platform === 'ios'
  ? { dir: 'fastlane/screenshots/ios/ja', viewport: { width: 430, height: 932 }, scale: 3, type: 'jpeg', ext: 'jpg',
      ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148' }
  : { dir: 'fastlane/metadata/android/ja-JP/images/phoneScreenshots', viewport: { width: 360, height: 640 }, scale: 3, type: 'png', ext: 'png',
      ua: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36' };
fs.rmSync(spec.dir, { recursive: true, force: true });
fs.mkdirSync(spec.dir, { recursive: true });

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: spec.viewport, deviceScaleFactor: spec.scale, isMobile: true, hasTouch: true, locale: 'ja-JP', userAgent: spec.ua });
const urls = cfg.screenshotUrls && cfg.screenshotUrls.length ? cfg.screenshotUrls : [cfg.url];
let n = 0;
const snap = async (page) => {
  n++;
  await page.screenshot({ path: \`\${spec.dir}/0\${n}_\${platform}.\${spec.ext}\`, type: spec.type, ...(spec.type === 'jpeg' ? { quality: 92 } : {}) });
};
for (const url of urls) {
  const page = await ctx.newPage();
  try {
    await page.goto(url, { waitUntil: 'networkidle', timeout: 45000 });
    await page.waitForTimeout(1500);
    await snap(page);
    console.log('撮影:', url);
    // ページが1つしかない時は、下にスクロールした画面も撮って最低2枚にする
    if (urls.length < 2 && n < 3) {
      await page.evaluate(() => window.scrollBy(0, window.innerHeight * 0.9));
      await page.waitForTimeout(800);
      await snap(page);
    }
  } catch (e) {
    console.log('撮影できませんでした:', url, e.message);
  }
  await page.close();
  if (n >= 3) break;
}
await browser.close();
const need = platform === 'android' ? 2 : 1;
if (n < need) { console.error(\`スクリーンショットが \${need} 枚撮れませんでした（\${n}枚）\`); process.exit(1); }
`;
}

function buildPreflight() {
  return `// 申請前の自己チェック（文字数・URL・必須項目・秘密情報の登録）。問題があれば止めて理由を表示する
// 使い方: node scripts/preflight.mjs ios|android
import fs from 'node:fs';

const platform = process.argv[2] === 'android' ? 'android' : 'ios';
const label = platform === 'ios' ? 'App Store' : 'Google Play';
const errors = [];
const read = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8').trim() : '');
const len = (s) => Array.from(s).length;
const cfg = JSON.parse(read('app.config.json'));
const check = (dir, rules, urls) => {
  for (const [f, max, req] of rules) {
    const v = read(dir + f);
    if (req && !v) errors.push(\`\${f} が空です\`);
    if (len(v) > max) errors.push(\`\${f} が\${max}文字を超えています（\${len(v)}文字）\`);
  }
  for (const f of urls) if (!/^https:\\/\\/\\S+$/.test(read(dir + f))) errors.push(\`\${f} に https のURLを入れてください\`);
};
if (!/^[a-z][a-z0-9]*(\\.[a-z][a-z0-9]*){2,}$/.test(cfg.bundleId)) errors.push('bundleId の形式が不正です（英小文字・数字をピリオドで3つ以上）');
if (platform === 'ios') {
  check('fastlane/metadata/ios/ja/', [['name.txt', 30, true], ['subtitle.txt', 30, false], ['keywords.txt', 100, false], ['promotional_text.txt', 170, false], ['description.txt', 4000, true]], ['privacy_url.txt', 'support_url.txt']);
} else {
  check('fastlane/metadata/android/ja-JP/', [['title.txt', 30, true], ['short_description.txt', 80, true], ['full_description.txt', 4000, true], ['changelogs/default.txt', 500, false]], []);
  if (/(iphone|ipad|app\\s*store)/i.test(read('fastlane/metadata/android/ja-JP/full_description.txt'))) errors.push('Google Play の説明文に iPhone / App Store の文字があります');
}
if (process.env.CI) {
  const secrets = platform === 'ios'
    ? ['ASC_KEY_ID', 'ASC_ISSUER_ID', 'ASC_KEY_P8_BASE64', 'APPLE_TEAM_ID', 'REVIEW_FIRST_NAME', 'REVIEW_LAST_NAME', 'REVIEW_PHONE', 'REVIEW_EMAIL']
    : ['PLAY_SERVICE_ACCOUNT_JSON_BASE64', 'ANDROID_KEYSTORE_BASE64', 'ANDROID_KEYSTORE_PASSWORD', 'ANDROID_KEY_ALIAS'];
  for (const s of secrets) if (!process.env[s]) errors.push(\`GitHub Secrets の \${s} が未登録です（setup.sh を実行してください）\`);
  if (platform === 'ios' && cfg.needsDemoAccount && !process.env.DEMO_USER) errors.push('ログインがあるアプリなので DEMO_USER / DEMO_PASSWORD の登録が必要です');
}
if (errors.length) {
  const text = \`## ❌ 申請前チェック（\${label}）で止まりました\\n\` + errors.map((e) => '- ' + e).join('\\n');
  console.error(text);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + '\\n');
  process.exit(1);
}
console.log(\`✅ 申請前チェック OK（\${label}）\`);
`;
}

function buildSetupScript(o) {
  const ios = has(o, 'ios');
  const android = has(o, 'android');
  const out = [];
  out.push(`#!/usr/bin/env bash
# ===== ストア申請：最初の1回だけ実行するセットアップ（${o.platforms.map((p) => PLATFORMS[p]).join(' / ')}）=====
# やること：GitHub に非公開リポジトリを作る → 秘密情報を安全に登録 → 自動申請を開始
# 入力した秘密情報・連絡先は GitHub Secrets（暗号化保管）にだけ保存され、このフォルダのファイルには残りません。
set -euo pipefail
cd "$(dirname "$0")"

REPO_NAME="\${REPO_NAME:-${repoName(o)}}"
DO_IOS=${ios ? 1 : 0}
DO_ANDROID=${android ? 1 : 0}

say() { printf '\\n\\033[1m%s\\033[0m\\n' "$1"; }
ask() { local v; read -r -p "$1: " v; printf '%s' "$v"; }
ask_secret() { local v; read -r -s -p "$1: " v; echo >&2; printf '%s' "$v"; }
ask_file() { local v; v=$(ask "$1"); v=$(printf '%s' "$v" | sed -e "s/^[\\"' ]*//" -e "s/[\\"' ]*$//"); [ -f "$v" ] || { echo "ファイルが見つかりません: $v" >&2; exit 1; }; printf '%s' "$v"; }

command -v gh >/dev/null || { echo "GitHub CLI（gh）が必要です： https://cli.github.com からインストールしてください"; exit 1; }
command -v git >/dev/null || { echo "git が必要です"; exit 1; }
gh auth status >/dev/null 2>&1 || gh auth login
`);
  if (ios) out.push(`
say "【App Store】① App Store Connect の APIキー（ユーザとアクセス → 統合 → App Store Connect API、役割は「Admin」）"
ASC_KEY_ID=$(ask "Key ID（例: ABC123DEFG）")
ASC_ISSUER_ID=$(ask "Issuer ID（例: 12345678-aaaa-bbbb-cccc-1234567890ab）")
P8=$(ask_file "ダウンロードした .p8 ファイルの場所（ドラッグ＆ドロップ可）")
APPLE_TEAM_ID=$(ask "Team ID（developer.apple.com → メンバーシップ、10文字）")

say "【App Store】② 審査担当者からの連絡先（Apple にだけ伝わります）"
REVIEW_FIRST_NAME=$(ask "名（ローマ字）")
REVIEW_LAST_NAME=$(ask "姓（ローマ字）")
REVIEW_PHONE=$(ask "電話番号（例: +81 90 1234 5678）")
REVIEW_EMAIL=$(ask "メールアドレス")

DEMO_USER=""; DEMO_PASSWORD=""
if [ "$(node -p "require('./app.config.json').needsDemoAccount" 2>/dev/null || echo true)" = "true" ]; then
  say "【App Store】③ 審査用のデモアカウント（ログインが必要なアプリのため）"
  DEMO_USER=$(ask "デモ用ID（メールアドレス等）")
  DEMO_PASSWORD=$(ask_secret "デモ用パスワード（表示されません）")
fi
`);
  if (android) out.push(`
say "【Google Play】① サービスアカウントの鍵（JSON）※作り方は docs/manual-steps-android.md の『準備』"
PLAY_JSON=$(ask_file "ダウンロードした JSON ファイルの場所（ドラッグ＆ドロップ可）")
grep -q '"type": *"service_account"' "$PLAY_JSON" || { echo "サービスアカウントの JSON ではないようです"; exit 1; }

say "【Google Play】② アップロード用の署名鍵を作成（初回のみ・自動）"
KEYDIR="$HOME/store-keys/$REPO_NAME"
mkdir -p "$KEYDIR" && chmod 700 "$KEYDIR"
KS="$KEYDIR/upload-keystore.p12"
ANDROID_KEY_ALIAS=upload
if [ -f "$KS" ]; then
  echo "既存の署名鍵を使います: $KS"
  ANDROID_KEYSTORE_PASSWORD=$(cat "$KEYDIR/password.txt")
else
  KSPASS="$(openssl rand -hex 24)"
  export KSPASS
  if command -v keytool >/dev/null 2>&1; then
    keytool -genkeypair -storetype PKCS12 -keystore "$KS" -alias upload -keyalg RSA -keysize 2048 -validity 10000 \\
      -storepass:env KSPASS -keypass:env KSPASS -dname "CN=upload" >/dev/null 2>&1
  else
    TMPK=$(mktemp -d)
    openssl req -x509 -newkey rsa:2048 -nodes -keyout "$TMPK/k.pem" -out "$TMPK/c.pem" -days 10000 -subj "/CN=upload" >/dev/null 2>&1
    openssl pkcs12 -export -inkey "$TMPK/k.pem" -in "$TMPK/c.pem" -name upload -out "$KS" -passout env:KSPASS
    rm -rf "$TMPK"
  fi
  printf '%s' "$KSPASS" > "$KEYDIR/password.txt"
  chmod 600 "$KS" "$KEYDIR/password.txt"
  ANDROID_KEYSTORE_PASSWORD="$KSPASS"
  unset KSPASS
  echo "署名鍵を作成しました: $KEYDIR"
  echo "⚠ このフォルダは USB メモリやパスワード管理アプリ等に必ずバックアップしてください（なくすと更新に手続きが必要になります）"
fi
`);
  out.push(`
say "GitHub に非公開リポジトリ $REPO_NAME を作成しています…"
if [ ! -d .git ]; then git init -q -b main; fi
git add -A
git -c user.name="\${GIT_AUTHOR_NAME:-store-agent}" -c user.email="\${GIT_AUTHOR_EMAIL:-store-agent@users.noreply.github.com}" commit -q -m "ストア申請キット" || true
if ! git remote get-url origin >/dev/null 2>&1; then
  gh repo create "$REPO_NAME" --private --source . --remote origin >/dev/null
fi

say "秘密情報を GitHub Secrets に登録しています…"
put() { [ -n "$2" ] || return 0; printf '%s' "$2" | gh secret set "$1" >/dev/null && echo "  ✓ $1"; }
`);
  if (ios) out.push(`put ASC_KEY_ID "$ASC_KEY_ID"
put ASC_ISSUER_ID "$ASC_ISSUER_ID"
put ASC_KEY_P8_BASE64 "$(base64 < "$P8" | tr -d '\\n')"
put APPLE_TEAM_ID "$APPLE_TEAM_ID"
put REVIEW_FIRST_NAME "$REVIEW_FIRST_NAME"
put REVIEW_LAST_NAME "$REVIEW_LAST_NAME"
put REVIEW_PHONE "$REVIEW_PHONE"
put REVIEW_EMAIL "$REVIEW_EMAIL"
put DEMO_USER "$DEMO_USER"
put DEMO_PASSWORD "$DEMO_PASSWORD"
unset ASC_KEY_ID ASC_ISSUER_ID REVIEW_PHONE REVIEW_EMAIL DEMO_PASSWORD
`);
  if (android) out.push(`put PLAY_SERVICE_ACCOUNT_JSON_BASE64 "$(base64 < "$PLAY_JSON" | tr -d '\\n')"
put ANDROID_KEYSTORE_BASE64 "$(base64 < "$KS" | tr -d '\\n')"
put ANDROID_KEYSTORE_PASSWORD "$ANDROID_KEYSTORE_PASSWORD"
put ANDROID_KEY_ALIAS "$ANDROID_KEY_ALIAS"
unset ANDROID_KEYSTORE_PASSWORD
`);
  out.push(`
latest_run() { gh run list --workflow "$1" --limit 1 --json databaseId --jq '.[0].databaseId' 2>/dev/null || true; }
wait_run() { # ワークフロー名 実行前のID → 新しい実行の完了を待ち、そのIDを返す
  local id=""
  for _ in $(seq 1 30); do id=$(latest_run "$1"); [ -n "$id" ] && [ "$id" != "$2" ] && break; sleep 4; done
  [ -n "$id" ] && { gh run watch "$id" --exit-status >/dev/null 2>&1 || true; }
  printf '%s' "$id"
}
not_ready() { [ -n "$1" ] && gh run view "$1" --log 2>/dev/null | grep -q "$2"; }

say "コードを送信して自動処理を開始します（数分〜数十分かかります。このまま待ってください）…"
B_IOS=$(latest_run appstore.yml); B_AND=$(latest_run googleplay.yml)
git push -q -u origin HEAD:main
NEED_IOS=0; NEED_AND=0
if [ "$DO_IOS" = 1 ]; then
  R=$(wait_run appstore.yml "$B_IOS")
  if not_ready "$R" "app_ready=false\\|まだアプリがありません"; then NEED_IOS=1; else echo "  ✓ App Store：処理完了（結果は GitHub の Actions 画面で確認できます）"; fi
fi
if [ "$DO_ANDROID" = 1 ]; then
  R=$(wait_run googleplay.yml "$B_AND")
  if not_ready "$R" "play_ready=false\\|まだアプリがありません"; then
    NEED_AND=1
    mkdir -p build && gh run download "$R" -n app-release-aab -D build >/dev/null 2>&1 && echo "  ✓ 初回アップロード用の build/app-release.aab をダウンロードしました"
  else echo "  ✓ Google Play：処理完了（結果は GitHub の Actions 画面で確認できます）"; fi
fi

if [ "$NEED_IOS" = 1 ] || [ "$NEED_AND" = 1 ]; then
  say "④ 初回だけの手作業（回答例つき）"
  if [ "$NEED_IOS" = 1 ]; then echo "  ・App Store：docs/manual-steps-ios.md（約10分）"; fi
  if [ "$NEED_AND" = 1 ]; then echo "  ・Google Play：docs/manual-steps-android.md（約20分）"; fi
  if command -v open >/dev/null; then
    if [ "$NEED_IOS" = 1 ]; then open docs/manual-steps-ios.md; open "https://appstoreconnect.apple.com/apps"; fi
    if [ "$NEED_AND" = 1 ]; then open docs/manual-steps-android.md; open "https://play.google.com/console"; fi
  fi
  read -r -p "終わったら Enter を押してください → 残りを全自動で進めます"
  if [ "$NEED_IOS" = 1 ]; then B=$(latest_run appstore.yml); gh workflow run appstore.yml -f submit=true; wait_run appstore.yml "$B" >/dev/null; echo "  ✓ App Store：審査に提出しました"; fi
  if [ "$NEED_AND" = 1 ]; then B=$(latest_run googleplay.yml); gh workflow run googleplay.yml -f track=config; wait_run googleplay.yml "$B" >/dev/null; echo "  ✓ Google Play：配信しました"; fi
fi

say "🎉 完了。結果はストアからメールで届きます。次回からは app.config.json の version を上げて push するだけで、選んだストアすべてに再申請されます。"
`);
  return out.join('');
}

export function buildPrivacyPolicy(analysis, o) {
  const s = sig(analysis);
  const items = ['お問い合わせ時にご提供いただく情報'];
  if (s.login || s.signup) items.push('アカウント登録時のメールアドレス等');
  if (s.analytics) items.push('アクセス解析ツールによる利用状況（個人を特定しない形式）');
  if (s.photos || s.camera) items.push('利用者がアップロードした画像');
  if (s.ai || s.chat) items.push('AI機能・チャット機能に入力された内容');
  return `<!DOCTYPE html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>プライバシーポリシー｜${htmlEsc(o.appName)}</title>
<style>body{font-family:-apple-system,"Hiragino Sans",sans-serif;max-width:720px;margin:auto;padding:24px;line-height:1.8;color:#1f2430}</style>
</head><body>
<!-- ひな形です。内容を実際の運用に合わせて確認・修正してから公開してください -->
<h1>プライバシーポリシー</h1>
<p>${htmlEsc(o.appName)}（以下「本サービス」）は、利用者の個人情報を次のとおり取り扱います。</p>
<h2>1. 取得する情報</h2><ul>${items.map((i) => `<li>${htmlEsc(i)}</li>`).join('')}</ul>
<h2>2. 利用目的</h2><ul><li>本サービスの提供・改善</li><li>お問い合わせへの対応</li><li>不正利用の防止</li></ul>
<h2>3. 第三者提供</h2><p>法令に基づく場合を除き、本人の同意なく第三者に提供しません。</p>
<h2>4. 安全管理</h2><p>通信の暗号化（HTTPS）、保存データの暗号化、アクセスできる人の制限などの対策を行います。</p>
<h2>5. 削除の請求</h2><p>ご本人からの請求により、保有する個人情報を削除します。${s.signup ? 'アプリ内の「アカウント削除」からも削除できます。' : ''}</p>
<h2>6. お問い合わせ</h2><p><a href="${htmlEsc(o.supportUrl || o.url)}">${htmlEsc(o.supportUrl || o.url)}</a></p>
<p>制定日：${new Date().toISOString().slice(0, 10)}</p>
</body></html>
`;
}

function buildReadme(o) {
  const ios = has(o, 'ios');
  const android = has(o, 'android');
  const stores = o.platforms.map((p) => PLATFORMS[p]).join(' と ');
  const auto = ['アプリ化', 'アイコン作成', 'スクリーンショット撮影', '説明文登録', 'ビルド', '署名', 'アップロード', ...(ios ? ['審査提出'] : []), ...(android ? ['配信'] : [])].join('・');
  return `# ${o.appName} — ストア申請キット（${stores}）

このフォルダには、Webアプリ（${o.url}）をスマホアプリにして **${stores} への申請まで自動で行う** ための一式が入っています。

## あなたの作業は2回だけ

| いつ | やること | 時間 |
|---|---|---|
| 1回目 | ターミナルで \`bash setup.sh\` を実行し、質問に答える | 約5分 |
| 2回目 | 画面の案内どおり、ストアの管理画面で初回の設定をする（回答例つき） | ${ios && android ? '約30分' : ios ? '約10分' : '約20分'} |

それ以外（${auto}）は **GitHub Actions が全自動** で行います。${ios ? 'Mac は不要です（iOS のビルドは GitHub の Mac で行います）。' : ''}

## 事前に必要なもの
- GitHub アカウントと GitHub CLI（\`gh\`）：https://cli.github.com
${ios ? '- 【App Store】Apple Developer Program の登録（年額）と App Store Connect の APIキー（.p8、役割「Admin」）\n' : ''}${android ? '- 【Google Play】Google Play Console の登録（初回のみ登録料）とサービスアカウントの鍵（JSON）※作り方は docs/manual-steps-android.md\n' : ''}
## 2回目以降のアップデート
\`app.config.json\` の \`version\` を上げて push するだけで、選んだストアすべてに自動で再申請されます。
${android ? '\nGoogle Play の配信先は `app.config.json` の `playTrack`（internal = 内部テスト / alpha = クローズドテスト / production = 本番）で切り替えます。\n' : ''}
## ファイルの説明
| ファイル | 役割 |
|---|---|
| app.config.json | アプリ名・アプリID・バージョンなど全設定（ここだけ直せばOK） |
${ios ? '| fastlane/metadata/ios/ | App Store に表示される名前・説明文・キーワード |\n| .github/workflows/appstore.yml | App Store 自動申請パイプライン |\n| docs/manual-steps-ios.md | App Store 初回だけの手作業（回答例つき） |\n' : ''}${android ? '| fastlane/metadata/android/ | Google Play に表示される名前・説明文 |\n| .github/workflows/googleplay.yml | Google Play 自動申請パイプライン |\n| docs/manual-steps-android.md | Google Play 初回だけの手作業（回答例つき） |\n' : ''}| scripts/ | アプリ化・アイコン・スクリーンショット・事前チェック |
| docs/privacy-policy.html | プライバシーポリシーのひな形（必要な場合） |

## セキュリティ
- 秘密鍵・連絡先・パスワードは GitHub Secrets にだけ保存され、ファイルやログには残りません
${android ? '- Google Play の署名鍵はあなたのPCの `~/store-keys/` に保存されます。**必ずバックアップしてください**\n' : ''}- .gitignore で鍵ファイルを除外しています
- 依存ライブラリは Dependabot が毎週更新を提案します
`;
}
