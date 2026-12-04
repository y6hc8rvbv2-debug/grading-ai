// App Store 申請エージェント：生成エンジン（ブラウザでも Node でも動く純粋な関数だけ）
// 1) 解析結果から申請情報の初期値を推測  2) 審査で止まりそうな点を予測
// 3) 申請キット（iOSアプリ化・メタデータ・自動申請パイプライン）を生成
// 4) 生成物を App Store のルールで検証し、自動修正 → 再検証を繰り返す（自己改善ループ）

export const LIMITS = { name: 30, subtitle: 30, keywords: 100, description: 4000, promo: 170, notes: 4000 };

export const CATEGORIES = [
  ['PRODUCTIVITY', '仕事効率化'], ['UTILITIES', 'ユーティリティ'], ['EDUCATION', '教育'], ['BUSINESS', 'ビジネス'],
  ['LIFESTYLE', 'ライフスタイル'], ['HEALTH_AND_FITNESS', 'ヘルスケア/フィットネス'], ['MEDICAL', 'メディカル'],
  ['FINANCE', 'ファイナンス'], ['ENTERTAINMENT', 'エンターテインメント'], ['SOCIAL_NETWORKING', 'ソーシャルネットワーキング'],
  ['NEWS', 'ニュース'], ['TRAVEL', '旅行'], ['FOOD_AND_DRINK', 'フード/ドリンク'], ['PHOTO_AND_VIDEO', '写真/ビデオ'],
  ['DEVELOPER_TOOLS', '開発ツール'], ['REFERENCE', '辞書/辞典/その他'], ['MUSIC', 'ミュージック'], ['SHOPPING', 'ショッピング'],
  ['SPORTS', 'スポーツ'], ['NAVIGATION', 'ナビゲーション'], ['WEATHER', '天気'], ['BOOKS', 'ブック'], ['GRAPHICS_AND_DESIGN', 'グラフィック/デザイン'],
];

const SHARED_HOSTS = /(\.vercel\.app|\.netlify\.app|\.github\.io|\.pages\.dev|\.web\.app|\.firebaseapp\.com|\.onrender\.com|\.herokuapp\.com|\.glitch\.me|\.replit\.app|\.fly\.dev|\.railway\.app|\.streamlit\.app|\.azurewebsites\.net|\.amplifyapp\.com)$/i;

const SECRET_NAMES = ['ASC_KEY_ID', 'ASC_ISSUER_ID', 'ASC_KEY_P8_BASE64', 'APPLE_TEAM_ID'];
const REVIEW_SECRET_NAMES = ['REVIEW_FIRST_NAME', 'REVIEW_LAST_NAME', 'REVIEW_PHONE', 'REVIEW_EMAIL', 'DEMO_USER', 'DEMO_PASSWORD'];

// ---------- 小さな道具 ----------
const chars = (s) => Array.from(String(s || '')).length;
export const cut = (s, n) => Array.from(String(s || '')).slice(0, n).join('');
const clean = (s) => String(s || '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'app';
const isHttps = (u) => { try { return new URL(u).protocol === 'https:'; } catch { return false; } };
const jsonStr = (v) => JSON.stringify(v, null, 2) + '\n';
const shq = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
const rbq = (s) => '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/#\{/g, '\\#{') + '"';
const htmlEsc = (s) => String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function firstSentence(s, max) {
  const t = clean(s);
  if (!t) return '';
  const m = t.match(/^(.+?[。！？!?.])(\s|$)/);
  const one = m ? m[1] : t;
  return chars(one) <= max ? one.replace(/[。.]$/, '') : cut(one, max - 1) + '…';
}

function splitTitle(t) {
  return clean(String(t || '').split(/\s[|｜\-–—:：]\s|｜|\|/)[0]);
}

// ---------- 1) 初期値の推測 ----------
export function deriveDefaults(analysis) {
  const page = (analysis && analysis.page) || {};
  const mf = (analysis && analysis.manifest) || {};
  const finalUrl = (analysis && analysis.finalUrl) || (analysis && analysis.requestedUrl) || '';
  let host = '';
  try { host = new URL(finalUrl).hostname; } catch { /* noop */ }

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
  }
  else bundleId = labels.slice().reverse().join('.') + '.app';
  bundleId = bundleId.toLowerCase().replace(/\.(\d)/g, '.a$1');

  const year = new Date().getFullYear();
  const origin = (() => { try { return new URL(finalUrl).origin; } catch { return ''; } })();
  const opts = {
    url: finalUrl,
    appName: name,
    subtitle: firstSentence(desc, LIMITS.subtitle) || cut(name + 'を、iPhoneでもっと手軽に', LIMITS.subtitle),
    description: '',
    keywords: '',
    promo: '',
    category: guessCategory(analysis),
    bundleId,
    version: '1.0.0',
    sku: slug(name).replace(/-/g, '') + '-ios-' + year,
    privacyUrl: page.privacyUrl || '',
    supportUrl: page.supportUrl || origin || finalUrl,
    marketingUrl: origin || finalUrl,
    copyright: `${year} ${name}`,
    releaseMode: 'manual',
    themeColor: mf.theme_color || page.themeColor || '#ffffff',
    backgroundColor: mf.background_color || '#ffffff',
  };
  opts.description = buildDescription(analysis, opts);
  opts.keywords = buildKeywords(analysis, opts);
  opts.promo = firstSentence(desc, LIMITS.promo) || cut(`${name}がiPhoneアプリになりました。`, LIMITS.promo);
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
  lines.push(intro ? `${opts.appName}は、${intro.replace(/^\s*/, '')}` : `${opts.appName}は、毎日の作業をiPhoneから手軽に行えるアプリです。`);
  lines.push('');
  lines.push('■ 主な特長');
  if (feats.length) feats.forEach((f) => lines.push('・' + f));
  else lines.push('・iPhoneに最適化された画面で、すぐに使い始められます', '・ホーム画面からワンタップで起動できます');
  lines.push('');
  lines.push('■ ご利用にあたって');
  lines.push('・ご利用にはインターネット接続が必要です。');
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
  const ranked = [...freq.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k)
    .filter((k) => !nameLc.includes(k.toLowerCase()));
  const pool = [...ranked, ...(CAT_WORDS[opts.category] || [])];
  const out = [];
  for (const k of pool) {
    if (out.some((o) => o.toLowerCase() === k.toLowerCase())) continue;
    if (chars([...out, k].join(',')) > LIMITS.keywords) continue;
    out.push(k);
    if (out.length >= 15) break;
  }
  return out.join(',');
}

