// App Store 申請エージェント：URL 解析 API
// 役割：利用者が貼り付けた「公開済みWebアプリ」のページを安全に読み取り、
//       申請に必要な情報（タイトル・アイコン・プライバシーポリシー等）を抜き出して返す。
// セキュリティ：
//  - https のみ / 443番ポートのみ / 社内・ローカルIPへの接続禁止（SSRF対策。DNS解決時にも検査）
//  - 読み取りサイズ・時間・リダイレクト回数を制限
//  - IPごとの回数制限 / 任意のアクセスコード（環境変数 APPSTORE_AGENT_ACCESS_CODE）
//  - 取得したページは「データ」として解析するだけで、実行・保存はしない
//  - 個人情報は受け取らない・保存しない・ログに残さない（ログはホスト名のみ）
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';

const MAX_BYTES = 1_500_000;
const TIMEOUT_MS = 8000;
const MAX_REDIRECTS = 4;
const RATE_LIMIT = 20; // 1分あたり
const hits = new Map();

export function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const p = ip.split('.').map(Number);
    return (
      p[0] === 0 || p[0] === 10 || p[0] === 127 ||
      (p[0] === 100 && p[1] >= 64 && p[1] <= 127) ||
      (p[0] === 169 && p[1] === 254) ||
      (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
      (p[0] === 192 && p[1] === 168) ||
      (p[0] === 192 && p[1] === 0 && p[2] === 0) ||
      (p[0] === 198 && (p[1] === 18 || p[1] === 19)) ||
      p[0] >= 224
    );
  }
  if (net.isIPv6(ip)) {
    const x = ip.toLowerCase();
    if (x === '::' || x === '::1') return true;
    if (x.startsWith('::ffff:')) return isPrivateIp(x.slice(7));
    return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(x) || x.startsWith('64:ff9b');
  }
  return true;
}

export function validateTargetUrl(raw) {
  if (typeof raw !== 'string' || raw.length > 2048) return null;
  let u;
  try { u = new URL(raw.trim()); } catch { return null; }
  if (u.protocol !== 'https:') return null;
  if (u.port && u.port !== '443') return null;
  if (u.username || u.password) return null;
  const h = u.hostname.toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return null;
  if (net.isIP(h.replace(/^\[|\]$/g, '')) && isPrivateIp(h.replace(/^\[|\]$/g, ''))) return null;
  u.hash = '';
  return u;
}

// DNS解決の結果も検査（DNSリバインディング対策：実際に接続するIPそのものを検査する）
function safeLookup(hostname, options, cb) {
  dns.lookup(hostname, { ...options, all: true }, (err, addrs) => {
    if (err) return cb(err);
    const list = Array.isArray(addrs) ? addrs : [{ address: addrs, family: options.family || 4 }];
    const bad = list.find((a) => isPrivateIp(a.address));
    if (bad || list.length === 0) return cb(new Error('blocked-address'));
    if (options.all) return cb(null, list);
    cb(null, list[0].address, list[0].family);
  });
}

function fetchOnce(url, accept) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, {
      method: 'GET',
      lookup: safeLookup,
      timeout: TIMEOUT_MS,
      headers: {
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppStoreAgent/1.0',
        Accept: accept || 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.5',
        'Accept-Language': 'ja,en;q=0.8',
      },
    }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > MAX_BYTES) { req.destroy(new Error('too-large')); return; }
        chunks.push(c);
      });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

export async function safeFetch(rawUrl, accept) {
  let url = validateTargetUrl(String(rawUrl));
  if (!url) throw new Error('invalid-url');
  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    const r = await fetchOnce(url, accept);
    if (r.status >= 300 && r.status < 400 && r.headers.location) {
      const next = validateTargetUrl(new URL(r.headers.location, url).href);
      if (!next) throw new Error('blocked-redirect');
      url = next;
      continue;
    }
    return { ...r, finalUrl: url.href };
  }
  throw new Error('too-many-redirects');
}

const decode = (s) => String(s || '')
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Math.min(+n, 0x10ffff)))
  .replace(/\s+/g, ' ').trim();

function attrs(tag) {
  const out = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/g;
  let m;
  while ((m = re.exec(tag))) out[m[1].toLowerCase()] = decode(m[3] ?? m[4] ?? m[5] ?? '');
  return out;
}

const clip = (s, n) => (s ? String(s).slice(0, n) : '');

