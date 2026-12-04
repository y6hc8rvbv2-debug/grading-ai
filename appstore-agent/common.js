// ストア申請エージェント：App Store / Google Play 共通の道具・初期値の推測・入力検証
export const LIMITS = {
  name: 30, subtitle: 30, keywords: 100, description: 4000, promo: 170, notes: 4000, // App Store
  shortDescription: 80, // Google Play
};

export const PLATFORMS = { ios: 'App Store', android: 'Google Play' };

export const CATEGORIES = [
  ['PRODUCTIVITY', '仕事効率化'], ['UTILITIES', 'ユーティリティ'], ['EDUCATION', '教育'], ['BUSINESS', 'ビジネス'],
  ['LIFESTYLE', 'ライフスタイル'], ['HEALTH_AND_FITNESS', 'ヘルスケア/フィットネス'], ['MEDICAL', 'メディカル'],
  ['FINANCE', 'ファイナンス'], ['ENTERTAINMENT', 'エンターテインメント'], ['SOCIAL_NETWORKING', 'ソーシャルネットワーキング'],
  ['NEWS', 'ニュース'], ['TRAVEL', '旅行'], ['FOOD_AND_DRINK', 'フード/ドリンク'], ['PHOTO_AND_VIDEO', '写真/ビデオ'],
  ['DEVELOPER_TOOLS', '開発ツール'], ['REFERENCE', '辞書/辞典/その他'], ['MUSIC', 'ミュージック'], ['SHOPPING', 'ショッピング'],
  ['SPORTS', 'スポーツ'], ['NAVIGATION', 'ナビゲーション'], ['WEATHER', '天気'], ['BOOKS', 'ブック'], ['GRAPHICS_AND_DESIGN', 'グラフィック/デザイン'],
];

// Play Console で選ぶカテゴリ名（App Store のカテゴリから対応付け）
export const PLAY_CATEGORY = {
  PRODUCTIVITY: '仕事効率化', UTILITIES: 'ツール', EDUCATION: '教育', BUSINESS: 'ビジネス', LIFESTYLE: 'ライフスタイル',
  HEALTH_AND_FITNESS: '健康＆フィットネス', MEDICAL: '医療', FINANCE: 'ファイナンス', ENTERTAINMENT: 'エンターテイメント',
  SOCIAL_NETWORKING: 'ソーシャル', NEWS: 'ニュース＆雑誌', TRAVEL: '旅行＆地域', FOOD_AND_DRINK: 'フード＆ドリンク',
  PHOTO_AND_VIDEO: '写真', DEVELOPER_TOOLS: 'ツール', REFERENCE: '書籍＆参考書', MUSIC: '音楽＆オーディオ', SHOPPING: 'ショッピング',
  SPORTS: 'スポーツ', NAVIGATION: '地図＆ナビ', WEATHER: '天気', BOOKS: '書籍＆参考書', GRAPHICS_AND_DESIGN: 'アート＆デザイン',
};

export const PLAY_TRACKS = [
  ['internal', '内部テスト（最大100人・すぐ配信）'],
  ['alpha', 'クローズドテスト（新しい個人アカウントは本番前に必須）'],
  ['production', '本番（一般公開）'],
];

const SHARED_HOSTS = /(\.vercel\.app|\.netlify\.app|\.github\.io|\.pages\.dev|\.web\.app|\.firebaseapp\.com|\.onrender\.com|\.herokuapp\.com|\.glitch\.me|\.replit\.app|\.fly\.dev|\.railway\.app|\.streamlit\.app|\.azurewebsites\.net|\.amplifyapp\.com)$/i;
const JAVA_RESERVED = new Set('abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static super switch synchronized this throw throws transient try void volatile while true false null'.split(' '));