// ---------- 2) 審査で止まりそうな点を予測 ----------
// level: block = これを直さないと申請不可 / warn = 却下リスク / ok = 問題なし / auto = エージェントが自動対応済み
export function runChecks(analysis, opts) {
  const p = (analysis && analysis.page) || {};
  const s = p.signals || {};
  const mf = analysis && analysis.manifest;
  const c = [];
  const add = (level, id, title, detail) => c.push({ level, id, title, detail });

  if (!analysis || !analysis.ok) add('block', 'reach', 'ページを読み取れませんでした', 'URLが一般公開されているか確認してください。');
  else if (analysis.status !== 200) add('block', 'status', `ページが正常に開けません（HTTP ${analysis.status}）`, '審査担当者が開いたときにエラーだと必ず却下されます。');
  else add('ok', 'status', 'ページが正常に開けます', '');

  if (analysis && analysis.https) add('ok', 'https', 'HTTPS（暗号化通信）に対応しています', '');
  else add('block', 'https', 'HTTPS ではありません', 'iOSアプリは原則 https のページしか読み込めません。');

  if (p.viewport && /width\s*=\s*device-width/i.test(p.viewport)) add('ok', 'viewport', 'スマホ表示に対応しています', '');
  else add('warn', 'viewport', 'スマホ向けの表示設定（viewport）が見つかりません', 'iPhoneで文字が小さく表示され、審査で「使いにくい」と判断されることがあります。');

  if (isHttps(opts.privacyUrl)) add('ok', 'privacy', 'プライバシーポリシーがあります', opts.privacyUrl);
  else add('block', 'privacy', 'プライバシーポリシーのURLが必要です', '申請の必須項目です。キット内の docs/privacy-policy.html（自動作成済みのひな形）をサイトに載せ、そのURLを「確認・編集」に入力してください。');

  if (isHttps(opts.supportUrl)) add(p.supportUrl ? 'ok' : 'warn', 'support', p.supportUrl ? 'サポート（問い合わせ）ページがあります' : 'サポートURLはトップページで代用しました', p.supportUrl ? '' : '問い合わせ方法が載ったページがあれば差し替えると安全です。');

  const iconSizes = [...((mf && mf.icons) || []), ...(p.icons || [])].map((i) => Math.max(...String(i.sizes || '0').split(/\s+/).map((x) => parseInt(x, 10) || 0)));
  const best = iconSizes.length ? Math.max(...iconSizes) : 0;
  if (best >= 1024) add('ok', 'icon', 'アプリアイコン用の大きな画像があります', '');
  else if (best >= 180 || (p.icons || []).length) add('auto', 'icon', 'アイコンを自動で 1024×1024 に変換します', `元画像が小さめ（${best || '不明'}px）なので、512px以上の画像を用意するとよりきれいです。`);
  else add('auto', 'icon', 'アイコンが無いので、アプリ名の頭文字で自動作成します', 'あとで assets/icon-only.png（1024×1024）を差し替えれば反映されます。');

  add('auto', 'screenshots', 'スクリーンショットを自動撮影します', 'iPhone 6.9インチ用（1290×2796）を、ページ上の画面から最大3枚撮影して登録します。');
  add('auto', 'encryption', '輸出コンプライアンス（暗号化）の質問を自動回答します', 'HTTPSのみ利用のため「該当なし」で設定します。');

  const usages = [];
  if (s.camera) usages.push('カメラ');
  if (s.microphone) usages.push('マイク');
  if (s.photos) usages.push('写真');
  if (s.location) usages.push('位置情報');
  if (usages.length) add('auto', 'usage', `${usages.join('・')}の利用目的の説明文を自動追加します`, '説明文が無いとアプリが強制終了し、確実に却下されるため。');

  if (s.login) add('warn', 'demo', 'ログインがあるため、審査用のデモアカウントが必要です', 'setup.sh の質問で入力すると GitHub の秘密情報として保存され、審査担当者に自動で伝わります（このWebアプリには送られません）。');
  if (s.signup && !s.accountDeletion) add('warn', 'deletion', 'アプリ内でアカウント削除ができるようにしてください', '会員登録があるアプリは「アプリ内から退会できること」が必須です（ガイドライン5.1.1）。');
  if (s.thirdPartyLogin && !s.signInWithApple) add('warn', 'siwa', 'Google等のログインがある場合は「Appleでサインイン」も必要になることがあります', 'ガイドライン4.8。メールアドレスでのログインも選べるなら不要な場合があります。');
  if (s.payments) add('warn', 'iap', '有料機能の販売はアプリ内課金が必要な場合があります', 'デジタルの機能・コンテンツをアプリ内で売る場合はApple の課金が必須です（ガイドライン3.1.1）。アプリ版では購入ボタンを隠す方法もあります。');
  if (s.ai || s.chat) add('warn', 'ugc', 'AI・チャット機能の安全対策を確認してください', '不適切な内容の報告・ブロック手段や、年齢制限の設定が求められます（ガイドライン1.2）。年齢制限の回答例は手順書に入っています。');
  if (s.ads || s.analytics) add('warn', 'tracking', '解析・広告ツールを検出しました', '「Appのプライバシー」で収集データを正しく申告してください（回答例は手順書に自動記入済み）。');
  add('warn', 'wrapper', 'Webサイトをそのまま包んだだけのアプリは却下されることがあります', 'ガイドライン4.2「最低限の機能」。オフライン画面は自動で追加済みです。プッシュ通知など「アプリならではの機能」があると通りやすくなります。');

  return c;
}

export function scoreChecks(checks) {
  let score = 100;
  for (const c of checks) score -= c.level === 'block' ? 25 : c.level === 'warn' ? (c.id === 'wrapper' ? 5 : 7) : 0;
  return Math.max(0, Math.min(100, score));
}

// ---------- 3) 検証 → 自動修正（自己改善ループ） ----------
const MENTION_OTHER_PLATFORM = /(android|google\s*play|グーグルプレイ|アンドロイド)/gi;
const PII_PATTERNS = [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, /0\d{1,4}-\d{1,4}-\d{3,4}/g];