export function parseHtml(html, baseUrl) {
  const tags = (name) => html.match(new RegExp(`<${name}\\b[^>]*>`, 'gi')) || [];
  const metas = tags('meta').map(attrs);
  const links = tags('link').map(attrs);
  const meta = (key) => {
    const m = metas.find((a) => (a.name || a.property || '').toLowerCase() === key);
    return m ? m.content : '';
  };
  const abs = (h) => { if (!h || !String(h).trim()) return ''; try { const u = new URL(h, baseUrl); return u.protocol === 'https:' ? u.href : ''; } catch { return ''; } };
  const titleM = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const htmlLang = (html.match(/<html\b[^>]*\blang\s*=\s*["']?([a-zA-Z-]+)/i) || [])[1] || '';

  const icons = links
    .filter((l) => /(^|\s)(icon|apple-touch-icon|apple-touch-icon-precomposed)(\s|$)/i.test(l.rel || ''))
    .map((l) => ({ href: abs(l.href), sizes: l.sizes || '', rel: l.rel }))
    .filter((i) => i.href)
    .slice(0, 12);
  const manifestHref = abs((links.find((l) => /(^|\s)manifest(\s|$)/i.test(l.rel || '')) || {}).href || '');

  const anchors = [];
  const aRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = aRe.exec(html)) && anchors.length < 300) {
    const a = attrs(m[1]);
    const text = decode(m[2].replace(/<[^>]+>/g, ' ')).slice(0, 80);
    const href = abs(a.href || '');
    if (href) anchors.push({ href, text });
  }
  const findLink = (re) => (anchors.find((a) => re.test(a.text) || re.test(a.href)) || {}).href || '';
  const sameHost = (h) => { try { return new URL(h).host === new URL(baseUrl).host; } catch { return false; } };
  const internalPages = [...new Set(anchors.filter((a) => sameHost(a.href)).map((a) => a.href.split('#')[0]))]
    .filter((h) => h !== baseUrl && !/(privacy|terms|policy|login|signin|logout|contact|support|inquiry|faq|\.(pdf|zip|png|jpg)$)/i.test(h))
    .slice(0, 6);

  const headings = (html.match(/<h[1-3]\b[^>]*>[\s\S]*?<\/h[1-3]>/gi) || [])
    .map((h) => decode(h.replace(/<[^>]+>/g, ' ')).slice(0, 60))
    .filter((t) => t.length >= 2)
    .slice(0, 10);
  const lower = html.toLowerCase();
  const has = (re) => re.test(lower);
  const text = decode(html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' '));

  return {
    title: clip(decode(titleM ? titleM[1] : ''), 200),
    description: clip(meta('description'), 500),
    ogTitle: clip(meta('og:title'), 200),
    ogDescription: clip(meta('og:description'), 500),
    ogImage: abs(meta('og:image')),
    siteName: clip(meta('og:site_name') || meta('application-name') || meta('apple-mobile-web-app-title'), 100),
    themeColor: clip(meta('theme-color'), 30),
    viewport: clip(meta('viewport'), 200),
    lang: clip(htmlLang, 10),
    icons,
    manifestHref,
    privacyUrl: findLink(/privacy|プライバシー|個人情報/i),
    termsUrl: findLink(/terms|利用規約|規約/i),
    supportUrl: findLink(/support|contact|help|faq|お問い?合わ?せ|サポート|ヘルプ/i),
    internalPages,
    headings,
    textSample: clip(text, 1500),
    signals: {
      login: has(/type\s*=\s*["']?password/) || has(/ログイン|sign\s?in|log\s?in/),
      signup: has(/sign\s?up|新規登録|会員登録|アカウント作成/),
      thirdPartyLogin: has(/accounts\.google\.com|sign in with google|googleで|facebook\.com\/(v\d+\.\d+\/)?dialog\/oauth|line\.me\/r\/|login with (google|facebook|line|x|twitter)/),
      signInWithApple: has(/appleid\.apple\.com|sign in with apple|appleでサインイン/),
      payments: has(/js\.stripe\.com|checkout\.stripe|paypal|pay\.jp|購入|サブスク|subscription|料金プラン|pricing|有料プラン/),
      ads: has(/adsbygoogle|googlesyndication|doubleclick/),
      analytics: has(/googletagmanager|google-analytics|gtag\(|clarity\.ms|plausible|mixpanel|segment\.com|connect\.facebook\.net/),
      camera: has(/getusermedia|capture\s*=\s*["']?(user|environment|camera)|カメラ/),
      microphone: has(/getusermedia\(\s*\{[^}]*audio|microphone|マイク|音声入力/),
      photos: has(/type\s*=\s*["']?file|写真を選|画像を選|アップロード/),
      location: has(/geolocation|位置情報/),
      notifications: has(/notification\.requestpermission|pushmanager|プッシュ通知/),
      ai: has(/\bai\b|chatgpt|openai|claude|gemini|生成ai|人工知能|チャットボット|エージェント/),
      chat: has(/chat|チャット|コメント|投稿|掲示板|community/),
      serviceWorker: has(/serviceworker\.register/),
      accountDeletion: has(/delete account|アカウント削除|退会/),
    },
  };
}

function clientIp(req) {
  return String(req.headers['x-real-ip'] || (req.headers['x-forwarded-for'] || '').split(',')[0] || 'unknown').trim();
}

function rateLimited(ip) {
  const now = Date.now();
  const rec = hits.get(ip) || { n: 0, t: now };
  if (now - rec.t > 60_000) { rec.n = 0; rec.t = now; }
  rec.n++;
  hits.set(ip, rec);
  if (hits.size > 5000) hits.clear();
  return rec.n > RATE_LIMIT;
}

function securityHeaders(res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
}

export default async function handler(req, res) {
  securityHeaders(res);
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST で送ってください' });

  const code = process.env.APPSTORE_AGENT_ACCESS_CODE;
  if (code && req.headers['x-access-code'] !== code) {
    return res.status(401).json({ error: 'アクセスコードが違います' });
  }
  if (rateLimited(clientIp(req))) {
    return res.status(429).json({ error: '短時間に使いすぎです。1分ほど待ってから再度お試しください' });
  }

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
  const target = validateTargetUrl(body && body.url);
  if (!target) {
    return res.status(400).json({ error: 'https:// で始まる公開URLを入力してください（社内・ローカルのURLは使えません）' });
  }

  const started = Date.now();
  try {
    const page = await safeFetch(target.href);
    const ctype = String(page.headers['content-type'] || '');
    const parsed = /html/i.test(ctype) || /<html/i.test(page.body) ? parseHtml(page.body, page.finalUrl) : null;

    let manifest = null;
    if (parsed && parsed.manifestHref) {
      try {
        const mr = await safeFetch(parsed.manifestHref, 'application/manifest+json,application/json');
        if (mr.status === 200) {
          const j = JSON.parse(mr.body);
          manifest = {
            name: clip(j.name, 100), short_name: clip(j.short_name, 50), description: clip(j.description, 500),
            display: clip(j.display, 30), theme_color: clip(j.theme_color, 30), background_color: clip(j.background_color, 30),
            start_url: clip(j.start_url, 300), orientation: clip(j.orientation, 30),
            categories: Array.isArray(j.categories) ? j.categories.slice(0, 5).map((c) => clip(c, 30)) : [],
            icons: Array.isArray(j.icons) ? j.icons.slice(0, 12).map((i) => ({
              href: (() => { try { const u = new URL(i.src, parsed.manifestHref); return u.protocol === 'https:' ? u.href : ''; } catch { return ''; } })(),
              sizes: clip(i.sizes, 40), purpose: clip(i.purpose, 40),
            })).filter((i) => i.href) : [],
          };
        }
      } catch { manifest = null; }
    }

    const h = page.headers;
    console.log(JSON.stringify({ evt: 'analyze', host: target.host, status: page.status, ms: Date.now() - started }));
    return res.status(200).json({
      ok: true,
      requestedUrl: target.href,
      finalUrl: page.finalUrl,
      status: page.status,
      https: page.finalUrl.startsWith('https://'),
      headers: {
        hsts: Boolean(h['strict-transport-security']),
        csp: Boolean(h['content-security-policy']),
        frameOptions: clip(h['x-frame-options'], 40),
      },
      page: parsed,
      manifest,
    });
  } catch (e) {
    const reason = String((e && e.message) || 'error');
    console.log(JSON.stringify({ evt: 'analyze_error', host: target.host, reason: reason.slice(0, 40), ms: Date.now() - started }));
    const msg = {
      'blocked-address': 'このURLは社内・ローカル向けのため読み取りできません',
      'blocked-redirect': '転送先が安全でないため読み取りを中止しました',
      timeout: 'ページの読み込みが時間切れになりました。URLが公開されているか確認してください',
      'too-large': 'ページが大きすぎるため読み取りを中止しました',
      'too-many-redirects': '転送が多すぎるため読み取りを中止しました',
    }[reason] || 'ページを読み取れませんでした。URLが公開されているか確認してください';
    return res.status(502).json({ error: msg });
  }
}