// ---------- 小さな道具 ----------
export const chars = (s) => Array.from(String(s || '')).length;
export const cut = (s, n) => Array.from(String(s || '')).slice(0, n).join('');
export const clean = (s) => String(s || '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
export const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'app';
export const isHttps = (u) => { try { return new URL(u).protocol === 'https:'; } catch { return false; } };
export const jsonStr = (v) => JSON.stringify(v, null, 2) + '\n';
export const rbq = (s) => '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/#\{/g, '\\#{') + '"';
export const htmlEsc = (s) => String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const hostOf = (u) => { try { return new URL(u).hostname; } catch { return ''; } };
export const sig = (analysis) => (((analysis && analysis.page) || {}).signals) || {};
export const has = (o, p) => (o.platforms || []).includes(p);

export function firstSentence(s, max) {
  const t = clean(s);
  if (!t) return '';
  const m = t.match(/^(.+?[。！？!?.])(\s|$)/);
  const one = m ? m[1] : t;
  return chars(one) <= max ? one.replace(/[。.]$/, '') : cut(one, max - 1) + '…';
}

function splitTitle(t) {
  return clean(String(t || '').split(/\s[|｜\-–—:：]\s|｜|\|/)[0]);
}

// ストアごとの書き換え（他社ストア・端末名は書けないため）
export function forIos(text) {
  return String(text || '').replace(/(android|google\s*play|グーグルプレイ|アンドロイド)/gi, '').replace(/ {2,}/g, ' ');
}
export function forPlay(text) {
  return String(text || '')
    .replace(/iPhone|iPad|iOS/g, 'スマートフォン')
    .replace(/App\s*Store|アップストア/gi, 'ストア')
    .replace(/Apple/g, '');
}

// アプリID：iOS（英数字・ハイフン・ピリオド）と Android（英小文字始まり・ハイフン不可）の両方で使える形に揃える
export function normalizeAppId(raw) {
  const parts = String(raw || '').toLowerCase().split('.')
    .map((p) => p.replace(/[^a-z0-9]/g, ''))
    .filter(Boolean)
    .map((p) => (/^\d/.test(p) ? 'a' + p : p))
    .map((p) => (JAVA_RESERVED.has(p) ? p + 'app' : p));
  while (parts.length < 3) parts.push(parts.length === 0 ? 'com' : 'app');
  return parts.join('.').slice(0, 150);
}
export const APP_ID_RE = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*){2,}$/;

// ---------- 初期値の推測 ----------
export function deriveDefaults(analysis, platforms = ['ios', 'android']) {
  const page = (analysis && analysis.page) || {};
  const mf = (analysis && analysis.manifest) || {};
  const finalUrl = (analysis && analysis.finalUrl) || (analysis && analysis.requestedUrl) || '';
  const host = hostOf(finalUrl);

  const name = cut(clean(mf.name || mf.short_name || page.siteName || splitTitle(page.ogTitle) || splitTitle(page.title) || host.split('.')[0] || 'My App'), LIMITS.name);
  const desc = clean(mf.description || page.description || page.ogDescription || '');

  let bundleId;
  const labels = host.replace(/^www\./, '').split('.').map((l) => l.replace(/[^A-Za-z0-9-]/g, '')).filter(Boolean);
  if (!labels.length) bundleId = 'com.example.' + slug(name).replace(/-/g, '');
  else if (SHARED_HOSTS.test(host)) {
    // 共有ホスト（vercel.app 等）は URL がランダム文字を含むため、アプリ名かURL先頭の単語から短く作る
    const fromName = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '').replace(/^\d+/, '');
    const fromHost = (labels[0].split('-')[0] || '').toLowerCase().replace(/^\d+/, '');
    bundleId = 'com.' + ((fromName.length >= 3 ? fromName : fromHost) || 'webapp').slice(0, 20) + '.app';
  } else bundleId = labels.slice().reverse().join('.') + '.app';

  const year = new Date().getFullYear();
  const origin = (() => { try { return new URL(finalUrl).origin; } catch { return ''; } })();
  const opts = {
    platforms: platforms.slice(),
    url: finalUrl,
    appName: name,
    subtitle: firstSentence(desc, LIMITS.subtitle) || cut(name + 'を、スマホでもっと手軽に', LIMITS.subtitle),
    shortDescription: firstSentence(desc, LIMITS.shortDescription) || cut(`${name}をスマートフォンで手軽に使えるアプリ`, LIMITS.shortDescription),
    description: '',
    keywords: '',
    promo: '',
    category: guessCategory(analysis),
    bundleId: normalizeAppId(bundleId),
    version: '1.0.0',
    sku: slug(name).replace(/-/g, '') + '-' + year,
    privacyUrl: page.privacyUrl || '',
    supportUrl: page.supportUrl || origin || finalUrl,
    marketingUrl: origin || finalUrl,
    copyright: `${year} ${name}`,
    releaseMode: 'manual',
    playTrack: 'internal',
    themeColor: mf.theme_color || page.themeColor || '#ffffff',
    backgroundColor: mf.background_color || '#ffffff',
  };
  if (opts.sku === '-' + year) opts.sku = 'app-' + year;
  opts.description = buildDescription(analysis, opts);
  opts.keywords = buildKeywords(analysis, opts);
  opts.promo = firstSentence(desc, LIMITS.promo) || cut(`${name}がスマートフォンアプリになりました。`, LIMITS.promo);
  return opts;
}

