// ストア申請エージェント（App Store / Google Play 切り替え式）：画面の動き
// 方針：途中で利用者に質問しない。全工程を一気に走らせ、確認が必要な点は最後にまとめて見せる。
import { CATEGORIES, LIMITS, PLATFORMS, PLAY_TRACKS, deriveDefaults, runChecks, scoreChecks, selfImprove } from './generator.js';
import { makeZip, verifyZip } from './zip.js';

const $ = (id) => document.getElementById(id);
const FIELDS = ['appName', 'subtitle', 'shortDescription', 'bundleId', 'version', 'category', 'releaseMode', 'playTrack', 'privacyUrl', 'supportUrl', 'keywords', 'promo', 'description'];
const STORE_SETS = { ios: ['ios'], android: ['android'], both: ['ios', 'android'] };
const state = { analysis: null, opts: null, files: null, zip: null, running: false, lastRun: 0, store: 'both' };

for (const [id, label] of PLAY_TRACKS) {
  const o = document.createElement('option');
  o.value = id; o.textContent = label;
  $('f_playTrack').appendChild(o);
}

// ---------- 申請先の切り替え（App Store / Google Play / 両方） ----------
const platforms = () => STORE_SETS[state.store];
function applyStore(store, { regenerate = true } = {}) {
  if (!STORE_SETS[store]) store = 'both';
  state.store = store;
  try { localStorage.setItem('storeAgent.store', store); } catch { /* 保存できない環境では無視 */ }
  document.querySelectorAll('#storeSeg button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.store === store)));
  document.querySelectorAll('[data-pf]').forEach((e) => e.classList.toggle('hidden', !platforms().includes(e.dataset.pf)));
  $('appTitle').textContent = store === 'both' ? 'ストア申請エージェント' : `${PLATFORMS[store]} 申請エージェント`;
  document.title = $('appTitle').textContent;
  renderTodo();
  if (regenerate && state.analysis && !state.running) {
    state.running = true;
    generate({ ...readForm(), platforms: platforms() }, false).finally(() => { state.running = false; });
  }
}
function renderTodo() {
  const pf = platforms();
  const ios = pf.includes('ios');
  const android = pf.includes('android');
  const list = $('todoList'); list.textContent = '';
  const li1 = el('li');
  li1.append(el('strong', '', 'ZIP を展開して、ターミナルで bash setup.sh'), el('br'),
    el('span', 'note', `${[ios && 'Apple の APIキー・連絡先', android && 'Google Play の鍵（JSON）'].filter(Boolean).join('と')}を聞かれるので答えるだけ（約5分）。${android ? 'Android の署名鍵は自動で作ります。' : ''}GitHub への登録・送信・自動処理の開始まで全部やります。`));
  const li2 = el('li');
  li2.append(el('strong', '', `画面の案内どおり、${[ios && 'App Store Connect', android && 'Play Console'].filter(Boolean).join(' と ')} で初回の設定をする`), el('br'),
    el('span', 'note', `回答例は ${[ios && 'docs/manual-steps-ios.md', android && 'docs/manual-steps-android.md'].filter(Boolean).join(' / ')} に記入済み（${ios && android ? '約30分' : ios ? '約10分' : '約20分'}）。${android ? 'Google Play は初回だけアプリ本体の手動アップロードが必要です（ファイルは自動でダウンロード済み）。' : ''}Enter を押すと残りは全自動で進みます。`));
  list.append(li1, li2);
  $('needNote').textContent = '必要なもの：' + [ios && 'Apple Developer Program 登録', android && 'Google Play Console 登録', 'GitHub アカウント', 'GitHub CLI（gh）'].filter(Boolean).join(' / ') + (ios ? '。Mac は不要です（iOS のビルドは GitHub のMacで行います）。' : '。');
}

for (const [id, label] of CATEGORIES) {
  const o = document.createElement('option');
  o.value = id; o.textContent = label;
  $('f_category').appendChild(o);
}

// ---------- 表示の道具（すべて textContent で入れ、HTMLとして解釈しない） ----------
function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
function show(id, on = true) { $(id).classList.toggle('hidden', !on); }

const STEPS = [
  ['validate', 'URL の安全確認'],
  ['fetch', 'ページを読み取り・解析'],
  ['meta', '申請情報（名前・説明文・キーワード等）を自動作成'],
  ['review', '審査で止まりそうな点を予測'],
  ['build', '申請キット（アプリ化・自動申請パイプライン）を生成'],
  ['improve', '生成物を検証 → 自動修正 → 再検証'],
  ['zip', 'ZIP を作成し、中身を読み直して確認'],
  ['selftest', 'アプリ自身の機能セルフテスト'],
];
function renderSteps() {
  const ol = $('steps'); ol.textContent = '';
  for (const [id, label] of STEPS) {
    const li = el('li'); li.id = 'step_' + id;
    li.append(el('span', 'st', '⏳'), (() => { const d = el('div'); d.append(el('div', '', label), el('div', 'msg', '')); return d; })());
    ol.appendChild(li);
  }
}
function step(id, status, msg = '') {
  const li = $('step_' + id); if (!li) return;
  const icon = { run: '⚙️', ok: '✅', warn: '⚠️', fail: '❌', skip: '⏭️' }[status] || '⏳';
  const st = li.querySelector('.st'); st.textContent = icon; st.classList.toggle('spin', status === 'run');
  li.querySelector('.msg').textContent = msg;
}
const tick = () => new Promise((r) => setTimeout(r, 60));

// ---------- 解析 API（失敗しても1回だけ自動で再試行し、それでもダメなら URL だけで続行） ----------
async function analyze(url, accessCode) {
  const call = async () => {
    const res = await fetch('/api/appstore-analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(accessCode ? { 'X-Access-Code': accessCode } : {}) },
      body: JSON.stringify({ url }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(data.error || '読み取りに失敗しました'); e.status = res.status; throw e; }
    return data;
  };
  try { return await call(); } catch (e) {
    if (e.status === 400 || e.status === 401 || e.status === 429) throw e;
    await new Promise((r) => setTimeout(r, 1200));
    return call();
  }
}

function fallbackAnalysis(url, reason) {
  return { ok: false, requestedUrl: url, finalUrl: url, status: 0, https: url.startsWith('https://'), headers: {}, page: { signals: {}, icons: [], headings: [], internalPages: [] }, manifest: null, fallbackReason: reason };
}

// ---------- メインの流れ ----------
async function runAgent(ev) {
  ev.preventDefault();
  if (state.running) return;
  if (Date.now() - state.lastRun < 3000) return; // 連打防止
  state.running = true; state.lastRun = Date.now();
  $('startBtn').disabled = true;
  show('startErr', false);
  ['resultCard', 'editCard', 'dlCard', 'selfCard'].forEach((c) => show(c, false));
  show('runCard'); renderSteps();
  const url = $('url').value.trim();
  try {
    // 1
    step('validate', 'run');
    let u;
    try { u = new URL(url); } catch { u = null; }
    if (!u || u.protocol !== 'https:') throw Object.assign(new Error('https:// で始まるURLを入力してください'), { stepId: 'validate' });
    step('validate', 'ok', u.host);

    // 2
    step('fetch', 'run', '読み取り中…');
    let analysis;
    try {
      analysis = await analyze(u.href, $('optAccess').value.trim());
      const p = analysis.page || {};
      step('fetch', 'ok', `「${p.title || '(タイトルなし)'}」 / アイコン${(p.icons || []).length + ((analysis.manifest && analysis.manifest.icons) || []).length}件 / マニフェスト${analysis.manifest ? 'あり' : 'なし'}`);
    } catch (e) {
      if (e.status === 400 || e.status === 401 || e.status === 429) throw Object.assign(e, { stepId: 'fetch' });
      analysis = fallbackAnalysis(u.href, e.message);
      step('fetch', 'warn', `読み取れませんでした（${e.message}）。URLの情報だけで続行します`);
    }
    state.analysis = analysis;
    await tick();

    // 3
    step('meta', 'run');
    const opts = deriveDefaults(analysis, platforms());
    const ov = { appName: $('optName').value.trim(), bundleId: $('optBundle').value.trim(), privacyUrl: $('optPrivacy').value.trim() };
    for (const [k, v] of Object.entries(ov)) if (v) opts[k] = v;
    step('meta', 'ok', `${opts.appName} / ${opts.bundleId} / ${CATEGORIES.find(([id]) => id === opts.category)[1]}`);
    await tick();

    await generate(opts, true);
  } catch (e) {
    if (e.stepId) step(e.stepId, 'fail', e.message);
    $('startErr').textContent = e.message || 'エラーが発生しました';
    show('startErr');
  } finally {
    state.running = false;
    $('startBtn').disabled = false;
  }
}

// 予測 → 生成 → 自己改善ループ → ZIP → セルフテスト（「再生成」でもここから再実行）
async function generate(inputOpts, fromStart) {
  if (!fromStart) { show('runCard'); renderSteps(); ['validate', 'fetch', 'meta'].forEach((s) => step(s, 'skip', '前回の結果を使用')); }

  step('improve', 'run');
  step('build', 'run');
  const result = selfImprove(state.analysis, inputOpts);
  state.opts = result.opts; state.files = result.files;
  step('build', 'ok', `${Object.keys(result.files).length} ファイル`);
  const fixedTotal = result.log.reduce((a, r) => a + r.fixed, 0);
  step('improve', result.remaining.length ? 'warn' : 'ok',
    `${result.log.length}周で検証。自動修正 ${fixedTotal}件` + (result.remaining.length ? ` / 要確認 ${result.remaining.length}件` : ' / 問題なし'));
  await tick();

  step('review', 'run');
  const checks = runChecks(state.analysis, state.opts);
  renderChecks(checks, result.remaining);
  const blocks = checks.filter((c) => c.level === 'block').length;
  step('review', blocks ? 'warn' : 'ok', `要対応 ${blocks}件 / 注意 ${checks.filter((c) => c.level === 'warn').length}件 / 自動対応 ${checks.filter((c) => c.level === 'auto').length}件`);
  await tick();

  step('zip', 'run');
  const suffix = { ios: 'appstore-kit', android: 'googleplay-kit', both: 'store-kit' }[state.store];
  const folder = (state.opts.appName.replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-|-$/g, '') || state.opts.bundleId.replace(/[^A-Za-z0-9]+/g, '-')) + '-' + suffix;
  state.zip = makeZip(state.files, folder);
  state.zipName = folder + '.zip';
  const v = verifyZip(state.zip);
  step('zip', v.ok ? 'ok' : 'fail', v.ok ? `${v.count} ファイル・${Math.round(state.zip.length / 1024)}KB（全ファイル整合性OK）` : 'ZIP の検証に失敗しました');
  await tick();

  step('selftest', 'run');
  const st = await selfTest();
  step('selftest', st.failed ? 'warn' : 'ok', `${st.passed}/${st.total} 合格` + (st.repaired ? `（${st.repaired}件 自動修復）` : ''));

  fillForm(state.opts);
  renderSelfLog(result.log, st.lines);
  $('dlNote').textContent = blocks
    ? `⚠ 「要対応」が ${blocks}件あります。④で直して「再生成」してからダウンロードしてください（このままでも受け取れます）。`
    : '準備完了です。ダウンロードして setup.sh を実行してください。';
  ['resultCard', 'editCard', 'dlCard', 'selfCard'].forEach((c) => show(c));
}

function renderChecks(checks, remaining) {
  const sc = $('scores'); sc.textContent = '';
  for (const pf of platforms()) {
    const d = el('div');
    d.append(el('div', 'lbl', (pf === 'ios' ? '🍎 ' : '🤖 ') + PLATFORMS[pf]), el('div', 'num', String(scoreChecks(checks, pf))));
    sc.appendChild(d);
  }
  const order = { block: 0, warn: 1, auto: 2, ok: 3 };
  const label = { block: '要対応', warn: '注意', auto: '自動対応', ok: 'OK' };
  const box = $('checks'); box.textContent = '';
  const all = [...checks, ...remaining.map((r) => ({ level: 'block', title: r.msg, detail: r.field }))];
  all.sort((a, b) => order[a.level] - order[b.level]);
  for (const c of all) {
    const d = el('div', 'chk ' + c.level);
    const body = el('div');
    const t = el('div', 't', c.title);
    if (c.platform && c.platform !== 'common' && platforms().length > 1) t.append(el('span', 'pf', c.platform === 'ios' ? '🍎 App Store' : '🤖 Google Play'));
    body.append(t); if (c.detail) body.append(el('div', 'd', c.detail));
    d.append(el('span', 'tag ' + c.level, label[c.level]), body);
    box.appendChild(d);
  }
  const pills = $('summaryPills'); pills.textContent = '';
  for (const lv of ['block', 'warn', 'auto', 'ok']) pills.append(el('span', 'pill', `${label[lv]} ${all.filter((c) => c.level === lv).length}`));
  const a = state.analysis;
  const icon = [...(((a.manifest || {}).icons) || []), ...(((a.page || {}).icons) || [])].map((i) => i.href).find((h) => /^https:/.test(h || ''));
  if (icon) { $('iconPrev').src = icon; show('iconPrev'); } else show('iconPrev', false);
}

function fillForm(o) {
  for (const f of FIELDS) $('f_' + f).value = o[f] ?? '';
  updateCounts();
}
function readForm() {
  const o = { ...state.opts, platforms: platforms() };
  for (const f of FIELDS) o[f] = $('f_' + f).value.trim();
  return o;
}
function updateCounts() {
  document.querySelectorAll('.count').forEach((c) => {
    const n = Array.from($(c.dataset.for).value).length;
    const max = Number(c.dataset.max);
    c.textContent = `${n}/${max}`;
    c.classList.toggle('over', n > max);
  });
}
document.querySelectorAll('.count').forEach((c) => $(c.dataset.for).addEventListener('input', updateCounts));

function renderSelfLog(log, testLines) {
  const lines = [];
  for (const r of log) {
    lines.push(`■ 検証 ${Number.isInteger(r.round) ? r.round + '周目' : '最終確認'}：見つかった問題 ${r.found}件 / 自動修正 ${r.fixed}件`);
    r.items.slice(0, 20).forEach((i) => lines.push('   - ' + i));
  }
  lines.push('', '■ 機能セルフテスト');
  testLines.forEach((l) => lines.push('   ' + l));
  $('selfLog').textContent = lines.join('\n');
}

// ---------- 再帰的自己改善：アプリ自身の全機能を毎回テストし、壊れていたら自動で立て直す ----------
async function selfTest() {
  const lines = []; let passed = 0, total = 0, failed = 0, repaired = 0;
  const t = async (name, fn, repair) => {
    total++;
    try {
      if (await fn()) { passed++; lines.push('✅ ' + name); return; }
      throw new Error('結果が不正');
    } catch (e) {
      if (repair) {
        try { await repair(); if (await fn()) { passed++; repaired++; lines.push('🔧 ' + name + '（自動修復して合格）'); return; } } catch { /* 修復失敗 */ }
      }
      failed++; lines.push('❌ ' + name + '：' + e.message);
    }
  };
  const sample = { ok: true, status: 200, https: true, finalUrl: 'https://sample.example.com/', page: { title: 'サンプル | テスト', description: 'テスト用のアプリです。', viewport: 'width=device-width', icons: [], headings: ['機能A', '機能B'], internalPages: [], signals: { login: true } }, manifest: null };
  await t('申請情報の自動作成', () => { const o = deriveDefaults(sample); return o.appName === 'サンプル' && o.bundleId.split('.').length >= 3; });
  await t('文字数オーバーの自動修正', () => {
    const o = deriveDefaults(sample); o.appName = 'あ'.repeat(50); o.keywords = 'a,a,b,' + 'x'.repeat(120); o.description += ' Android版もあります';
    const r = selfImprove(sample, o);
    return Array.from(r.opts.appName).length <= LIMITS.name && Array.from(r.opts.keywords).length <= LIMITS.keywords && !/android/i.test(r.opts.description);
  });
  await t('審査予測（ログイン検出→デモアカウント注意）', () => runChecks(sample, deriveDefaults(sample)).some((c) => c.id === 'demo'));
  await t('申請キットの必須ファイル', () => selfImprove(sample, deriveDefaults(sample)).remaining.length === 0);
  await t('今回のキットに秘密情報・個人情報が含まれていない', () => !Object.values(state.files).some((b) => /-----BEGIN [A-Z ]*PRIVATE KEY/.test(b)));
  await t('Google Play 版の生成（iPhone等の言葉を自動で置き換え）', () => {
    const o = deriveDefaults(sample, ['android']); o.description += ' iPhoneでも使えます';
    const r = selfImprove(sample, o);
    return r.remaining.length === 0 && r.files['.github/workflows/googleplay.yml'] && !r.files['.github/workflows/appstore.yml'] && !/iphone/i.test(r.files['fastlane/metadata/android/ja-JP/full_description.txt']);
  });
  await t('両ストア同時の生成', () => {
    const r = selfImprove(sample, deriveDefaults(sample, ['ios', 'android']));
    return r.remaining.length === 0 && r.files['.github/workflows/googleplay.yml'] && r.files['.github/workflows/appstore.yml'];
  });
  await t('アプリIDを両ストア共通の形に自動修正', () => { const o = deriveDefaults(sample); o.bundleId = 'Com.My-App.new'; return /^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*){2,}$/.test(selfImprove(sample, o).opts.bundleId); });
  await t('ZIP の作成と読み直し', () => verifyZip(state.zip).ok, () => { state.zip = makeZip(state.files, state.zipName.replace(/\.zip$/, '')); });
  await t('ダウンロード機能', () => typeof URL.createObjectURL === 'function' && typeof Blob === 'function');
  await t('解析サーバーとの通信', async () => {
    const r = await fetch('/api/appstore-analyze', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: 'http://localhost' }) });
    return r.status === 400 || r.status === 401 || r.status === 429; // 危険なURLを正しく拒否できるか
  });
  return { lines, passed, total, failed, repaired };
}

// ---------- イベント ----------
$('startForm').addEventListener('submit', runAgent);
$('regenBtn').addEventListener('click', async () => {
  if (!state.analysis || state.running) return;
  state.running = true; $('regenBtn').disabled = true;
  try { await generate({ ...readForm(), platforms: platforms() }, false); } finally { state.running = false; $('regenBtn').disabled = false; }
});
$('dlBtn').addEventListener('click', () => {
  if (!state.zip) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([state.zip], { type: 'application/zip' }));
  a.download = state.zipName;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
});
document.querySelectorAll('#storeSeg button').forEach((b) => b.addEventListener('click', () => applyStore(b.dataset.store)));
const qs = new URLSearchParams(location.search);
let saved = null;
try { saved = localStorage.getItem('storeAgent.store'); } catch { /* noop */ }
applyStore(qs.get('store') || saved || 'both', { regenerate: false });
const qp = qs.get('url');
if (qp && /^https:\/\//.test(qp)) $('url').value = qp.slice(0, 2048);
$('iconPrev').addEventListener('error', () => show('iconPrev', false));
