/* パッチ・エージェント 画面の動き（engine.js の PatchEngine を使う） */
(function () {
  'use strict';
  const E = window.PatchEngine;
  const $ = (id) => document.getElementById(id);
  const SEV_JA = { critical: '緊急', high: '高', medium: '中', low: '低' };
  const OSV = 'https://api.osv.dev/v1';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let disabledFixes = [];

  // 安全な要素作成：文字は必ず textContent で入れる（HTMLとして解釈させない＝XSS対策）
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach((k) => {
      if (k === 'class') el.className = attrs[k];
      else if (k === 'onclick') el.addEventListener('click', attrs[k]);
      else el.setAttribute(k, attrs[k]);
    });
    kids.flat().forEach((c) => { if (c != null && c !== false) el.append(c instanceof Node ? c : String(c)); });
    return el;
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); }

  // ===== タブ =====
  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((x) => x.setAttribute('aria-selected', String(x === t)));
    ['code', 'deps', 'self'].forEach((n) => $('tab-' + n).classList.toggle('hidden', n !== t.dataset.tab));
  }));

  // ===== サンプル（わざと脆弱にした練習用コード） =====
  // patch-agent:ignore-start
  const SAMPLES = {
    js: [
      "const express = require('express');",
      "const app = express();",
      "const apiKey = \"sk-test1234567890abcdefXYZ\";",
      '',
      "app.get('/user', (req, res) => {",
      '  db.query("SELECT * FROM users WHERE id = " + req.query.id);',
      "  const token = Math.random().toString(36).slice(2);",
      "  res.send('ok');",
      '});',
      '',
      "app.get('/run', (req, res) => {",
      '  exec(`ls ${req.query.dir}`);',
      '});',
      '',
      'function show(msg) {',
      "  document.getElementById('box').innerHTML = msg;",
      "  fetch('http://api.example.com/log');",
      '}',
      "const h = require('crypto').createHash('md5').update(pw).digest('hex');",
    ].join('\n'),
    py: [
      'import yaml, requests',
      'from flask import Flask, request',
      'app = Flask(__name__)',
      'DB_PASSWORD = "P@ssw0rd2024abc"',
      '',
      "@app.route('/search')",
      'def search():',
      "    name = request.args.get('name')",
      '    cur.execute("SELECT * FROM items WHERE name = %s" % name)',
      "    cfg = yaml.load(open('c.yml'), Loader=yaml.Loader)",
      "    r = requests.get('https://example.com', verify=False)",
      '    return "ok"',
      '',
      "if __name__ == '__main__':",
      '    app.run(debug=True)',
    ].join('\n'),
    php: [
      '<?php',
      '$password = "admin12345pass";',
      "$id = $_GET['id'];",
      '$r = mysqli_query($conn, "SELECT * FROM users WHERE id = $id");',
      "echo $_GET['name'];",
      '$h = md5($pass);',
      '?>',
    ].join('\n'),
    npm: JSON.stringify({ name: 'my-app', version: '1.0.0', dependencies: { express: '^4.17.1', lodash: '^4.17.15', axios: '0.21.0', minimist: '1.2.0' }, devDependencies: { 'node-fetch': '^2.6.0' } }, null, 2),
    pip: 'flask==2.0.1\nrequests==2.25.0\nPyYAML==5.3.1\nurllib3==1.26.4\nnumpy==1.26.4\n',
  };
  // patch-agent:ignore-end
  $('sample-js').onclick = () => { $('code').value = SAMPLES.js; $('lang').value = 'js'; };
  $('sample-py').onclick = () => { $('code').value = SAMPLES.py; $('lang').value = 'py'; };
  $('sample-php').onclick = () => { $('code').value = SAMPLES.php; $('lang').value = 'php'; };
  $('sample-npm').onclick = () => { $('manifest').value = SAMPLES.npm; };
  $('sample-pip').onclick = () => { $('manifest').value = SAMPLES.pip; };
  $('clear-code').onclick = () => { $('code').value = ''; clear($('out-code')); };
  $('clear-deps').onclick = () => { $('manifest').value = ''; clear($('out-deps')); };

  // ===== 共通の表示部品 =====
  function timeline() {
    const ul = h('ul', { class: 'timeline' });
    return {
      el: ul,
      async step(name, msg, cls) {
        const li = h('li', { class: cls || 'run' }, h('span', { class: 'step' }, name), msg);
        ul.append(li);
        await sleep(180);
        if (!cls) li.className = 'done';
        return li;
      },
    };
  }
  function stat(n, label, cls) { return h('div', { class: 'stat ' + (cls || '') }, h('div', { class: 'n' }, String(n)), h('div', { class: 'l' }, label)); }
  function sevTag(s) { return h('span', { class: 'sev ' + s }, '危険度 ' + (SEV_JA[s] || s)); }
  function diffView(a, b) {
    // 画面表示では秘密情報を伏せ字にする（保存ファイルには影響しない）
    const box = h('div', { class: 'diff' });
    const d = E.diffLines(a, b);
    // 変更のない行が続く所は省略して見やすくする
    d.forEach((x, i) => {
      const near = d.slice(Math.max(0, i - 2), i + 3).some((y) => y.t !== ' ');
      if (x.t === ' ' && !near) {
        if (box.lastChild && box.lastChild.className === 'gap') return;
        box.append(h('div', { class: 'gap' }, '  …'));
        return;
      }
      box.append(h('div', { class: x.t === '+' ? 'add' : x.t === '-' ? 'del' : '' }, (x.t === ' ' ? '  ' : x.t + ' ') + E.maskSecrets(x.s)));
    });
    return box;
  }
  function download(name, text) {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    const a = h('a', { href: url, download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function copy(text, btn) {
    try { await navigator.clipboard.writeText(text); btn.textContent = '✅ コピーしました'; }
    catch (e) { btn.textContent = 'コピーできませんでした'; }
    setTimeout(() => { btn.textContent = '📋 コピー'; }, 1800);
  }
  function errorBox(out, msg) { clear(out); out.append(h('div', { class: 'verdict bad' }, '⚠ ' + msg)); }

  // 連打防止（回数制限）：実行中と実行後3秒はボタンを押せなくする
  async function guarded(btn, fn) {
    if (btn.disabled) return;
    btn.disabled = true;
    try { await fn(); } catch (e) { console.warn(e); }
    finally { setTimeout(() => { btn.disabled = false; }, 3000); }
  }

  // ===== コード検査エージェント =====
  $('run-code').onclick = () => guarded($('run-code'), async () => {
    const out = $('out-code');
    const code = $('code').value;
    if (!code.trim()) return errorBox(out, 'コードを貼り付けてください（「例」ボタンで練習用コードも試せます）');
    if (code.length > E.MAX_INPUT) return errorBox(out, '入力が大きすぎます（20万文字まで）。ファイルを分けて検査してください');
    clear(out);
    const tl = timeline();
    out.append(h('h3', null, '🤖 エージェントの作業記録'), tl.el);
    let r;
    try { r = E.runAgent(code, $('lang').value, { disabledFixes }); }
    catch (e) { return errorBox(out, '検査中に問題が起きました。入力を確認してもう一度お試しください'); }
    await tl.step('① 発見', `${E.langName(r.lang)} として ${code.split('\n').length} 行を検査し、${r.initial.length} 件の問題を発見`);
    await tl.step('② 分析', r.initial.length ? `危険度順に並べ、自動修正できるもの ${r.initial.filter((f) => f.fixable).length} 件／人の判断が必要なもの ${r.initial.filter((f) => !f.fixable).length} 件に分類` : '問題は見つかりませんでした');
    r.log.filter((l) => l.step === 'patch').forEach((l) => tl.step('③ 修正', l.msg));
    await sleep(200);
    await tl.step('④ 検証', `修正後のコードを再検査（${r.iterations}回）。各修正は「同じ問題が消えたか・新しい問題を生んでいないか・括弧を壊していないか」を確認済み`);
    await tl.step('⑤ 報告', r.remaining.length ? `自動修正 ${r.applied.length} 件。残り ${r.remaining.length} 件は修正パッチ内に「SECURITY-TODO」の印を付けました` : `すべての問題を修正し、再検査で問題ゼロを確認しました`, r.remaining.length ? 'warn' : 'done');

    const crit = r.initial.filter((f) => f.severity === 'critical' || f.severity === 'high').length;
    out.append(h('div', { class: 'summary' },
      stat(r.initial.length, '発見した問題', r.initial.length ? 'bad' : 'ok'),
      stat(crit, 'うち 緊急・高', crit ? 'bad' : 'ok'),
      stat(r.applied.length, '自動で修正', 'ok'),
      stat(r.remaining.length, '要・手動確認', r.remaining.length ? 'warn' : 'ok')));
    out.append(r.initial.length === 0
      ? h('div', { class: 'verdict ok' }, '✅ 検査したルールの範囲では問題は見つかりませんでした')
      : r.remaining.length === 0
        ? h('div', { class: 'verdict ok' }, '✅ 見つかった問題はすべて自動修正し、再検査で解消を確認しました')
        : h('div', { class: 'verdict warn' }, '⚠ 一部は自動修正できません。下の「要・手動確認」の説明を見て直してください'));

    if (r.initial.length) {
      const fixedKey = new Set(r.applied.map((a) => a.line + '#' + a.ruleId));
      out.append(h('h3', null, '🔎 見つかった問題'));
      const ul = h('ul', { class: 'findings' });
      r.initial.forEach((f) => {
        const fixed = fixedKey.has(f.line + '#' + f.ruleId);
        ul.append(h('li', { class: 'finding ' + f.severity },
          h('div', { class: 'head' }, sevTag(f.severity), `${f.line}行目：${f.title}`, h('span', { class: 'tag' }, f.cwe),
            h('span', { class: 'tag' + (fixed ? ' fixed' : '') }, fixed ? '✔ 自動修正済み' : '✋ 要・手動確認')),
          h('code', { class: 'snip' }, f.snippet),
          h('p', null, f.explain)));
      });
      out.append(ul);
      out.append(h('h3', null, '🩹 修正パッチ（赤＝削除、緑＝追加）'), diffView(code, r.patched));
      const copyBtn = h('button', { class: 'ghost' }, '📋 コピー');
      copyBtn.onclick = () => copy(r.patched, copyBtn);
      const ext = { js: 'js', py: 'py', php: 'php' }[r.lang];
      out.append(h('div', { class: 'actions' },
        h('button', { class: 'primary', onclick: () => download('patched.' + ext, r.patched) }, '⬇ 修正済みファイルを保存'),
        copyBtn,
        h('button', { class: 'ghost', onclick: () => download('security-report.md', codeReport(r)) }, '📝 報告書（Markdown）')));
      if (r.applied.some((a) => a.ruleId === 'hardcoded-secret' || a.ruleId === 'known-key-pattern')) {
        out.append(h('p', { class: 'note' }, '🔑 秘密情報を環境変数に移しました。環境変数（例：Vercel の Environment Variables、.env）に値を設定し、すでにGitHub等へ公開した鍵は必ず再発行してください。'));
      }
    }
  });

  function codeReport(r) {
    const lines = [`# セキュリティ検査報告書（パッチ・エージェント）`, '', `- 言語: ${E.langName(r.lang)}`, `- 発見: ${r.initial.length}件 / 自動修正: ${r.applied.length}件 / 要手動確認: ${r.remaining.length}件`, '', '## 自動修正した問題'];
    r.applied.forEach((a) => lines.push(`- ${a.line}行目 ${a.title}`, `  - 修正前: \`${a.before}\``, `  - 修正後: \`${a.after}\``));
    lines.push('', '## 手動で確認が必要な問題');
    r.remaining.forEach((f) => lines.push(`- ${f.line}行目 [${SEV_JA[f.severity]}] ${f.title} (${f.cwe})`, `  - 理由: ${f.reason}`, `  - 対策: ${f.explain}`));
    lines.push('', '※ 秘密情報は伏せ字にしています。自動修正は必ずテスト環境で動作確認してから本番に反映してください。');
    return lines.join('\n');
  }

  // ===== ライブラリ検査エージェント =====
  async function fetchJson(url, body) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 12000);
    try {
      const res = await fetch(url, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal } : { signal: ctl.signal });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.json();
    } finally { clearTimeout(t); }
  }

  async function lookupOsv(deps, eco) {
    const targets = deps.map((d, i) => ({ d, i })).filter((x) => x.d.version).slice(0, 300);
    const batch = await fetchJson(OSV + '/querybatch', { queries: targets.map(({ d }) => ({ package: { name: d.name, ecosystem: eco }, version: d.version })) });
    const idsByDep = deps.map(() => []);
    (batch.results || []).forEach((r, k) => { idsByDep[targets[k].i] = (r.vulns || []).map((v) => v.id); });
    const unique = [...new Set(idsByDep.flat())].slice(0, 80); // 取りすぎ防止
    const detail = {};
    for (let i = 0; i < unique.length; i += 6) { // 同時6件ずつ（相手のサーバーに負担をかけない）
      await Promise.all(unique.slice(i, i + 6).map(async (id) => {
        try { detail[id] = await fetchJson(OSV + '/vulns/' + encodeURIComponent(id)); } catch (e) { /* 1件の失敗は無視 */ }
      }));
    }
    return idsByDep.map((ids) => ids.map((id) => detail[id]).filter(Boolean));
  }

  $('run-deps').onclick = () => guarded($('run-deps'), async () => {
    const out = $('out-deps');
    const text = $('manifest').value;
    if (!text.trim()) return errorBox(out, 'package.json か requirements.txt の中身を貼り付けてください');
    let m;
    try { m = E.parseManifest(text); } catch (e) { return errorBox(out, e.message); }
    clear(out);
    const tl = timeline();
    out.append(h('h3', null, '🤖 エージェントの作業記録'), tl.el);
    const unknown = m.deps.filter((d) => !d.version);
    await tl.step('① 発見', `${m.file} から ${m.deps.length} 個のライブラリを読み取りました` + (unknown.length ? `（バージョン指定がない・範囲が複雑な ${unknown.length} 個は判定対象外）` : ''));
    let vulns, source;
    if ($('offline').checked) {
      vulns = E.builtinLookup(m.deps, m.ecosystem); source = '内蔵DB（代表的な既知脆弱性のみ）';
    } else {
      const li = await tl.step('② 照合', '公開脆弱性DB「OSV.dev」に問い合わせ中…', 'run');
      try { vulns = await lookupOsv(m.deps, m.ecosystem); source = 'OSV.dev（最新）'; li.className = 'done'; }
      catch (e) { vulns = E.builtinLookup(m.deps, m.ecosystem); source = '内蔵DB（OSV.devに接続できなかったため）'; li.className = 'warn'; }
      li.lastChild.textContent = `照合先：${source}`;
    }
    if ($('offline').checked) await tl.step('② 照合', `照合先：${source}`);
    const plan = E.buildPlan(m.deps, vulns, m.ecosystem);
    const bad = plan.filter((p) => p.vulns.length);
    await tl.step('③ 分析', `${bad.length} 個のライブラリに合計 ${bad.reduce((s, p) => s + p.vulns.length, 0)} 件の脆弱性。それぞれ「直る最小のバージョン」を計算`);
    const patched = E.patchManifest(text, m.ecosystem, plan);
    await tl.step('④ 修正', `${patched.changes.length} 個のライブラリのバージョンを更新した修正パッチを作成`);
    const ver = E.verifyPlan(plan, vulns, m.ecosystem);
    const notOk = ver.filter((x) => !x.ok);
    await tl.step('⑤ 検証', notOk.length ? `更新後のバージョンで再判定：${notOk.length} 個はまだ脆弱性が残ります（修正版が未公開など）` : '更新後のバージョンで再判定し、該当する脆弱性がなくなることを確認', notOk.length ? 'warn' : 'done');

    out.append(h('div', { class: 'summary' },
      stat(m.deps.length, '検査したライブラリ'),
      stat(bad.length, '脆弱なライブラリ', bad.length ? 'bad' : 'ok'),
      stat(patched.changes.length, '更新パッチ', 'ok'),
      stat(notOk.length, '要・手動確認', notOk.length ? 'warn' : 'ok')));
    out.append(bad.length === 0
      ? h('div', { class: 'verdict ok' }, `✅ 既知の脆弱性は見つかりませんでした（照合先：${source}）`)
      : notOk.length ? h('div', { class: 'verdict warn' }, '⚠ 一部のライブラリは更新だけでは直りません。代わりのライブラリを検討してください')
        : h('div', { class: 'verdict ok' }, '✅ 更新パッチを当てれば、見つかった脆弱性はすべて解消します'));

    if (bad.length) {
      out.append(h('h3', null, '🔎 脆弱なライブラリ'));
      const ul = h('ul', { class: 'findings' });
      bad.sort((a, b) => ({ critical: 4, high: 3, medium: 2, low: 1 })[b.worst] - ({ critical: 4, high: 3, medium: 2, low: 1 })[a.worst]).forEach((p) => {
        ul.append(h('li', { class: 'finding ' + p.worst },
          h('div', { class: 'head' }, sevTag(p.worst), `${p.name} ${p.spec}`, p.target ? h('span', { class: 'tag fixed' }, `→ ${p.target} に更新`) : h('span', { class: 'tag' }, '修正版なし')),
          h('ul', null, p.vulns.slice(0, 8).map((v) => h('li', { class: 'note' },
            h('a', { href: 'https://osv.dev/vulnerability/' + encodeURIComponent(v.id), target: '_blank', rel: 'noopener noreferrer' }, v.id),
            v.aliases.length ? ` (${v.aliases.join(', ')})` : '', ` [${SEV_JA[v.severity]}] ${v.summary}`, v.fixed ? ` → ${v.fixed} で修正` : ' → 修正版なし'))),
          p.vulns.length > 8 ? h('p', null, `ほか ${p.vulns.length - 8} 件`) : null));
      });
      out.append(ul);
      if (patched.changes.length) {
        out.append(h('h3', null, '🩹 更新パッチ（赤＝削除、緑＝追加）'), diffView(text, patched.text));
        const copyBtn = h('button', { class: 'ghost' }, '📋 コピー');
        copyBtn.onclick = () => copy(patched.text, copyBtn);
        out.append(h('div', { class: 'actions' },
          h('button', { class: 'primary', onclick: () => download(m.file, patched.text) }, '⬇ 修正済み ' + m.file + ' を保存'), copyBtn));
        out.append(h('p', { class: 'note' }, m.ecosystem === 'npm'
          ? '適用方法：保存したファイルで元の package.json を置き換え、`npm install` を実行 → アプリの動作確認をしてください。大きなバージョンアップ（先頭の数字が変わる）は仕様変更に注意。'
          : '適用方法：保存したファイルで元の requirements.txt を置き換え、`pip install -r requirements.txt` を実行 → 動作確認をしてください。'));
      }
    }
  });

  // ===== 自己診断・自己修復 =====
  function renderSelf(res) {
    const out = $('out-self');
    clear(out);
    const ok = res.results.filter((r) => r.ok).length;
    out.append(h('div', { class: 'verdict ' + (ok === res.results.length ? 'ok' : 'warn') },
      ok === res.results.length ? `✅ 全 ${ok} 項目が正常に動作しています` : `⚠ ${res.results.length - ok} 項目で異常。該当ルールの自動修正を安全モードに切り替えました：${res.disabledFixes.join(', ')}`));
    out.append(h('ul', { class: 'tests' }, res.results.map((r) => h('li', null, (r.ok ? '✅ ' : '❌ ') + r.name, h('span', { class: 'd' }, r.detail)))));
  }
  function selfCheck() {
    const res = E.selfHeal();
    disabledFixes = res.disabledFixes;
    renderSelf(res);
    return res;
  }
  $('run-self').onclick = () => guarded($('run-self'), async () => { selfCheck(); });
  selfCheck(); // 起動時に自動チェック
})();
