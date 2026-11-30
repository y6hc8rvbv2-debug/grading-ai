// 自動テスト：画面の「自己診断」と同じテストを Node.js で実行し、
// さらにこのアプリ自身のコードを自分のスキャナで検査する（自分で自分の脆弱性を見つける）
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const ctx = { console };
vm.createContext(ctx);
vm.runInContext(readFileSync(join(root, 'engine.js'), 'utf8'), ctx);
const E = ctx.PatchEngine;

let fail = 0;
for (const r of E.runSelfTests()) {
  console.log(`${r.ok ? '✅' : '❌'} ${r.name}  (${r.detail})`);
  if (!r.ok) fail++;
}

// 自己スキャン：アプリ自身に重大な問題がないか
for (const f of ['engine.js', 'app.js']) {
  let src;
  try { src = readFileSync(join(root, f), 'utf8'); } catch { continue; }
  const bad = E.scanCode(src, 'js').findings.filter((x) => x.severity === 'critical' || x.severity === 'high');
  if (bad.length) { fail++; bad.forEach((b) => console.log(`❌ 自己スキャン ${f}:${b.line} ${b.ruleId} ${b.snippet}`)); }
  else console.log(`✅ 自己スキャン ${f}：重大な問題なし`);
}

// 依存関係の総合テスト（OSV 形式のデータで判定→更新→再検証）
const m = E.parseManifest('{"dependencies":{"minimist":"1.2.0","axios":"~0.21.0"}}');
const vulns = E.builtinLookup(m.deps, m.ecosystem);
const plan = E.buildPlan(m.deps, vulns, m.ecosystem);
const p = E.patchManifest('{"dependencies":{"minimist":"1.2.0","axios":"~0.21.0"}}', m.ecosystem, plan);
const okDeps = p.text.includes('"minimist":"1.2.6"') && p.text.includes('"axios":"~0.28.0"') && E.verifyPlan(plan, vulns, m.ecosystem).every((x) => x.ok);
console.log(`${okDeps ? '✅' : '❌'} 複数ライブラリの一括更新  ${p.text}`);
if (!okDeps) fail++;

console.log(fail ? `\n${fail}件 失敗` : '\nすべて成功');
process.exit(fail ? 1 : 0);