export function validateOptions(o) {
  const issues = [];
  const add = (field, msg, fix) => issues.push({ field, msg, fix });
  if (chars(o.appName) < 2) add('appName', 'アプリ名が短すぎます', (x) => { x.appName = 'My App'; });
  if (chars(o.appName) > LIMITS.name) add('appName', `アプリ名は${LIMITS.name}文字以内`, (x) => { x.appName = cut(x.appName, LIMITS.name); });
  if (chars(o.subtitle) > LIMITS.subtitle) add('subtitle', `サブタイトルは${LIMITS.subtitle}文字以内`, (x) => { x.subtitle = cut(x.subtitle, LIMITS.subtitle - 1) + '…'; });
  if (o.subtitle && o.subtitle === o.appName) add('subtitle', 'サブタイトルがアプリ名と同じです', (x) => { x.subtitle = cut(x.appName + 'をiPhoneで', LIMITS.subtitle); });
  if (!clean(o.description)) add('description', '説明文が空です', (x) => { x.description = `${x.appName}は、iPhoneから手軽に使えるアプリです。`; });
  if (chars(o.description) > LIMITS.description) add('description', `説明文は${LIMITS.description}文字以内`, (x) => { x.description = cut(x.description, LIMITS.description); });
  if (chars(o.promo) > LIMITS.promo) add('promo', `プロモーションテキストは${LIMITS.promo}文字以内`, (x) => { x.promo = cut(x.promo, LIMITS.promo); });
  for (const f of ['appName', 'subtitle', 'description', 'promo', 'keywords']) {
    if (MENTION_OTHER_PLATFORM.test(o[f] || '')) add(f, '他社のスマホ(Android等)の名前は書けません（ガイドライン2.3.10）', (x) => { x[f] = String(x[f]).replace(MENTION_OTHER_PLATFORM, '').replace(/[・、,]\s*(?=[・、,\n]|$)/g, '').replace(/ {2,}/g, ' '); });
    MENTION_OTHER_PLATFORM.lastIndex = 0;
    if (PII_PATTERNS.some((re) => { re.lastIndex = 0; return re.test(o[f] || ''); })) add(f, '個人のメール・電話番号は載せません（個人情報の最小化）', (x) => { PII_PATTERNS.forEach((re) => { x[f] = String(x[f]).replace(re, ''); }); });
  }
  const kw = String(o.keywords || '');
  const normKw = kw.split(/[,、，\s]+/).map((k) => k.trim()).filter(Boolean);
  const dedup = normKw.filter((k, i) => normKw.findIndex((z) => z.toLowerCase() === k.toLowerCase()) === i)
    .filter((k) => k.toLowerCase() !== String(o.appName).toLowerCase());
  if (dedup.join(',') !== kw) add('keywords', 'キーワードの区切り・重複・アプリ名を整理', (x) => { x.keywords = dedup.join(','); });
  if (chars(dedup.join(',')) > LIMITS.keywords) add('keywords', `キーワードは${LIMITS.keywords}文字以内`, (x) => {
    const out = []; for (const k of dedup) { if (chars([...out, k].join(',')) <= LIMITS.keywords) out.push(k); } x.keywords = out.join(',');
  });
  if (!/^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+){2,}$/.test(o.bundleId || '') || String(o.bundleId).length > 155) {
    add('bundleId', 'バンドルIDの形式が不正（例: com.example.app）', (x) => {
      const parts = String(x.bundleId || '').split('.').map((p) => p.replace(/[^A-Za-z0-9-]/g, '')).filter(Boolean);
      while (parts.length < 3) parts.push(parts.length === 0 ? 'com' : 'app');
      x.bundleId = parts.join('.').slice(0, 155);
    });
  }
  if (!/^\d+(\.\d+){0,2}$/.test(o.version || '')) add('version', 'バージョンは 1.0.0 の形式', (x) => { x.version = '1.0.0'; });
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(o.sku || '')) add('sku', 'SKUは英数字のみ', (x) => { x.sku = slug(x.appName).replace(/-/g, '') + '-ios'; });
  if (!isHttps(o.url)) add('url', 'アプリのURLは https が必要です', null);
  for (const f of ['supportUrl', 'marketingUrl']) if (o[f] && !isHttps(o[f])) add(f, 'URLは https が必要です', (x) => { x[f] = x.url; });
  if (o.privacyUrl && !isHttps(o.privacyUrl)) add('privacyUrl', 'プライバシーポリシーURLは https が必要です', null);
  if (!/^\d{4}\s/.test(o.copyright || '')) add('copyright', '著作権表示は「2026 名前」の形式', (x) => { x.copyright = `${new Date().getFullYear()} ${x.appName}`; });
  if (!CATEGORIES.some(([id]) => id === o.category)) add('category', 'カテゴリが不正', (x) => { x.category = 'UTILITIES'; });
  if (!/^#[0-9a-fA-F]{3,8}$/.test(o.themeColor || '')) add('themeColor', '色の形式が不正', (x) => { x.themeColor = '#ffffff'; });
  if (!/^#[0-9a-fA-F]{3,8}$/.test(o.backgroundColor || '')) add('backgroundColor', '色の形式が不正', (x) => { x.backgroundColor = '#ffffff'; });
  if (!['manual', 'auto'].includes(o.releaseMode)) add('releaseMode', '公開方法が不正', (x) => { x.releaseMode = 'manual'; });
  return issues;
}

export function validateFiles(files) {
  const issues = [];
  const add = (path, msg, fix) => issues.push({ field: path, msg, fix });
  const required = ['README.md', 'setup.sh', 'app.config.json', 'capacitor.config.json', 'package.json', 'Gemfile', 'www/index.html', 'www/offline.html',
    'fastlane/Fastfile', 'fastlane/Appfile', 'fastlane/metadata/ja/name.txt', 'fastlane/metadata/ja/description.txt', 'fastlane/metadata/ja/privacy_url.txt',
    '.github/workflows/appstore.yml', 'scripts/prepare-ios.sh', 'scripts/fetch-icon.mjs', 'scripts/screenshots.mjs', 'scripts/preflight.mjs', 'docs/manual-steps.md', '.gitignore'];
  for (const r of required) if (!(r in files)) add(r, '必須ファイルがありません', null);
  for (const [path, body] of Object.entries(files)) {
    if (typeof body !== 'string') { add(path, '中身が文字列ではありません', null); continue; }
    if (path.endsWith('.json')) { try { JSON.parse(body); } catch { add(path, 'JSONとして読めません', null); } }
    if (path.endsWith('.sh') && !body.startsWith('#!/usr/bin/env bash')) add(path, 'シェルスクリプトの先頭行がありません', (f) => { f[path] = '#!/usr/bin/env bash\n' + f[path]; });
    if (/\.ya?ml$/.test(path) && /\t/.test(body)) add(path, 'YAMLにタブ文字があります', (f) => { f[path] = f[path].replace(/\t/g, '  '); });
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(body)) add(path, '秘密鍵が含まれています（危険）', (f) => { f[path] = f[path].replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[削除しました]'); });
    if (!body.endsWith('\n')) add(path, '末尾の改行がありません', (f) => { f[path] += '\n'; });
  }
  const wf = files['.github/workflows/appstore.yml'] || '';
  const setup = files['setup.sh'] || '';
  for (const n of [...SECRET_NAMES, ...REVIEW_SECRET_NAMES]) {
    if (!wf.includes('secrets.' + n)) add('.github/workflows/appstore.yml', `秘密情報 ${n} が渡されていません`, null);
    if (!setup.includes(n)) add('setup.sh', `秘密情報 ${n} の登録手順がありません`, null);
  }
  return issues;
}

// 検証 → 修正 → 再検証 を最大 maxRounds 回。修正できない問題は残して報告する
export function selfImprove(analysis, inputOpts, maxRounds = 5) {
  const opts = { ...inputOpts };
  const log = [];
  let files = null;
  let remaining = [];
  for (let round = 1; round <= maxRounds; round++) {
    const optIssues = validateOptions(opts);
    files = buildFiles(analysis, opts);
    const fileIssues = validateFiles(files);
    const all = [...optIssues, ...fileIssues];
    const fixable = all.filter((i) => i.fix);
    log.push({ round, found: all.length, fixed: fixable.length, items: all.map((i) => `${i.field}: ${i.msg}${i.fix ? '（自動修正）' : ''}`) });
    if (!fixable.length) { remaining = all; break; }
    for (const i of optIssues) if (i.fix) i.fix(opts);
    for (const i of fileIssues) if (i.fix) i.fix(files);
    // ファイル側を直した場合も、次の周回で作り直して同じ問題が出ないか確認する
    const postFileIssues = validateFiles(files).filter((x) => x.fix);
    if (!optIssues.some((i) => i.fix) && postFileIssues.length === 0) {
      remaining = [...validateOptions(opts), ...validateFiles(files)];
      log.push({ round: round + 0.5, found: remaining.length, fixed: 0, items: remaining.map((i) => `${i.field}: ${i.msg}`) });
      break;
    }
    remaining = [...validateOptions(opts), ...validateFiles(files)];
  }
  return { opts, files, log, remaining };
}

// ---------- 4) 申請キットのファイルを生成 ----------
export function buildFiles(analysis, o) {
  const p = (analysis && analysis.page) || {};
  const s = p.signals || {};
  const mf = (analysis && analysis.manifest) || {};
  let host = '';
  try { host = new URL(o.url).hostname; } catch { /* noop */ }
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
    appName: o.appName, bundleId: o.bundleId, version: o.version, sku: o.sku, url: o.url, host,
    category: o.category, releaseMode: o.releaseMode, locale: 'ja',
    themeColor: o.themeColor, backgroundColor: o.backgroundColor,
    iconCandidates: icons.slice(0, 5), screenshotUrls: shots, usageDescriptions: usage,
    needsDemoAccount: Boolean(s.login),
  };

  const files = {};
  files['app.config.json'] = jsonStr(config);
  files['capacitor.config.json'] = jsonStr({
    appId: o.bundleId,
    appName: o.appName,
    webDir: 'www',
    server: { url: o.url, cleartext: false, errorPath: 'offline.html', allowNavigation: host ? [host] : [] },
    ios: { contentInset: 'automatic', scrollEnabled: true, backgroundColor: o.backgroundColor },
  });
  files['package.json'] = jsonStr({
    name: slug(o.appName) + '-ios', private: true, version: o.version,
    scripts: { preflight: 'node scripts/preflight.mjs', 'prepare:ios': 'bash scripts/prepare-ios.sh', screenshots: 'node scripts/screenshots.mjs' },
    dependencies: { '@capacitor/core': '^7.0.0', '@capacitor/ios': '^7.0.0' },
    devDependencies: { '@capacitor/cli': '^7.0.0', '@capacitor/assets': '^3.0.5', sharp: '^0.33.5', playwright: '^1.49.0' },
  });
  files['Gemfile'] = "source \"https://rubygems.org\"\ngem \"fastlane\", \"~> 2.225\"\n";
  files['.gitignore'] = ['node_modules/', 'ios/', 'build/', '*.p8', '*.ipa', '*.dSYM.zip', '.env', 'fastlane/report.xml', 'fastlane/README.md', ''].join('\n');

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
font-family:-apple-system,BlinkMacSystemFont,"Hiragino Sans",sans-serif;background:${htmlEsc(o.backgroundColor)};color:#1f2430;text-align:center}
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

  // ---- メタデータ（fastlane deliver の形式）----
  const md = 'fastlane/metadata/';
  files[md + 'copyright.txt'] = o.copyright + '\n';
  files[md + 'primary_category.txt'] = o.category + '\n';
  files[md + 'ja/name.txt'] = o.appName + '\n';
  files[md + 'ja/subtitle.txt'] = (o.subtitle || '') + '\n';
  files[md + 'ja/description.txt'] = o.description + '\n';
  files[md + 'ja/keywords.txt'] = (o.keywords || '') + '\n';
  files[md + 'ja/promotional_text.txt'] = (o.promo || '') + '\n';
  files[md + 'ja/privacy_url.txt'] = (o.privacyUrl || '') + '\n';
  files[md + 'ja/support_url.txt'] = (o.supportUrl || o.url) + '\n';
  files[md + 'ja/marketing_url.txt'] = (o.marketingUrl || '') + '\n';
  files['fastlane/review_notes.txt'] = buildReviewNotes(analysis, o) + '\n';
  files['fastlane/Appfile'] = `app_identifier(${rbq(o.bundleId)})\nteam_id(ENV["APPLE_TEAM_ID"])\n`;
  files['fastlane/Fastfile'] = buildFastfile();

  files['scripts/prepare-ios.sh'] = buildPrepareScript();
  files['scripts/fetch-icon.mjs'] = buildIconScript();
  files['scripts/screenshots.mjs'] = buildScreenshotScript();
  files['scripts/preflight.mjs'] = buildPreflight();
  files['.github/workflows/appstore.yml'] = buildWorkflow();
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
  files['docs/manual-steps.md'] = buildManualSteps(analysis, o);
  files['docs/privacy-policy.html'] = buildPrivacyPolicy(analysis, o);
  files['README.md'] = buildReadme(analysis, o);
  return files;
}

export function buildReviewNotes(analysis, o) {
  const s = ((analysis && analysis.page) || {}).signals || {};
  const lines = [
    `This app is the native iOS version of our web service (${o.url}).`,
    'It is optimized for iPhone and includes an offline screen with automatic reconnection.',
  ];
  if (s.login) lines.push('Sign-in is required for some features. Please use the demo account provided in the "Sign-In Information" fields.');
  if (s.ai) lines.push('AI-generated content is filtered for inappropriate material, and users can contact support from within the app.');
  lines.push('', `本アプリはWebサービス（${o.url}）のiPhone版です。オフライン時は専用画面を表示し、接続が戻ると自動で再読み込みします。`);
  return cut(lines.join('\n'), LIMITS.notes);
}

function buildFastfile() {
  return `# App Store への自動申請（GitHub Actions から呼ばれます）
# 秘密情報はすべて環境変数（GitHub Secrets）から読みます。ここには書きません。
require "json"

ROOT = File.exist?("app.config.json") ? Dir.pwd : File.expand_path("..", Dir.pwd)
CFG = JSON.parse(File.read(File.join(ROOT, "app.config.json")))

default_platform(:ios)

platform :ios do
  def asc_key
    app_store_connect_api_key(
      key_id: ENV.fetch("ASC_KEY_ID"),
      issuer_id: ENV.fetch("ASC_ISSUER_ID"),
      key_content: ENV.fetch("ASC_KEY_P8_BASE64"),
      is_key_content_base64: true,
      in_house: false
    )
  end

  def output(key, value)
    return unless ENV["GITHUB_OUTPUT"]
    File.open(ENV["GITHUB_OUTPUT"], "a") { |f| f.puts("#{key}=#{value}") }
  end

  def summary(text)
    return unless ENV["GITHUB_STEP_SUMMARY"]
    File.open(ENV["GITHUB_STEP_SUMMARY"], "a") { |f| f.puts(text) }
  end

  desc "バンドルIDの登録と、App Store Connect にアプリがあるかの確認"
  lane :setup do
    asc_key
    bundle_id = CFG["bundleId"]
    existing = Spaceship::ConnectAPI::BundleId.find(bundle_id) rescue nil
    if existing
      UI.success("バンドルID #{bundle_id} は登録済みです")
    else
      Spaceship::ConnectAPI::BundleId.create(name: CFG["appName"].gsub(/[^A-Za-z0-9 ]/, " ").strip.then { |n| n.empty? ? "App" : n }, platform: "IOS", identifier: bundle_id)
      UI.success("バンドルID #{bundle_id} を登録しました")
    end

    app = Spaceship::ConnectAPI::App.find(bundle_id)
    if app
      UI.success("App Store Connect にアプリがあります（#{app.name}）")
      output("app_ready", "true")
    else
      output("app_ready", "false")
      summary(File.read(File.join(ROOT, "docs/manual-steps.md")))
      UI.important("App Store Connect にまだアプリがありません。docs/manual-steps.md の手順（初回のみ・約10分）を行ってから、もう一度実行してください。")
    end
  end

  desc "ビルド → TestFlight へアップロード → メタデータ・スクショ登録 → 審査へ提出"
  lane :release do
    key = asc_key
    team = ENV.fetch("APPLE_TEAM_ID")
    key_path = ENV.fetch("ASC_KEY_PATH")
    build_number = (ENV["GITHUB_RUN_NUMBER"] || Time.now.strftime("%y%m%d%H%M")).to_s
    auth = "-allowProvisioningUpdates -authenticationKeyPath #{key_path} -authenticationKeyID #{ENV.fetch("ASC_KEY_ID")} -authenticationKeyIssuerID #{ENV.fetch("ASC_ISSUER_ID")}"

    ws = File.join(ROOT, "ios/App/App.xcworkspace")
    proj = File.join(ROOT, "ios/App/App.xcodeproj")
    where = File.exist?(ws) ? { workspace: ws } : { project: proj }

    build_app(
      **where,
      scheme: "App",
      configuration: "Release",
      export_method: "app-store",
      export_team_id: team,
      clean: true,
      output_directory: File.join(ROOT, "build"),
      output_name: "App.ipa",
      xcargs: "#{auth} DEVELOPMENT_TEAM=#{team} MARKETING_VERSION=#{CFG["version"]} CURRENT_PROJECT_VERSION=#{build_number}",
      export_xcargs: auth
    )

    upload_to_testflight(
      api_key: key,
      ipa: File.join(ROOT, "build/App.ipa"),
      skip_waiting_for_build_processing: false,
      wait_processing_timeout_duration: 3600,
      distribute_external: false
    )

    submit = ENV.fetch("SUBMIT_FOR_REVIEW", "true") == "true"
    review = {
      first_name: ENV["REVIEW_FIRST_NAME"].to_s,
      last_name: ENV["REVIEW_LAST_NAME"].to_s,
      phone_number: ENV["REVIEW_PHONE"].to_s,
      email_address: ENV["REVIEW_EMAIL"].to_s,
      notes: File.read(File.join(ROOT, "fastlane/review_notes.txt"))
    }
    if ENV["DEMO_USER"].to_s != ""
      review[:demo_user] = ENV["DEMO_USER"]
      review[:demo_password] = ENV["DEMO_PASSWORD"].to_s
    end

    upload_to_app_store(
      api_key: key,
      app_identifier: CFG["bundleId"],
      app_version: CFG["version"],
      build_number: build_number,
      skip_binary_upload: true,
      metadata_path: File.join(ROOT, "fastlane/metadata"),
      screenshots_path: File.join(ROOT, "fastlane/screenshots"),
      overwrite_screenshots: true,
      force: true,
      run_precheck_before_submit: false,
      app_review_information: review,
      submit_for_review: submit,
      automatic_release: CFG["releaseMode"] == "auto",
      submission_information: {
        add_id_info_uses_idfa: false,
        export_compliance_uses_encryption: false,
        content_rights_contains_third_party_content: false
      }
    )

    summary(submit ? "## ✅ 審査に提出しました（v#{CFG["version"]} / build #{build_number}）\\n結果は Apple からメールで届きます（通常24〜48時間）。" : "## ✅ アップロードとメタデータ登録が完了しました（提出はしていません）")
  end
end
`;
}

function buildPrepareScript() {
  return `#!/usr/bin/env bash
# iOS プロジェクトを自動で作る（macOS の GitHub Actions 上で実行）
set -euo pipefail
cd "$(dirname "$0")/.."

npm install --no-audit --no-fund

if [ ! -d ios ]; then
  npx cap add ios --packagemanager SPM
fi

node scripts/fetch-icon.mjs
npx @capacitor/assets generate --ios
npx cap sync ios

PLIST=ios/App/App/Info.plist
PBX=ios/App/App.xcodeproj/project.pbxproj

set_plist() { # キー 型 値（あれば上書き）
  /usr/libexec/PlistBuddy -c "Delete :$1" "$PLIST" >/dev/null 2>&1 || true
  /usr/libexec/PlistBuddy -c "Add :$1 $2 $3" "$PLIST"
}

set_plist ITSAppUsesNonExemptEncryption bool false
set_plist CFBundleDisplayName string "$(node -p "require('./app.config.json').appName")"

# カメラ・写真などの利用目的（無いとアプリが落ちて却下されるため）
node -e '
const u = require("./app.config.json").usageDescriptions || {};
for (const [k, v] of Object.entries(u)) console.log(k + "\\t" + v);
' | while IFS=$'\\t' read -r KEY VAL; do
  [ -n "$KEY" ] && set_plist "$KEY" string "$VAL"
done

# iPhone 専用にする（iPad 用スクリーンショットが不要になり、手間が減る）
sed -i '' 's/TARGETED_DEVICE_FAMILY = "1,2";/TARGETED_DEVICE_FAMILY = 1;/g' "$PBX"

echo "iOS プロジェクトの準備ができました"
`;
}

function buildIconScript() {
  return `// アプリアイコン（1024×1024・透過なし）とスプラッシュ画像を自動で用意する
import fs from 'node:fs';
import sharp from 'sharp';

const cfg = JSON.parse(fs.readFileSync(new URL('../app.config.json', import.meta.url)));
fs.mkdirSync('assets', { recursive: true });
const bg = cfg.backgroundColor || '#ffffff';

async function fromUrl(url) {
  const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > 10_000_000) throw new Error('too large');
  return sharp(buf).resize(1024, 1024, { fit: 'contain', background: bg }).flatten({ background: bg }).png().toBuffer();
}

function letterIcon() {
  const ch = Array.from(cfg.appName || 'A')[0];
  const color = cfg.themeColor && cfg.themeColor.toLowerCase() !== '#ffffff' ? cfg.themeColor : '#3b5bdb';
  const esc = (s) => s.replace(/[&<>"']/g, '');
  const svg = \`<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024"><rect width="1024" height="1024" fill="\${esc(color)}"/><text x="512" y="560" font-size="560" text-anchor="middle" dominant-baseline="middle" fill="#ffffff" font-family="Hiragino Sans, Helvetica, sans-serif" font-weight="700">\${esc(ch)}</text></svg>\`;
  return sharp(Buffer.from(svg)).flatten({ background: color }).png().toBuffer();
}

let icon = null;
if (fs.existsSync('assets/icon-only.png')) {
  console.log('assets/icon-only.png があるのでそれを使います');
} else {
  for (const url of cfg.iconCandidates || []) {
    try { icon = await fromUrl(url); console.log('アイコンを取得:', url); break; } catch (e) { console.log('取得失敗:', url, e.message); }
  }
  if (!icon) { icon = await letterIcon(); console.log('頭文字アイコンを作成しました'); }
  fs.writeFileSync('assets/icon-only.png', icon);
}

if (!fs.existsSync('assets/splash.png')) {
  const logo = await sharp('assets/icon-only.png').resize(600, 600).png().toBuffer();
  await sharp({ create: { width: 2732, height: 2732, channels: 3, background: bg } })
    .composite([{ input: logo, gravity: 'center' }]).png().toFile('assets/splash.png');
  fs.copyFileSync('assets/splash.png', 'assets/splash-dark.png');
}
`;
}

function buildScreenshotScript() {
  return `// App Store 用スクリーンショットを自動撮影（iPhone 6.9インチ枠：1290×2796）
import fs from 'node:fs';
import { chromium } from 'playwright';

const cfg = JSON.parse(fs.readFileSync(new URL('../app.config.json', import.meta.url)));
const dir = 'fastlane/screenshots/ja';
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });

const browser = await chromium.launch();
const ctx = await browser.newContext({
  viewport: { width: 430, height: 932 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, locale: 'ja-JP',
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
});
let n = 0;
for (const url of cfg.screenshotUrls || [cfg.url]) {
  const page = await ctx.newPage();
  try {
    await page.goto(url, { waitUntil: 'networkidle', timeout: 45000 });
    await page.waitForTimeout(1500);
    n++;
    await page.screenshot({ path: \`\${dir}/0\${n}_iphone69.jpg\`, type: 'jpeg', quality: 92 });
    console.log('撮影:', url);
  } catch (e) {
    console.log('撮影できませんでした:', url, e.message);
  }
  await page.close();
  if (n >= 3) break;
}
await browser.close();
if (n === 0) { console.error('スクリーンショットが1枚も撮れませんでした'); process.exit(1); }
`;
}

function buildPreflight() {
  return `// 申請前の自己チェック（文字数・URL・必須項目）。問題があれば止めて理由を表示する
import fs from 'node:fs';

const errors = [];
const read = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8').trim() : '');
const len = (s) => Array.from(s).length;
const cfg = JSON.parse(read('app.config.json'));
const m = 'fastlane/metadata/ja/';
const rules = [['name.txt', 30, true], ['subtitle.txt', 30, false], ['keywords.txt', 100, false], ['promotional_text.txt', 170, false], ['description.txt', 4000, true]];
for (const [f, max, req] of rules) {
  const v = read(m + f);
  if (req && !v) errors.push(\`\${f} が空です\`);
  if (len(v) > max) errors.push(\`\${f} が\${max}文字を超えています（\${len(v)}文字）\`);
}
for (const f of ['privacy_url.txt', 'support_url.txt']) {
  const v = read(m + f);
  if (!/^https:\\/\\/\\S+$/.test(v)) errors.push(\`\${f} に https のURLを入れてください\`);
}
if (!/^[A-Za-z0-9-]+(\\.[A-Za-z0-9-]+){2,}$/.test(cfg.bundleId)) errors.push('bundleId の形式が不正です');
if (process.env.CI) {
  for (const s of ['ASC_KEY_ID', 'ASC_ISSUER_ID', 'ASC_KEY_P8_BASE64', 'APPLE_TEAM_ID', 'REVIEW_FIRST_NAME', 'REVIEW_LAST_NAME', 'REVIEW_PHONE', 'REVIEW_EMAIL']) {
    if (!process.env[s]) errors.push(\`GitHub Secrets の \${s} が未登録です（setup.sh を実行してください）\`);
  }
  if (cfg.needsDemoAccount && !process.env.DEMO_USER) errors.push('ログインがあるアプリなので DEMO_USER / DEMO_PASSWORD の登録が必要です');
}
if (errors.length) {
  const text = '## ❌ 申請前チェックで止まりました\\n' + errors.map((e) => '- ' + e).join('\\n');
  console.error(text);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + '\\n');
  process.exit(1);
}
console.log('✅ 申請前チェック OK');
`;
}

function buildWorkflow() {
  const env = [...SECRET_NAMES, ...REVIEW_SECRET_NAMES].map((n) => `      ${n}: \${{ secrets.${n} }}`).join('\n');
  return `# App Store への申請を全自動で行うパイプライン
# main に push するか、Actions 画面の「Run workflow」で動きます。
name: App Store 申請

on:
  workflow_dispatch:
    inputs:
      submit:
        description: "審査に提出する（オフにするとアップロードまで）"
        type: boolean
        default: true
  push:
    branches: [main]
    paths: ["app.config.json", "fastlane/**", "www/**", "capacitor.config.json"]

concurrency:
  group: appstore
  cancel-in-progress: false

permissions:
  contents: read

jobs:
  setup:
    name: 1. 準備チェック
    runs-on: ubuntu-latest
    timeout-minutes: 15
    outputs:
      app_ready: \${{ steps.asc.outputs.app_ready }}
    env:
${env}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - name: 申請前チェック
        run: node scripts/preflight.mjs
      - uses: ruby/setup-ruby@v1
        with:
          ruby-version: "3.3"
          bundler-cache: true
      - name: バンドルID登録・アプリ確認
        id: asc
        run: bundle exec fastlane ios setup

  release:
    name: 2. ビルドして審査に提出
    needs: setup
    if: needs.setup.outputs.app_ready == 'true'
    runs-on: macos-15
    timeout-minutes: 120
    env:
${env}
      SUBMIT_FOR_REVIEW: \${{ github.event_name == 'push' || inputs.submit }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - uses: ruby/setup-ruby@v1
        with:
          ruby-version: "3.3"
          bundler-cache: true
      - name: 署名用のキーを一時ファイルに書き出す
        run: |
          echo "$ASC_KEY_P8_BASE64" | base64 --decode > "$RUNNER_TEMP/AuthKey.p8"
          chmod 600 "$RUNNER_TEMP/AuthKey.p8"
          echo "ASC_KEY_PATH=$RUNNER_TEMP/AuthKey.p8" >> "$GITHUB_ENV"
      - name: iOS プロジェクトを作成
        run: bash scripts/prepare-ios.sh
      - name: スクリーンショットを自動撮影
        run: |
          npx playwright install chromium
          node scripts/screenshots.mjs
      - name: ビルド → アップロード → 審査提出
        run: bundle exec fastlane ios release
      - name: 一時ファイルの削除
        if: always()
        run: rm -f "$RUNNER_TEMP/AuthKey.p8"
`;
}

function buildSetupScript(o) {
  const repo = slug(o.appName) + '-ios';
  return `#!/usr/bin/env bash
# ===== App Store 申請：最初の1回だけ実行するセットアップ =====
# やること：GitHub に非公開リポジトリを作る → 秘密情報を安全に登録 → 自動申請を開始
# 入力した秘密情報・連絡先は GitHub Secrets（暗号化保管）にだけ保存され、ファイルには残りません。
set -euo pipefail
cd "$(dirname "$0")"

REPO_NAME="\${REPO_NAME:-${repo}}"
WF=appstore.yml

say() { printf '\\n\\033[1m%s\\033[0m\\n' "$1"; }
ask() { local v; read -r -p "$1: " v; printf '%s' "$v"; }
ask_secret() { local v; read -r -s -p "$1: " v; echo >&2; printf '%s' "$v"; }

command -v gh >/dev/null || { echo "GitHub CLI（gh）が必要です： https://cli.github.com からインストールしてください"; exit 1; }
command -v git >/dev/null || { echo "git が必要です"; exit 1; }
gh auth status >/dev/null 2>&1 || gh auth login

say "① App Store Connect の APIキー（ユーザとアクセス → 統合 → App Store Connect API、役割は「Admin」）"
ASC_KEY_ID=$(ask "Key ID（例: ABC123DEFG）")
ASC_ISSUER_ID=$(ask "Issuer ID（例: 12345678-aaaa-bbbb-cccc-1234567890ab）")
P8=$(ask "ダウンロードした .p8 ファイルの場所（ドラッグ＆ドロップ可）")
P8=$(printf '%s' "$P8" | sed -e "s/^[\\"' ]*//" -e "s/[\\"' ]*$//")
[ -f "$P8" ] || { echo ".p8 ファイルが見つかりません: $P8"; exit 1; }
APPLE_TEAM_ID=$(ask "Team ID（developer.apple.com → メンバーシップ、10文字）")

say "② 審査担当者からの連絡先（Apple にだけ伝わります）"
REVIEW_FIRST_NAME=$(ask "名（ローマ字）")
REVIEW_LAST_NAME=$(ask "姓（ローマ字）")
REVIEW_PHONE=$(ask "電話番号（例: +81 90 1234 5678）")
REVIEW_EMAIL=$(ask "メールアドレス")

DEMO_USER=""; DEMO_PASSWORD=""
if [ "$(node -p "require('./app.config.json').needsDemoAccount" 2>/dev/null || echo true)" = "true" ]; then
  say "③ 審査用のデモアカウント（ログインが必要なアプリのため）"
  DEMO_USER=$(ask "デモ用ID（メールアドレス等）")
  DEMO_PASSWORD=$(ask_secret "デモ用パスワード（表示されません）")
fi

say "GitHub に非公開リポジトリ $REPO_NAME を作成しています…"
if [ ! -d .git ]; then git init -q -b main; fi
git add -A
git -c user.name="\${GIT_AUTHOR_NAME:-appstore-agent}" -c user.email="\${GIT_AUTHOR_EMAIL:-appstore-agent@users.noreply.github.com}" commit -q -m "App Store 申請キット" || true
if ! git remote get-url origin >/dev/null 2>&1; then
  gh repo create "$REPO_NAME" --private --source . --remote origin >/dev/null
fi

say "秘密情報を GitHub Secrets に登録しています…"
put() { [ -n "$2" ] || return 0; printf '%s' "$2" | gh secret set "$1" >/dev/null && echo "  ✓ $1"; }
put ASC_KEY_ID "$ASC_KEY_ID"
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

latest_run() { gh run list --workflow "$WF" --limit 1 --json databaseId --jq '.[0].databaseId' 2>/dev/null || true; }
watch_run() {
  local before="$1" id=""
  for _ in $(seq 1 30); do id=$(latest_run); [ -n "$id" ] && [ "$id" != "$before" ] && break; sleep 4; done
  [ -n "$id" ] && gh run watch "$id" --exit-status || true
}

say "コードを送信して自動処理を開始します（準備チェック：約2分）…"
BEFORE=$(latest_run)
git push -q -u origin HEAD:main
watch_run "$BEFORE"

if gh run view "$(latest_run)" --log 2>/dev/null | grep -q "app_ready=false\\|まだアプリがありません"; then
  say "④ 初回だけの手作業（約10分）"
  echo "docs/manual-steps.md を開き、App Store Connect で4項目を設定してください。"
  command -v open >/dev/null && open docs/manual-steps.md || true
  command -v open >/dev/null && open "https://appstoreconnect.apple.com/apps" || true
  read -r -p "終わったら Enter を押してください → 残りを全自動で進めます"
  BEFORE=$(latest_run)
  gh workflow run "$WF" -f submit=true
  watch_run "$BEFORE"
fi

say "🎉 完了。審査結果は Apple からメールで届きます。次回からは app.config.json の version を上げて push するだけで再申請されます。"
`;
}

export function buildManualSteps(analysis, o) {
  const s = ((analysis && analysis.page) || {}).signals || {};
  const collects = [];
  if (s.login || s.signup) collects.push('- **連絡先情報 › メールアドレス**：アプリの機能 / ユーザに紐づく：はい / トラッキング：いいえ', '- **ID › ユーザID**：アプリの機能 / ユーザに紐づく：はい / トラッキング：いいえ');
  if (s.analytics) collects.push('- **使用状況データ › 製品の操作**：アナリティクス / ユーザに紐づく：いいえ / トラッキング：いいえ', '- **診断 › クラッシュデータ・パフォーマンスデータ**：アナリティクス / 紐づく：いいえ');
  if (s.ads) collects.push('- **使用状況データ › 広告データ**：サードパーティ広告 / トラッキング：使っている広告の設定に合わせて回答');
  if (s.photos || s.camera) collects.push('- **ユーザコンテンツ › 写真またはビデオ**：アプリの機能 / 紐づく：利用状況に合わせて回答');
  if (s.ai || s.chat) collects.push('- **ユーザコンテンツ › その他のユーザコンテンツ**（AIへの入力・チャット）：アプリの機能');
  const privacy = collects.length
    ? '「データを収集する」を選び、次を選択：\n' + collects.join('\n')
    : '「いいえ、このAppからデータを収集しません」を選択（サーバーに利用者データを保存していない場合）';

  return `# 初回だけの手作業（約10分・4項目）

> Apple の仕組み上、次の4つだけは API で自動化できません。**回答はすべて下に書いてあるので、そのまま選ぶだけです。**
> 完了したら setup.sh の画面で Enter を押すか、GitHub の Actions 画面で「App Store 申請」→「Run workflow」を押してください。

## 1. アプリを作成
[App Store Connect](https://appstoreconnect.apple.com/apps) → 「＋」→「新規App」

| 項目 | 入力する値 |
|---|---|
| プラットフォーム | iOS |
| 名前 | ${o.appName} |
| プライマリ言語 | 日本語 |
| バンドルID | ${o.bundleId}（一覧から選択。自動登録済み） |
| SKU | ${o.sku} |
| ユーザアクセス | フルアクセス |

## 2. 価格と配信状況
左メニュー「価格および配信状況」→ 価格：**無料（0円）** → 配信国：**すべての国または地域**（日本だけなら日本）→ 保存

## 3. Appのプライバシー
左メニュー「Appのプライバシー」→ プライバシーポリシーURL：${o.privacyUrl || '（あなたのプライバシーポリシーのURL）'}

${privacy}

→「公開」を押す

## 4. 年齢制限（App情報 → 年齢制限 → 設定）
- 暴力・性的表現・ギャンブル・ホラー等：すべて **なし**
- 無制限のWebアクセス：**いいえ**（自社サイトのみ表示するため）
${s.ai || s.chat ? '- ユーザ生成コンテンツ／AIチャット：**はい**（AI生成・ユーザー投稿がある場合）。報告・ブロック手段の用意が必要です' : '- ユーザ生成コンテンツ：**いいえ**'}
- 保存

---
✅ ここまで終われば、あとは**ビルド → スクリーンショット登録 → 説明文登録 → 審査提出**まで全自動です。
`;
}

export function buildPrivacyPolicy(analysis, o) {
  const s = ((analysis && analysis.page) || {}).signals || {};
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

function buildReadme(analysis, o) {
  return `# ${o.appName} — App Store 申請キット

このフォルダには、Webアプリ（${o.url}）を iPhone アプリにして **App Store の審査提出まで自動で行う** ための一式が入っています。

## あなたの作業は2回だけ

| いつ | やること | 時間 |
|---|---|---|
| 1回目 | ターミナルで \`bash setup.sh\` を実行し、質問に答える | 約5分 |
| 2回目 | 画面の案内どおり App Store Connect で4項目を選ぶ（回答例つき：docs/manual-steps.md） | 約10分 |

それ以外（iOSアプリ化・アイコン作成・スクリーンショット撮影・説明文登録・ビルド・署名・アップロード・審査提出）は **GitHub Actions が全自動** で行います。Mac は不要です。

## 事前に必要なもの
- Apple Developer Program の登録（年額。https://developer.apple.com/programs/）
- GitHub アカウントと GitHub CLI（\`gh\`）：https://cli.github.com
- App Store Connect の APIキー（.p8 ファイル、役割「Admin」）

## 2回目以降のアップデート
\`app.config.json\` の \`version\` を上げて push するだけで、再ビルド→審査提出まで自動で進みます。

## ファイルの説明
| ファイル | 役割 |
|---|---|
| app.config.json | アプリ名・バンドルID・バージョンなど全設定（ここだけ直せばOK） |
| fastlane/metadata/ja/ | App Store に表示される名前・説明文・キーワード |
| .github/workflows/appstore.yml | 自動申請パイプライン |
| scripts/ | iOSプロジェクト作成・アイコン・スクリーンショット・事前チェック |
| docs/manual-steps.md | 初回だけの手作業（回答例つき） |
| docs/privacy-policy.html | プライバシーポリシーのひな形（必要な場合） |

## セキュリティ
- 秘密鍵（.p8）・連絡先・デモパスワードは GitHub Secrets にだけ保存され、ファイルやログには残りません
- .gitignore で鍵ファイルを除外しています
- 依存ライブラリは Dependabot が毎週更新を提案します
`;
}