export function guessCategory(analysis) {
  const p = (analysis && analysis.page) || {};
  const mfc = ((analysis && analysis.manifest && analysis.manifest.categories) || []).join(' ');
  const t = [p.title, p.description, (p.headings || []).join(' '), p.textSample, mfc].join(' ').toLowerCase();
  const rules = [
    ['UTILITIES', /セキュリティ|不正ログイン|不正アクセス|フィッシング|security|phishing|vpn/],
    ['EDUCATION', /教育|学習|勉強|テスト|採点|小学|中学|受験|education|learn|quiz|school/],
    ['HEALTH_AND_FITNESS', /健康|運動|フィットネス|ダイエット|睡眠|health|fitness|workout/],
    ['MEDICAL', /医療|病院|診療|薬|medical|clinic/],
    ['FINANCE', /家計|お金|資産|投資|会計|経費|finance|money|budget|invoice/],
    ['FOOD_AND_DRINK', /レシピ|料理|食事|飲食|recipe|food|restaurant/],
    ['TRAVEL', /旅行|観光|ホテル|travel|trip/],
    ['SHOPPING', /ショップ|通販|買い物|shop|store|cart/],
    ['SOCIAL_NETWORKING', /sns|コミュニティ|友達|social|community/],
    ['PHOTO_AND_VIDEO', /写真|動画|カメラ|photo|video/],
    ['DEVELOPER_TOOLS', /開発者|プログラミング|api|developer|github|コード/],
    ['NEWS', /ニュース|news/],
    ['BUSINESS', /業務|営業|顧客|請求|チーム|business|crm|team/],
    ['PRODUCTIVITY', /タスク|メモ|予定|効率|自動化|エージェント|agent|todo|note|task|productivity|ai/],
  ];
  for (const [id, re] of rules) if (re.test(t)) return id;
  return 'UTILITIES';
}

export function buildDescription(analysis, opts) {
  const p = (analysis && analysis.page) || {};
  const mf = (analysis && analysis.manifest) || {};
  const intro = clean(mf.description || p.description || p.ogDescription || '');
  const feats = [...new Set((p.headings || []).map(clean))]
    .filter((h) => h && chars(h) <= 40 && h !== opts.appName && !/ログイン|login|sign|メニュー|menu|お問い合わせ|copyright|©/i.test(h))
    .slice(0, 6);
  const lines = [];
  lines.push(intro ? `${opts.appName}は、${intro}` : `${opts.appName}は、毎日の作業をスマートフォンから手軽に行えるアプリです。`);
  lines.push('', '■ 主な特長');
  if (feats.length) feats.forEach((f) => lines.push('・' + f));
  else lines.push('・スマートフォンに最適化された画面で、すぐに使い始められます', '・ホーム画面からワンタップで起動できます');
  lines.push('', '■ ご利用にあたって', '・ご利用にはインターネット接続が必要です。');
  if (p.signals && p.signals.login) lines.push('・一部の機能はアカウントへのログインが必要です。');
  if (opts.privacyUrl) lines.push(`・プライバシーポリシー：${opts.privacyUrl}`);
  return cut(lines.join('\n'), LIMITS.description);
}

const STOP = new Set(['こちら', 'ください', 'について', 'できます', 'ログイン', 'メニュー', 'ホーム', 'トップ', 'お問い合わせ', 'プライバシーポリシー', '利用規約', '新規登録', '会員登録', '機能', 'サポート', 'with', 'and', 'the', 'for', 'your', 'you', 'our', 'app', 'https', 'http', 'www', 'com', 'login', 'menu', 'home']);
const CAT_WORDS = {
  EDUCATION: ['学習', '勉強', '教育'], PRODUCTIVITY: ['効率化', '自動化', 'AI'], UTILITIES: ['便利', 'ツール'],
  BUSINESS: ['業務', 'ビジネス'], FINANCE: ['家計', 'お金'], HEALTH_AND_FITNESS: ['健康', '習慣'],
};

