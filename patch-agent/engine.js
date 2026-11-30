/*
 * パッチ・エージェント 解析エンジン
 * ------------------------------------------------------------
 * 「発見 → 分析 → 修正 → 検証 → 報告」を行う中核ロジック。
 * ブラウザ（画面）と Node.js（自動テスト）の両方で同じコードを使う。
 *
 * 安全上の約束:
 *  - 貼り付けられたコードは「文字列として読むだけ」。絶対に実行しない（eval 等を使わない）
 *  - 秘密情報（パスワード・APIキー）は結果表示の前に必ず伏せ字にする
 *  - 外部へ送るのは「ライブラリ名とバージョン」だけ（コード本体は送らない）
 */
(function (root) {
  'use strict';

  // ===== 共通の小道具 =====
  const MAX_INPUT = 200000; // 入力の上限（約20万文字）。巨大入力でブラウザが固まるのを防ぐ
  const IGNORE_MARK = 'patch-agent:ignore'; // この印がある行は検査しない（理由付きで使う）
  const TODO_MARK = 'SECURITY-TODO';

  function commentPrefix(lang) { return lang === 'py' ? '#' : '//'; }

  // 秘密情報の伏せ字：先頭3文字だけ残す
  function maskValue(v) {
    const s = String(v);
    if (s.length <= 4) return '****';
    return s.slice(0, 3) + '*'.repeat(Math.min(12, s.length - 3));
  }

  // 表示用スニペット：秘密情報・メール・電話番号を伏せ、長すぎる行は切る（個人情報の最小化）
  function safeSnippet(line) {
    let s = maskSecrets(line);
    if (s.length > 160) s = s.slice(0, 157) + '...';
    return s.trim();
  }

  // 1行の中の秘密情報・メール・電話番号を伏せ字にする（長さはそのまま）
  function maskSecrets(line) {
    return String(line)
      .replace(/(["'])([^"'\s]{6,})\1/g, (m, q, v) => (looksSecretValue(v) ? q + maskValue(v) + q : m))
      .replace(/\b(sk-[A-Za-z0-9_-]{8,}|AKIA[0-9A-Z]{12,}|gh[pousr]_[A-Za-z0-9]{12,}|xox[baprs]-[A-Za-z0-9-]{8,})/g, (m) => maskValue(m))
      .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '***@***')
      .replace(/\b0\d{1,4}-\d{1,4}-\d{3,4}\b/g, '***-****-****');
  }

  function looksSecretValue(v) {
    if (/^https?:/i.test(v)) return false;
    return /^(sk-|AKIA|gh[pousr]_|xox[baprs]-)/.test(v) || (/[A-Za-z]/.test(v) && /\d/.test(v) && v.length >= 10);
  }

  function detectLang(code) {
    const c = String(code);
    if (/<\?php/.test(c) || /\$_(GET|POST|REQUEST)\b/.test(c)) return 'php';
    const pyScore = (c.match(/^\s*(def |import |from \S+ import |class \w+.*:\s*$|if __name__)/gm) || []).length;
    const jsScore = (c.match(/\b(const|let|var|function|=>|require\(|module\.exports)\b|;\s*$/gm) || []).length;
    return pyScore > jsScore ? 'py' : 'js';
  }

  function toEnvName(id) {
    return String(id).replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toUpperCase() || 'SECRET_VALUE';
  }

  // 括弧の数が修正前後で変わっていないか（壊れた修正を見抜く簡易チェック）
  function bracketSignature(s) {
    const t = String(s).replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""');
    const count = (ch) => t.split(ch).length - 1;
    return [count('(') - count(')'), count('[') - count(']'), count('{') - count('}')].join(',');
  }

  // ===== 脆弱性ルール =====
  // fix(line, lang) は直した行を返す。自動修正しない（人の判断が必要）ものは fix を持たない
  const RULES = [
    {
      id: 'hardcoded-secret', title: '秘密情報（パスワード・APIキー）がコードに直書き', severity: 'high', cwe: 'CWE-798', langs: ['js', 'py', 'php'],
      re: /(["']?)\b([\w$]*(?:api_?key|apikey|secret|passw(?:or)?d|pwd|token|access_?key)[\w$]*)\b\1\s*(?:=>|[:=])\s*(["'])([^"'\s]{6,})\3/i,
      skip: (line) => /process\.env|os\.environ|getenv\(/.test(line),
      explain: 'コードを見られると鍵が漏れます。GitHub に上げた瞬間に自動収集されることもあります。環境変数から読む形にし、既に公開した鍵は必ず無効化（再発行）してください。',
      fix(line, lang) {
        return line.replace(this.re, (m, kq, name, q) => {
          const env = toEnvName(name);
          const expr = lang === 'py' ? `os.environ.get("${env}")` : lang === 'php' ? `getenv('${env}')` : `process.env.${env}`;
          const sep = m.slice((kq + name + kq).length).match(/^\s*(=>|[:=])\s*/)[0];
          return kq + name + kq + sep + expr;
        });
      },
    },
    {
      id: 'known-key-pattern', title: 'クラウド/AIサービスの鍵らしき文字列', severity: 'high', cwe: 'CWE-798', langs: ['js', 'py', 'php'],
      re: /(["'])(sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{30,}|xox[baprs]-[A-Za-z0-9-]{10,})\1/,
      skip: (line) => RULES[0].re.test(line),
      explain: 'OpenAI・AWS・GitHub・Slack などの鍵の形をした文字列です。漏えいすると不正利用され高額請求につながります。環境変数へ移し、鍵を再発行してください。',
      fix(line, lang) {
        const expr = lang === 'py' ? 'os.environ.get("API_KEY")' : lang === 'php' ? "getenv('API_KEY')" : 'process.env.API_KEY';
        return line.replace(this.re, expr);
      },
    },
    {
      id: 'xss-innerhtml', title: 'XSS：innerHTML に外部の値を代入', severity: 'high', cwe: 'CWE-79', langs: ['js'],
      re: /\.(innerHTML|outerHTML)\s*(\+?=)\s*(?!\s*(["'])[^"'$]*\3\s*;?\s*$)(?!\s*`[^`$]*`\s*;?\s*$)/,
      explain: '利用者の入力などをそのまま HTML として入れると、悪意あるスクリプトが動きます（クロスサイトスクリプティング）。文字として表示するなら textContent を使います。',
      fix(line) { return line.replace(/\.(innerHTML|outerHTML)\s*(\+?=)/, (m, p, op) => `.textContent ${op}`); },
    },
    {
      id: 'eval-use', title: 'eval / new Function による任意コード実行', severity: 'high', cwe: 'CWE-95', langs: ['js', 'py', 'php'],
      re: /(^|[^\w.$])(eval|exec)\s*\(|new\s+Function\s*\(/,
      skip: (line, lang) => lang === 'js' && /\bexec\s*\(/.test(line) && !/\beval\s*\(|new\s+Function/.test(line),
      explain: '文字列をプログラムとして実行するため、入力を細工されると何でも実行されてしまいます。JSON なら JSON.parse（Python は json.loads）を使ってください。',
      fix(line, lang) {
        // JSON を読むための eval だけは安全な置き換えが確実にできる
        if (lang === 'js') {
          const wrap = /\beval\s*\(\s*(["'])\(\1\s*\+\s*([\w.$]+)\s*\+\s*(["'])\)\3\s*\)/; // 「(」と「)」で囲んだ JSON を読む形
          if (wrap.test(line)) return line.replace(wrap, 'JSON.parse($2)');
          const plain = /\beval\s*\(\s*([\w.$]*(?:json|res|body|data|text)[\w.$]*)\s*\)/i;
          if (plain.test(line)) return line.replace(plain, 'JSON.parse($1)');
        }
        if (lang === 'py' && /\beval\s*\(\s*[\w.]*(json|res|body|data|text)/i.test(line)) return line.replace(/\beval\s*\(/, 'json.loads(');
        return null;
      },
    },
    {
      id: 'sql-injection', title: 'SQLインジェクション：SQL文に値を文字列連結', severity: 'critical', cwe: 'CWE-89', langs: ['js', 'py', 'php'],
      re: /\b(query|execute|exec|raw|mysqli_query|mysql_query)\s*\((?:[^)]*,\s*)?\s*(?:f?(["'`])\s*(?:SELECT|INSERT|UPDATE|DELETE|REPLACE)\b[^"'`]*\2\s*(\+|%|\.)|f(["'])\s*(?:SELECT|INSERT|UPDATE|DELETE)\b[^"']*\{|`\s*(?:SELECT|INSERT|UPDATE|DELETE)\b[^`]*\$\{|["']\s*(?:SELECT|INSERT|UPDATE|DELETE)\b[^"']*\$\w)/i,
      explain: '入力値をSQL文に直接つなげると、「\' OR 1=1 --」のような入力でデータを盗まれたり消されたりします。プレースホルダ（? や %s）で値を別に渡してください。',
      fix(line, lang) {
        if (lang === 'js') {
          // query("SELECT ... = " + id)  →  query("SELECT ... = ?", [id])
          const r = /(\b(?:query|execute)\s*\(\s*)(["'])([^"']*?)\2\s*\+\s*([\w.$\[\]]+)\s*\)/i;
          if (r.test(line)) return line.replace(r, (m, head, q, sql, v) => `${head}${q}${sql}?${q}, [${v}])`);
        }
        if (lang === 'py') {
          // execute("... %s" % x)  →  execute("... %s", (x,))
          const r = /(\bexecute\s*\(\s*)(["'])([^"']*?%s[^"']*?)\2\s*%\s*\(?\s*([\w.]+)\s*,?\s*\)?\s*\)/;
          if (r.test(line)) return line.replace(r, (m, head, q, sql, v) => `${head}${q}${sql}${q}, (${v},))`);
          // execute("... = " + x)  →  execute("... = %s", (x,))
          const r2 = /(\bexecute\s*\(\s*)(["'])([^"']*?)\2\s*\+\s*([\w.]+)\s*\)/;
          if (r2.test(line)) return line.replace(r2, (m, head, q, sql, v) => `${head}${q}${sql}%s${q}, (${v},))`);
        }
        return null;
      },
    },
    {
      id: 'cmd-injection', title: 'コマンドインジェクション：シェルに値を埋め込み', severity: 'critical', cwe: 'CWE-78', langs: ['js', 'py', 'php'],
      re: /\b(?:child_process\.)?exec(?:Sync)?\s*\(\s*(?:`[^`]*\$\{|["'][^"']*["']\s*\+)|\bos\.system\s*\(|\bsubprocess\.\w+\([^)]*shell\s*=\s*True|\b(?:shell_exec|system|passthru)\s*\(\s*[^)]*\$/,
      explain: '入力値をそのままシェルに渡すと「; rm -rf /」のような追加命令を実行されます。execFile（Python は subprocess.run([...], shell=False)）で引数を配列で渡してください。',
    },
    {
      id: 'tls-disabled', title: 'HTTPS の証明書チェックを無効化', severity: 'high', cwe: 'CWE-295', langs: ['js', 'py', 'php'],
      re: /rejectUnauthorized\s*:\s*false|\bverify\s*=\s*False\b|CURLOPT_SSL_VERIFYPEER\s*,\s*(false|0)/,
      explain: '証明書チェックを切ると、通信の途中で盗聴・改ざんされても気づけません（中間者攻撃）。',
      fix(line) {
        return line.replace(/rejectUnauthorized\s*:\s*false/, 'rejectUnauthorized: true')
          .replace(/\bverify\s*=\s*False\b/, 'verify=True')
          .replace(/(CURLOPT_SSL_VERIFYPEER\s*,\s*)(false|0)/, '$1true');
      },
    },
    {
      id: 'insecure-http', title: '暗号化されない http:// 通信', severity: 'medium', cwe: 'CWE-319', langs: ['js', 'py', 'php'],
      re: /(["'`])http:\/\/(?!localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|www\.w3\.org)/,
      explain: 'http:// は通信内容が平文で流れるため、途中で盗み見られます。https:// を使ってください。',
      fix(line) { return line.replace(/(["'`])http:\/\/(?!localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|www\.w3\.org)/g, '$1https://'); },
    },
    {
      id: 'weak-hash', title: '弱いハッシュ（MD5 / SHA-1）', severity: 'medium', cwe: 'CWE-328', langs: ['js', 'py', 'php'],
      re: /createHash\s*\(\s*["'](md5|sha1)["']|\bhashlib\.(md5|sha1)\s*\(|\b(md5|sha1)\s*\(\s*\$/i,
      explain: 'MD5/SHA-1 は衝突が見つかっており安全ではありません。一般用途は SHA-256 に。パスワード保存には bcrypt / argon2 を使ってください。',
      fix(line) {
        return line.replace(/(createHash\s*\(\s*["'])(md5|sha1)(["'])/i, '$1sha256$3')
          .replace(/\bhashlib\.(md5|sha1)\s*\(/, 'hashlib.sha256(')
          .replace(/\b(md5|sha1)\s*\(\s*\$/i, (m) => "hash('sha256', $");
      },
    },
    {
      id: 'insecure-random', title: '予測できる乱数でトークン・パスワードを生成', severity: 'medium', cwe: 'CWE-338', langs: ['js', 'py'],
      re: /(token|secret|password|passwd|session|otp|nonce|salt|key|code)[\w$]*\s*[:=].*(Math\.random\s*\(\s*\)|\brandom\.(random|randint|choice)\s*\()/i,
      explain: 'Math.random / random は予測できるため、認証用のトークンや合言葉に使うと推測されます。暗号用の乱数（crypto / secrets）を使ってください。',
      fix(line, lang) {
        if (lang === 'js') return line.replace(/Math\.random\s*\(\s*\)/g, '(crypto.getRandomValues(new Uint32Array(1))[0] / 4294967296)');
        if (lang === 'py') {
          return line.replace(/\brandom\.random\s*\(\s*\)/g, '(secrets.randbits(53) / 9007199254740992)')
            .replace(/\brandom\.randint\s*\(\s*([^,()]+)\s*,\s*([^()]+?)\s*\)/g, '($1 + secrets.randbelow($2 - ($1) + 1))')
            .replace(/\brandom\.choice\s*\(/g, 'secrets.choice(');
        }
        return null;
      },
    },
    {
      id: 'unsafe-deserialize', title: '危険なデータ読み込み（pickle / yaml.load / unserialize）', severity: 'high', cwe: 'CWE-502', langs: ['py', 'php', 'js'],
      re: /\byaml\.load\s*\((?![^)]*SafeLoader)|\bpickle\.loads?\s*\(|\bunserialize\s*\(\s*\$_/,
      explain: '外部から来たデータをこれらで読み込むと、データの中に仕込まれたプログラムが実行されることがあります。yaml.safe_load や JSON を使ってください。',
      fix(line) {
        if (/\byaml\.load\s*\(/.test(line)) return line.replace(/\byaml\.load\s*\(/, 'yaml.safe_load(').replace(/,\s*Loader\s*=\s*[\w.]+/, '');
        return null;
      },
    },
    {
      id: 'php-xss-echo', title: 'XSS：受け取った値をそのまま画面に出力', severity: 'high', cwe: 'CWE-79', langs: ['php'],
      re: /\b(echo|print)\s+\$_(GET|POST|REQUEST|COOKIE)\[/,
      explain: 'フォームやURLの値をそのまま表示すると、スクリプトを埋め込まれます。htmlspecialchars で無害化してから表示してください。',
      fix(line) { return line.replace(/\b(echo|print)\s+(\$_(?:GET|POST|REQUEST|COOKIE)\[[^\]]+\])/, "$1 htmlspecialchars($2, ENT_QUOTES, 'UTF-8')"); },
    },
    {
      id: 'debug-mode', title: '本番でデバッグモードが有効', severity: 'medium', cwe: 'CWE-489', langs: ['py', 'js', 'php'],
      re: /\.run\s*\([^)]*debug\s*=\s*True|\bDEBUG\s*=\s*True\b|display_errors['"]?\s*,\s*['"]?(1|On)/i,
      explain: 'デバッグモードのまま公開すると、エラー画面から内部情報が漏れたり、遠隔でコードを実行される場合があります。',
      fix(line) {
        return line.replace(/(debug\s*=\s*)True/, '$1False').replace(/\bDEBUG\s*=\s*True\b/, 'DEBUG = False')
          .replace(/(display_errors['"]?\s*,\s*['"]?)(1|On)/i, (m, a, b) => a + (b === '1' ? '0' : 'Off'));
      },
    },
    {
      id: 'cors-wildcard', title: 'CORS で全サイトからのアクセスを許可', severity: 'medium', cwe: 'CWE-942', langs: ['js', 'py', 'php'],
      re: /Access-Control-Allow-Origin["']?\s*[,:]\s*["']\*["']|\borigin\s*:\s*["']\*["']|\bcors\s*\(\s*\)|CORS\s*\(\s*app\s*\)/i,
      explain: 'どのサイトからでも API を呼べる状態です。ログイン情報付きの API なら、許可するサイトを限定してください。',
    },
    {
      id: 'path-traversal', title: 'パストラバーサル：入力値でファイルを開く', severity: 'high', cwe: 'CWE-22', langs: ['js', 'py', 'php'],
      re: /(readFile\w*|sendFile|createReadStream|\bopen|file_get_contents|include|require)\s*\(\s*[^)]*(req\.(query|params|body)|request\.(args|form|GET|POST)|\$_(GET|POST|REQUEST))/,
      explain: '「../../etc/passwd」のような入力で、見せてはいけないファイルを読まれます。ファイル名を許可リストで確認し、path.basename 等で親フォルダへの移動を防いでください。',
    },
    {
      id: 'open-redirect', title: 'オープンリダイレクト：入力値の URL へ転送', severity: 'low', cwe: 'CWE-601', langs: ['js', 'py', 'php'],
      re: /(res\.redirect|redirect)\s*\(\s*(req\.(query|params|body)|request\.(args|GET))|header\s*\(\s*["']Location:\s*["']\s*\.\s*\$_(GET|REQUEST)/,
      explain: '信頼できるサイトのURLを使って、偽サイトへ誘導されます（フィッシングに悪用）。転送先は自サイト内か許可リストに限定してください。',
    },
  ];

  const SEV_ORDER = { critical: 4, high: 3, medium: 2, low: 1 };

  // ===== コード検査 =====
  function scanCode(code, lang, opts) {
    const options = opts || {};
    const L = lang || detectLang(code);
    const lines = String(code).split('\n');
    const findings = [];
    let ignoring = false;
    lines.forEach((line, i) => {
      const t = line.trim();
      // 「わざと危ない例」を書いた範囲（テスト用サンプル等）は検査しない
      if (t.includes(IGNORE_MARK + '-start')) { ignoring = true; return; }
      if (t.includes(IGNORE_MARK + '-end')) { ignoring = false; return; }
      if (ignoring) return;
      if (!t || t.includes(IGNORE_MARK) || t.includes(TODO_MARK)) return;
      if (t.startsWith('//') || t.startsWith('#') || t.startsWith('*') || t.startsWith('/*')) return;
      // 直前の行が無視の印なら、その行も検査しない
      if (i > 0 && lines[i - 1].includes(IGNORE_MARK + '-next-line')) return;
      for (const rule of RULES) {
        if (!rule.langs.includes(L)) continue;
        if (options.only && !options.only.includes(rule.id)) continue;
        if (!rule.re.test(line)) continue;
        if (rule.skip && rule.skip(line, L)) continue;
        findings.push({
          ruleId: rule.id, title: rule.title, severity: rule.severity, cwe: rule.cwe,
          line: i + 1, snippet: safeSnippet(line), explain: rule.explain, fixable: typeof rule.fix === 'function',
        });
      }
    });
    findings.sort((a, b) => SEV_ORDER[b.severity] - SEV_ORDER[a.severity] || a.line - b.line);
    return { lang: L, findings };
  }

  function ruleById(id) { return RULES.find((r) => r.id === id); }

  // 1行への修正を試し、「本当に直ったか」をその場で検証する（ダメなら元に戻す）
  function tryFixLine(line, rule, lang, disabled) {
    if (typeof rule.fix !== 'function' || disabled.has(rule.id)) return { ok: false, reason: '自動修正の対象外（人の判断が必要）' };
    let fixed;
    try { fixed = rule.fix(line, lang); } catch (e) { fixed = null; }
    if (fixed == null || fixed === line) return { ok: false, reason: '安全に置き換えられる形ではない' };
    // 検証1: 同じ問題が消えたか
    const still = rule.re.test(fixed) && !(rule.skip && rule.skip(fixed, lang));
    if (still) return { ok: false, reason: '修正後も同じ問題が残った' };
    // 検証2: 新しい問題を増やしていないか
    const before = scanCode(line, lang).findings.length;
    const after = scanCode(fixed, lang).findings.length;
    if (after >= before) return { ok: false, reason: '修正で別の問題が生じた' };
    // 検証3: 括弧の対応を壊していないか
    if (bracketSignature(line) !== bracketSignature(fixed)) return { ok: false, reason: '構文を壊すおそれ' };
    return { ok: true, fixed };
  }

  // 修正に必要な import を足す（Python の os / secrets / json）
  function ensureImports(code, lang) {
    if (lang !== 'py') return code;
    let out = code;
    const need = [];
    if (/\bos\.environ/.test(out) && !/^\s*import os\b/m.test(out)) need.push('import os');
    if (/\bsecrets\./.test(out) && !/^\s*import secrets\b/m.test(out)) need.push('import secrets');
    if (/\bjson\.loads\(/.test(out) && !/^\s*import json\b/m.test(out)) need.push('import json');
    if (need.length) out = need.join('\n') + '\n' + out;
    return out;
  }

  /**
   * エージェント本体：発見 → 修正 → 再検査 を、問題がなくなるか打つ手がなくなるまで繰り返す
   * 直せなかった問題は、該当行の上に SECURITY-TODO コメントを入れて「人が確認する箇所」として残す
   */
  function runAgent(code, lang, opts) {
    const options = opts || {};
    const src = String(code);
    if (src.length > MAX_INPUT) throw new Error('入力が大きすぎます（20万文字まで）');
    const L = lang && lang !== 'auto' ? lang : detectLang(src);
    const maxIter = options.maxIter || 4;
    const disabled = new Set(options.disabledFixes || []);
    const log = [];
    const applied = [];
    const failed = new Map(); // line#rule -> reason
    let lines = src.split('\n');
    const initial = scanCode(src, L);
    log.push({ step: 'discover', msg: `検査完了：${initial.findings.length}件の問題を発見（言語: ${langName(L)}）` });

    let iter = 0;
    let current = initial;
    while (iter < maxIter && current.findings.length) {
      iter++;
      let changed = 0;
      for (const f of current.findings) {
        const key = f.line + '#' + f.ruleId;
        if (failed.has(key)) continue;
        const rule = ruleById(f.ruleId);
        const res = tryFixLine(lines[f.line - 1], rule, L, disabled);
        if (res.ok) {
          applied.push({ ruleId: f.ruleId, title: f.title, line: f.line, before: safeSnippet(lines[f.line - 1]), after: safeSnippet(res.fixed) });
          lines[f.line - 1] = res.fixed;
          changed++;
        } else {
          failed.set(key, res.reason);
        }
      }
      current = scanCode(lines.join('\n'), L);
      if (changed || iter === 1) log.push({ step: 'patch', msg: `修正ラウンド${iter}：${changed}件を修正 → 再検査で残り${current.findings.length}件` });
      if (!changed) break;
    }

    // 直せなかったものに目印コメントを入れる（下の行から入れて行番号のずれを防ぐ）
    const remaining = current.findings.map((f) => ({ ...f, reason: failed.get(f.line + '#' + f.ruleId) || '自動修正の対象外' }));
    if (options.annotate !== false && remaining.length) {
      const byLine = new Map();
      remaining.forEach((f) => { if (!byLine.has(f.line)) byLine.set(f.line, []); byLine.get(f.line).push(f); });
      [...byLine.keys()].sort((a, b) => b - a).forEach((ln) => {
        const indent = (lines[ln - 1].match(/^\s*/) || [''])[0];
        const ids = byLine.get(ln).map((f) => `${f.ruleId}(${f.cwe})`).join(', ');
        lines.splice(ln - 1, 0, `${indent}${commentPrefix(L)} ${TODO_MARK}: ${ids} 手動での修正が必要です（パッチ・エージェントより）`);
      });
    }
    let out = ensureImports(lines.join('\n'), L);
    const verify = scanCode(out, L);
    log.push({ step: 'verify', msg: `最終検証：自動修正 ${applied.length}件 / 要手動確認 ${remaining.length}件` });
    return { lang: L, initial: initial.findings, applied, remaining, patched: out, verified: verify.findings.length === 0 || verify.findings.length <= remaining.length, iterations: iter, log };
  }

  function langName(l) { return { js: 'JavaScript / TypeScript', py: 'Python', php: 'PHP' }[l] || l; }

  // ===== 行単位の差分（修正前後の比較表示用） =====
  function diffLines(a, b) {
    const A = String(a).split('\n');
    const B = String(b).split('\n');
    const n = A.length, m = B.length;
    if (n * m > 4e6) { // 大きすぎる時は単純比較
      return A.map((t, i) => (t === B[i] ? { t: ' ', s: t } : { t: '-', s: t })).concat(B.slice(n).map((s) => ({ t: '+', s })));
    }
    const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    const out = [];
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (A[i] === B[j]) { out.push({ t: ' ', s: A[i] }); i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ t: '-', s: A[i++] }); }
      else { out.push({ t: '+', s: B[j++] }); }
    }
    while (i < n) out.push({ t: '-', s: A[i++] });
    while (j < m) out.push({ t: '+', s: B[j++] });
    return out;
  }

  // ===== ライブラリ（依存関係）の検査 =====
  function parseVersion(v) {
    const m = String(v || '').trim().replace(/^v/i, '').match(/^(\d+(?:\.\d+)*)(?:[-.]?([A-Za-z]+)\.?(\d*))?/);
    if (!m) return null;
    return { nums: m[1].split('.').map(Number), pre: m[2] ? m[2].toLowerCase() : null, preN: m[3] ? Number(m[3]) : 0 };
  }
  function compareVersions(a, b) {
    const A = parseVersion(a), B = parseVersion(b);
    if (!A || !B) return 0;
    const len = Math.max(A.nums.length, B.nums.length);
    for (let i = 0; i < len; i++) {
      const x = A.nums[i] || 0, y = B.nums[i] || 0;
      if (x !== y) return x < y ? -1 : 1;
    }
    const post = (p) => p === 'post';
    if (A.pre === B.pre) return A.preN === B.preN ? 0 : A.preN < B.preN ? -1 : 1;
    if (!A.pre) return post(B.pre) ? -1 : 1;
    if (!B.pre) return post(A.pre) ? 1 : -1;
    return A.pre < B.pre ? -1 : 1;
  }

  // package.json / requirements.txt を読み、ライブラリ名とバージョンの一覧にする
  function parseManifest(text) {
    const src = String(text || '');
    if (src.length > MAX_INPUT) throw new Error('入力が大きすぎます（20万文字まで）');
    const trimmed = src.trim();
    if (trimmed.startsWith('{')) {
      let json;
      try { json = JSON.parse(trimmed); } catch (e) { throw new Error('package.json の書式が正しくありません（JSONとして読めません）'); }
      const deps = [];
      ['dependencies', 'devDependencies', 'optionalDependencies'].forEach((sec) => {
        const obj = json[sec];
        if (!obj || typeof obj !== 'object') return;
        Object.keys(obj).slice(0, 500).forEach((name) => {
          const spec = String(obj[name]);
          const m = spec.match(/^\s*([~^=v]|>=)?\s*(\d+(?:\.\d+){0,3}(?:-[\w.]+)?)\s*$/);
          deps.push({ name, spec, section: sec, version: m ? m[2] : null, prefix: m ? (m[1] || '') : '' });
        });
      });
      return { ecosystem: 'npm', file: 'package.json', deps };
    }
    const deps = [];
    src.split('\n').slice(0, 2000).forEach((raw, idx) => {
      const line = raw.replace(/#.*/, '').trim();
      if (!line || line.startsWith('-')) return;
      const m = line.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?\s*(==|>=|~=|<=|>|<|!=)?\s*([0-9][^\s,;]*)?/);
      if (!m) return;
      deps.push({ name: m[1], spec: (m[3] || '') + (m[4] || ''), section: 'requirements', version: m[3] && /^(==|>=|~=)$/.test(m[3]) ? m[4] : null, op: m[3] || '', lineNo: idx });
    });
    if (!deps.length) throw new Error('ライブラリが見つかりません。package.json か requirements.txt の中身を貼り付けてください');
    return { ecosystem: 'PyPI', file: 'requirements.txt', deps };
  }

  // OSV 形式の脆弱性情報から「このバージョンが影響を受けるか」「直る最小バージョン」を求める
  function analyzeVuln(vuln, pkgName, ecosystem, version) {
    let affected = false;
    let fixed = null;
    const norm = (s) => String(s).toLowerCase().replace(/[-_.]+/g, ecosystem === 'PyPI' ? '-' : '$&');
    (vuln.affected || []).forEach((a) => {
      if (!a.package || norm(a.package.name) !== norm(pkgName) || a.package.ecosystem !== ecosystem) return;
      if (Array.isArray(a.versions) && a.versions.includes(version)) affected = true;
      (a.ranges || []).forEach((r) => {
        if (r.type !== 'SEMVER' && r.type !== 'ECOSYSTEM') return;
        let intro = null;
        (r.events || []).forEach((ev) => {
          if (ev.introduced !== undefined) intro = ev.introduced;
          const end = ev.fixed !== undefined ? ev.fixed : ev.last_affected !== undefined ? ev.last_affected : null;
          if (end !== null && intro !== null) {
            const lo = intro === '0' || compareVersions(version, intro) >= 0;
            const hi = ev.fixed !== undefined ? compareVersions(version, end) < 0 : compareVersions(version, end) <= 0;
            if (lo && hi) {
              affected = true;
              if (ev.fixed !== undefined && (!fixed || compareVersions(ev.fixed, fixed) < 0)) fixed = ev.fixed;
            }
            intro = null;
          }
        });
        if (intro !== null && (intro === '0' || compareVersions(version, intro) >= 0)) affected = true; // 修正版なし
      });
    });
    return { affected, fixed };
  }

  function severityOf(vuln) {
    const ds = (vuln.database_specific && vuln.database_specific.severity) || '';
    const s = String(ds).toLowerCase();
    if (s === 'critical' || s === 'high' || s === 'low') return s;
    if (s === 'moderate' || s === 'medium') return 'medium';
    const cvss = (vuln.severity || []).map((x) => x.score).find((x) => /CVSS:3/.test(x || ''));
    if (cvss) {
      // CVSS のベクトルから大まかに判定（ネットワーク経由・認証不要・影響大なら高い）
      const net = /AV:N/.test(cvss), noPriv = /PR:N/.test(cvss), highImpact = /(C:H|I:H|A:H)/.test(cvss);
      return net && noPriv && highImpact ? 'high' : highImpact ? 'medium' : 'low';
    }
    return 'medium';
  }

  // 依存ごとの判定結果をまとめ、アップグレード計画を作る
  function buildPlan(deps, vulnsByDep, ecosystem) {
    const items = deps.map((d, i) => {
      const list = (vulnsByDep[i] || []).map((v) => {
        const r = d.version ? analyzeVuln(v, d.name, ecosystem, d.version) : { affected: true, fixed: null };
        return { id: v.id, aliases: (v.aliases || []).filter((a) => /^CVE-/.test(a)).slice(0, 3), summary: String(v.summary || v.details || '').slice(0, 200), severity: severityOf(v), affected: r.affected, fixed: r.fixed };
      }).filter((v) => v.affected);
      let target = null;
      list.forEach((v) => { if (v.fixed && (!target || compareVersions(v.fixed, target) > 0)) target = v.fixed; });
      const unfixable = list.filter((v) => !v.fixed).length;
      const worst = list.reduce((w, v) => (SEV_ORDER[v.severity] > SEV_ORDER[w] ? v.severity : w), 'low');
      return { ...d, vulns: list, target, unfixable, worst: list.length ? worst : null };
    });
    return items;
  }

  // アップグレード計画を元に、package.json / requirements.txt を書き換える（書式は崩さない）
  function patchManifest(text, ecosystem, items) {
    let out = String(text);
    const changes = [];
    if (ecosystem === 'npm') {
      items.forEach((it) => {
        if (!it.target || !it.version || compareVersions(it.target, it.version) <= 0) return;
        const esc = it.name.replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&');
        const re = new RegExp('("' + esc + '"\\s*:\\s*")([~^=v]|>=)?\\s*' + it.version.replace(/\./g, '\\.') + '(")');
        const pre = it.prefix === '>=' || it.prefix === '' ? '' : it.prefix === '=' || it.prefix === 'v' ? '' : it.prefix;
        if (re.test(out)) {
          out = out.replace(re, (m, a, p, z) => a + pre + it.target + z);
          changes.push({ name: it.name, from: it.spec, to: pre + it.target });
        }
      });
    } else {
      const lines = out.split('\n');
      items.forEach((it) => {
        if (!it.target || !it.version || compareVersions(it.target, it.version) <= 0) return;
        const ln = lines[it.lineNo];
        if (ln === undefined) return;
        const op = it.op === '~=' || it.op === '>=' ? '>=' : '==';
        lines[it.lineNo] = ln.replace(/(==|>=|~=)\s*[0-9][^\s,;#]*/, op + it.target);
        changes.push({ name: it.name, from: it.spec, to: op + it.target });
      });
      out = lines.join('\n');
    }
    return { text: out, changes };
  }

  // 修正後のバージョンでもう一度判定して、本当に脆弱性が消えたかを確かめる
  function verifyPlan(items, vulnsByDep, ecosystem) {
    return items.map((it, i) => {
      if (!it.target) return { name: it.name, ok: it.vulns.length === 0, left: it.vulns.length };
      const left = (vulnsByDep[i] || []).filter((v) => analyzeVuln(v, it.name, ecosystem, it.target).affected).length;
      return { name: it.name, ok: left === 0, left };
    });
  }

  // ===== 内蔵の脆弱性DB（OSV.dev に接続できない時の予備。代表的な既知脆弱性のみ） =====
  function v(id, cve, name, eco, fixed, sev, summary, introduced) {
    return { id, aliases: [cve], summary, database_specific: { severity: sev }, affected: [{ package: { name, ecosystem: eco }, ranges: [{ type: eco === 'npm' ? 'SEMVER' : 'ECOSYSTEM', events: [{ introduced: introduced || '0' }, { fixed }] }] }] };
  }
  const BUILTIN_DB = [
    v('GHSA-35jh-r3h4-6jhm', 'CVE-2021-23337', 'lodash', 'npm', '4.17.21', 'HIGH', 'lodash の template 関数にコマンドインジェクション'),
    v('GHSA-p6mc-m468-83gw', 'CVE-2020-8203', 'lodash', 'npm', '4.17.19', 'HIGH', 'lodash の zipObjectDeep にプロトタイプ汚染'),
    v('GHSA-xvch-5gv4-984h', 'CVE-2021-44906', 'minimist', 'npm', '1.2.6', 'CRITICAL', 'minimist にプロトタイプ汚染'),
    v('GHSA-4w2v-q235-vp99', 'CVE-2020-28168', 'axios', 'npm', '0.21.1', 'MODERATE', 'axios のリダイレクト処理でサーバー側リクエスト偽造（SSRF）'),
    v('GHSA-cph5-m8f7-6c5x', 'CVE-2021-3749', 'axios', 'npm', '0.21.2', 'HIGH', 'axios に正規表現によるサービス妨害（ReDoS）'),
    v('GHSA-wf5p-g6vw-rhxx', 'CVE-2023-45857', 'axios', 'npm', '0.28.0', 'MODERATE', 'axios が XSRF-TOKEN を別サイトに送ってしまう', '0.8.1'),
    v('GHSA-rv95-896h-c2vc', 'CVE-2024-29041', 'express', 'npm', '4.19.2', 'MODERATE', 'express にオープンリダイレクト'),
    v('GHSA-27h2-hvpr-p74q', 'CVE-2022-23529', 'jsonwebtoken', 'npm', '9.0.0', 'HIGH', 'jsonwebtoken の鍵処理に関する脆弱性'),
    v('GHSA-r683-j2x4-v87g', 'CVE-2022-0235', 'node-fetch', 'npm', '2.6.7', 'HIGH', 'node-fetch がリダイレクト先に認証情報を漏らす'),
    v('GHSA-j8r2-6x86-q33q', 'CVE-2023-32681', 'requests', 'PyPI', '2.31.0', 'MODERATE', 'requests がプロキシ認証情報を漏らす'),
    v('GHSA-8q59-q68h-6hv4', 'CVE-2020-14343', 'pyyaml', 'PyPI', '5.4', 'CRITICAL', 'PyYAML の full_load で任意コード実行'),
    v('GHSA-m2qf-hxjv-5gpq', 'CVE-2023-30861', 'flask', 'PyPI', '2.2.5', 'HIGH', 'Flask でセッションCookieがキャッシュされ漏えい'),
    v('GHSA-q2q7-5pp4-w6pg', 'CVE-2021-33503', 'urllib3', 'PyPI', '1.26.5', 'HIGH', 'urllib3 に正規表現によるサービス妨害（ReDoS）'),
    v('GHSA-g3rq-g295-4j3m', 'CVE-2020-28493', 'jinja2', 'PyPI', '2.11.3', 'MODERATE', 'Jinja2 に正規表現によるサービス妨害（ReDoS）'),
  ];
  function builtinLookup(deps, ecosystem) {
    const norm = (s) => String(s).toLowerCase().replace(/[-_.]+/g, '-');
    return deps.map((d) => BUILTIN_DB.filter((x) => x.affected.some((a) => a.package.ecosystem === ecosystem && norm(a.package.name) === norm(d.name))));
  }

  // ===== 自己診断テスト（画面と自動テストの両方で使う） =====
  // patch-agent:ignore-start（以下はテスト用にわざと危ない書き方をしたサンプル）
  const SELF_TESTS = [
    { name: 'XSS（innerHTML）を発見し textContent に修正', lang: 'js', input: 'el.innerHTML = userInput;', expect: ['xss-innerhtml'], fixedContains: '.textContent = userInput', clean: true },
    { name: '文字列だけの innerHTML は誤検知しない', lang: 'js', input: "el.innerHTML = '<b>OK</b>';", expect: [], clean: true },
    { name: '直書きAPIキーを環境変数に置き換え', lang: 'js', input: 'const apiKey = "abc123def456ghi";', expect: ['hardcoded-secret'], fixedContains: 'process.env.API_KEY', clean: true },
    { name: 'Python のパスワード直書きを os.environ に', lang: 'py', input: 'DB_PASSWORD = "hunter2secret9"', expect: ['hardcoded-secret'], fixedContains: 'os.environ.get("DB_PASSWORD")', importAdded: 'import os', clean: true },
    { name: 'SQLインジェクション（JS）をプレースホルダに', lang: 'js', input: 'db.query("SELECT * FROM users WHERE id = " + req.query.id);', expect: ['sql-injection'], fixedContains: 'db.query("SELECT * FROM users WHERE id = ?", [req.query.id]);', clean: true },
    { name: 'SQLインジェクション（Python %）をパラメータ化', lang: 'py', input: 'cur.execute("SELECT * FROM t WHERE name = %s" % name)', expect: ['sql-injection'], fixedContains: 'cur.execute("SELECT * FROM t WHERE name = %s", (name,))', clean: true },
    { name: '証明書チェック無効を有効に戻す', lang: 'py', input: 'requests.get(url, verify=False)', expect: ['tls-disabled'], fixedContains: 'verify=True', clean: true },
    { name: 'http:// を https:// に', lang: 'js', input: 'fetch("http://api.example.com/data")', expect: ['insecure-http'], fixedContains: '"https://api.example.com/data"', clean: true },
    { name: 'localhost の http は対象外', lang: 'js', input: 'fetch("http://localhost:3000/")', expect: [], clean: true },
    { name: 'MD5 を SHA-256 に', lang: 'js', input: "const h = crypto.createHash('md5').update(s).digest('hex');", expect: ['weak-hash'], fixedContains: "createHash('sha256')", clean: true },
    { name: 'yaml.load を safe_load に', lang: 'py', input: 'cfg = yaml.load(f, Loader=yaml.Loader)', expect: ['unsafe-deserialize'], fixedContains: 'yaml.safe_load(f)', clean: true },
    { name: 'トークンの Math.random を暗号乱数に', lang: 'js', input: 'const token = Math.random().toString(36);', expect: ['insecure-random'], fixedContains: 'crypto.getRandomValues', clean: true },
    { name: 'PHP の echo $_GET を無害化', lang: 'php', input: "<?php echo $_GET['q']; ?>", expect: ['php-xss-echo'], fixedContains: "htmlspecialchars($_GET['q'], ENT_QUOTES, 'UTF-8')", clean: true },
    { name: 'Flask の debug=True を False に', lang: 'py', input: 'app.run(debug=True)', expect: ['debug-mode'], fixedContains: 'app.run(debug=False)', clean: true },
    { name: 'コマンドインジェクションは手動確認の印を付ける', lang: 'js', input: 'exec(`ls ${req.query.dir}`);', expect: ['cmd-injection'], fixedContains: 'SECURITY-TODO: cmd-injection', clean: false },
    { name: 'JSON 用の eval は JSON.parse に', lang: 'js', input: 'const obj = eval("(" + jsonText + ")");', expect: ['eval-use'], fixedContains: 'JSON.parse(', clean: true },
    { name: 'コメント行は検査しない', lang: 'js', input: '// el.innerHTML = x;', expect: [], clean: true },
    { name: '表示用スニペットで秘密情報を伏せ字にする', kind: 'mask', input: 'const apiKey = "sk-abcdefghijklmnopqrstuvwx";', mustNotContain: 'sk-abcdefghijklmnopqrstuvwx' },
    { name: 'バージョン比較（1.2.10 > 1.2.9）', kind: 'version', a: '1.2.10', b: '1.2.9', cmp: 1 },
    { name: 'バージョン比較（4.17.21 = 4.17.21）', kind: 'version', a: '4.17.21', b: '4.17.21', cmp: 0 },
    { name: 'package.json の lodash を修正版に更新し再検証', kind: 'deps', input: '{\n  "dependencies": {\n    "lodash": "^4.17.15",\n    "react": "^18.2.0"\n  }\n}', expectTarget: { lodash: '4.17.21' }, fixedContains: '"lodash": "^4.17.21"' },
    { name: 'requirements.txt の requests を修正版に更新', kind: 'deps', input: 'requests==2.25.0\nnumpy==1.26.0\n', expectTarget: { requests: '2.31.0' }, fixedContains: 'requests==2.31.0' },
  ];
  // patch-agent:ignore-end

  function runSelfTests() {
    const results = [];
    for (const t of SELF_TESTS) {
      let ok = false, detail = '';
      try {
        if (t.kind === 'mask') {
          const s = safeSnippet(t.input); ok = !s.includes(t.mustNotContain); detail = s;
        } else if (t.kind === 'version') {
          const c = compareVersions(t.a, t.b); ok = c === t.cmp; detail = `結果 ${c}`;
        } else if (t.kind === 'deps') {
          const m = parseManifest(t.input);
          const vulns = builtinLookup(m.deps, m.ecosystem);
          const plan = buildPlan(m.deps, vulns, m.ecosystem);
          const patched = patchManifest(t.input, m.ecosystem, plan);
          const ver = verifyPlan(plan, vulns, m.ecosystem);
          const targetsOk = Object.keys(t.expectTarget).every((k) => (plan.find((p) => p.name === k) || {}).target === t.expectTarget[k]);
          ok = targetsOk && patched.text.includes(t.fixedContains) && ver.every((x) => x.ok);
          detail = patched.changes.map((c) => `${c.name}: ${c.from}→${c.to}`).join(', ');
        } else {
          const found = scanCode(t.input, t.lang).findings.map((f) => f.ruleId);
          const sameFound = t.expect.every((id) => found.includes(id)) && found.length === t.expect.length;
          const r = runAgent(t.input, t.lang);
          const containsOk = !t.fixedContains || r.patched.includes(t.fixedContains);
          const importOk = !t.importAdded || r.patched.includes(t.importAdded);
          const cleanOk = t.clean ? r.remaining.length === 0 : r.remaining.length > 0;
          ok = sameFound && containsOk && importOk && cleanOk;
          detail = `発見:[${found.join(',') || 'なし'}] 修正:${r.applied.length} 残り:${r.remaining.length}`;
        }
      } catch (e) { ok = false; detail = 'エラー: ' + e.message; }
      results.push({ name: t.name, ok, detail, rule: t.expect && t.expect[0] });
    }
    return results;
  }

  /**
   * 自己修復：自己診断で失敗した「自動修正ルール」を停止し、安全側（手動確認の印を付けるだけ）に切り替える。
   * 壊れた自動修正で利用者のコードを壊さないための仕組み。
   */
  function selfHeal() {
    const results = runSelfTests();
    const broken = results.filter((r) => !r.ok && r.rule).map((r) => r.rule);
    return { results, disabledFixes: [...new Set(broken)] };
  }

  const api = {
    RULES, BUILTIN_DB, SELF_TESTS, MAX_INPUT,
    detectLang, scanCode, runAgent, diffLines, safeSnippet, maskSecrets, maskValue,
    parseManifest, analyzeVuln, buildPlan, patchManifest, verifyPlan, builtinLookup, compareVersions, severityOf,
    runSelfTests, selfHeal, langName,
  };
  root.PatchEngine = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