export function buildKeywords(analysis, opts) {
  const p = (analysis && analysis.page) || {};
  const src = [p.title, p.description, (p.headings || []).join(' '), cut(p.textSample, 600)].join(' ');
  const tokens = src.match(/[一-龠々]{2,8}|[ァ-ヴー]{2,12}|[A-Za-z][A-Za-z0-9+]{2,20}/g) || [];
  const freq = new Map();
  for (const t of tokens) { const k = t.trim(); if (!STOP.has(k.toLowerCase())) freq.set(k, (freq.get(k) || 0) + 1); }
  const nameLc = String(opts.appName || '').toLowerCase();
  const ranked = [...freq.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k).filter((k) => !nameLc.includes(k.toLowerCase()));
  const out = [];
  for (const k of [...ranked, ...(CAT_WORDS[opts.category] || [])]) {
    if (out.some((o) => o.toLowerCase() === k.toLowerCase())) continue;
    if (chars([...out, k].join(',')) > LIMITS.keywords) continue;
    out.push(k);
    if (out.length >= 15) break;
  }
  return out.join(',');
}

// ---------- 入力の検証（自動修正つき） ----------
const IOS_FORBIDDEN = /(android|google\s*play|グーグルプレイ|アンドロイド)/i;
const PLAY_FORBIDDEN = /(iphone|ipad|\bios\b|app\s*store|アップストア)/i;
const PII_PATTERNS = [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, /0\d{1,4}-\d{1,4}-\d{3,4}/g];

export function validateOptions(o) {
  const issues = [];
  const add = (field, msg, fix) => issues.push({ field, msg, fix });
  if (!Array.isArray(o.platforms) || !o.platforms.length || o.platforms.some((p) => !PLATFORMS[p])) add('platforms', '申請先が不正', (x) => { x.platforms = ['ios', 'android']; });
  if (chars(o.appName) < 2) add('appName', 'アプリ名が短すぎます', (x) => { x.appName = 'My App'; });
  if (chars(o.appName) > LIMITS.name) add('appName', `アプリ名は${LIMITS.name}文字以内`, (x) => { x.appName = cut(x.appName, LIMITS.name); });
  if (chars(o.subtitle) > LIMITS.subtitle) add('subtitle', `サブタイトルは${LIMITS.subtitle}文字以内`, (x) => { x.subtitle = cut(x.subtitle, LIMITS.subtitle - 1) + '…'; });
  if (o.subtitle && o.subtitle === o.appName) add('subtitle', 'サブタイトルがアプリ名と同じです', (x) => { x.subtitle = cut(x.appName + 'をスマホで', LIMITS.subtitle); });
  if (has(o, 'android') && !clean(o.shortDescription)) add('shortDescription', '簡単な説明（Google Play）が空です', (x) => { x.shortDescription = cut(firstSentence(x.description, LIMITS.shortDescription) || x.appName, LIMITS.shortDescription); });
  if (chars(o.shortDescription) > LIMITS.shortDescription) add('shortDescription', `簡単な説明は${LIMITS.shortDescription}文字以内`, (x) => { x.shortDescription = cut(x.shortDescription, LIMITS.shortDescription - 1) + '…'; });
  if (!clean(o.description)) add('description', '説明文が空です', (x) => { x.description = `${x.appName}は、スマートフォンから手軽に使えるアプリです。`; });
  if (chars(o.description) > LIMITS.description) add('description', `説明文は${LIMITS.description}文字以内`, (x) => { x.description = cut(x.description, LIMITS.description); });
  if (chars(o.promo) > LIMITS.promo) add('promo', `プロモーションテキストは${LIMITS.promo}文字以内`, (x) => { x.promo = cut(x.promo, LIMITS.promo); });
  // 共通の文章に、片方のストアで書けない言葉が入っていないか（各ストアのルール違反になる）
  for (const f of ['appName', 'subtitle', 'shortDescription', 'description', 'promo', 'keywords']) {
    const v = String(o[f] || '');
    if (has(o, 'ios') && IOS_FORBIDDEN.test(v)) add(f, '他社のスマホ・ストア名（Android等）は App Store で書けません（ガイドライン2.3.10）', (x) => { x[f] = forIos(x[f]).replace(/[・、,]\s*(?=[・、,\n]|$)/g, ''); });
    if (has(o, 'android') && PLAY_FORBIDDEN.test(v)) add(f, 'iPhone・App Store 等の名前は Google Play で書けません（メタデータポリシー）', (x) => { x[f] = forPlay(x[f]); });
    if (PII_PATTERNS.some((re) => { re.lastIndex = 0; return re.test(v); })) add(f, '個人のメール・電話番号は載せません（個人情報の最小化）', (x) => { PII_PATTERNS.forEach((re) => { x[f] = String(x[f]).replace(re, ''); }); });
  }
  const kw = String(o.keywords || '');
  const normKw = kw.split(/[,、，\s]+/).map((k) => k.trim()).filter(Boolean);
  const dedup = normKw.filter((k, i) => normKw.findIndex((z) => z.toLowerCase() === k.toLowerCase()) === i)
    .filter((k) => k.toLowerCase() !== String(o.appName).toLowerCase());
  if (dedup.join(',') !== kw) add('keywords', 'キーワードの区切り・重複・アプリ名を整理', (x) => { x.keywords = dedup.join(','); });
  if (chars(dedup.join(',')) > LIMITS.keywords) add('keywords', `キーワードは${LIMITS.keywords}文字以内`, (x) => {
    const out = []; for (const k of dedup) { if (chars([...out, k].join(',')) <= LIMITS.keywords) out.push(k); } x.keywords = out.join(',');
  });
  if (!APP_ID_RE.test(o.bundleId || '') || String(o.bundleId).length > 150) add('bundleId', 'アプリIDは英小文字と数字をピリオドで3つ以上つないだ形（例: com.example.app）', (x) => { x.bundleId = normalizeAppId(x.bundleId); });
  else if (String(o.bundleId).split('.').some((p) => JAVA_RESERVED.has(p))) add('bundleId', 'アプリIDに Android で使えない単語があります', (x) => { x.bundleId = normalizeAppId(x.bundleId); });
  if (!/^\d+(\.\d+){0,2}$/.test(o.version || '')) add('version', 'バージョンは 1.0.0 の形式', (x) => { x.version = '1.0.0'; });
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(o.sku || '')) add('sku', 'SKUは英数字のみ', (x) => { x.sku = x.bundleId.replace(/\./g, '-'); });
  if (!isHttps(o.url)) add('url', 'アプリのURLは https が必要です', null);
  for (const f of ['supportUrl', 'marketingUrl']) if (o[f] && !isHttps(o[f])) add(f, 'URLは https が必要です', (x) => { x[f] = x.url; });
  if (o.privacyUrl && !isHttps(o.privacyUrl)) add('privacyUrl', 'プライバシーポリシーURLは https が必要です', null);
  if (!/^\d{4}\s/.test(o.copyright || '')) add('copyright', '著作権表示は「2026 名前」の形式', (x) => { x.copyright = `${new Date().getFullYear()} ${x.appName}`; });
  if (!CATEGORIES.some(([id]) => id === o.category)) add('category', 'カテゴリが不正', (x) => { x.category = 'UTILITIES'; });
  if (!/^#[0-9a-fA-F]{3,8}$/.test(o.themeColor || '')) add('themeColor', '色の形式が不正', (x) => { x.themeColor = '#ffffff'; });
  if (!/^#[0-9a-fA-F]{3,8}$/.test(o.backgroundColor || '')) add('backgroundColor', '色の形式が不正', (x) => { x.backgroundColor = '#ffffff'; });
  if (!['manual', 'auto'].includes(o.releaseMode)) add('releaseMode', '公開方法が不正', (x) => { x.releaseMode = 'manual'; });
  if (!PLAY_TRACKS.some(([id]) => id === o.playTrack)) add('playTrack', '配信トラックが不正', (x) => { x.playTrack = 'internal'; });
  return issues;
}
