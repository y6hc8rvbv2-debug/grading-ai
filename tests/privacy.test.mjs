// AIへの送信ガードのテスト（架空の名前のみ使用）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const p = await import(new URL('../src/lib/privacy.js', import.meta.url));
const { scrubContacts } = await import(new URL('../api/ai.js', import.meta.url));

const state = {
  roster: [{ number: 1, name: '架空 一郎' }, { number: 2, name: '仮田花子' }, { number: 3, name: '翔' }],
  notes: [{ studentName: '試験次郎' }], specialNeeds: [{ studentName: '見本三子' }], behaviors: [{ students: ['仮田花子', '例山四郎'] }],
  plans: [{ instructorName: '指導太郎', schoolName: '架空市立サンプル小学校' }],
  profile: {},
};
const ALL = ['架空 一郎', '架空一郎', '仮田花子', '翔', '試験次郎', '見本三子', '例山四郎', '指導太郎', '架空市立サンプル小学校'];
const sent = (x) => JSON.stringify(x);

test('報告された不具合の再現：実名入りの総合評価から作った改善依頼でも、実名は送られない', () => {
  p._resetAliases();
  // 総合評価の結果は端末内では実名に戻して保存されている（＝改善版作成の入力に実名が入る）
  const ev = { overallScore: 72, improvements: ['仮田花子さんへの個別支援を増やす', '翔さんの発言を広げる'], improvementPlanSuggestions: { supportChanges: '架空 一郎と試験次郎へのヒントカード' } };
  const feedback = [`総合評価 ${ev.overallScore}点`, `改善点：${ev.improvements.join('、')}`, `個別支援：${ev.improvementPlanSuggestions.supportChanges}`].join('\n');
  const g = p.guardPayload({ plan: { title: '分数のたし算', generatedContent: { flow: '指導太郎が見本三子に声かけ' } }, feedback }, state);
  const out = sent(g.safe);
  for (const n of ALL) assert.ok(!out.includes(n), `実名が残っている: ${n}`);
  assert.deepEqual(g.leaks, []);
  assert.match(out, /生徒\d+さんへの個別支援/);
  // 返答は端末の中で実名に戻る
  const reply = { improvementSummary: out.match(/生徒\d+さんへの個別支援/)[0] };
  assert.equal(g.restoreDeep(reply).improvementSummary, '仮田花子さんへの個別支援');
});

test('同じ名前はどの機能でも同じ仮名（呼び出し側の仮名と送信ガードが食い違わない）', () => {
  p._resetAliases();
  const a1 = p.aliasOf('仮田花子');
  const g = p.guardPayload({ t: `${a1}と仮田花子` }, state);
  assert.equal(g.safe.t, `${a1}と${a1}`);
  assert.equal(g.restoreText(g.safe.t), '仮田花子と仮田花子');
});

test('1文字の名前でも仮名を壊さない', () => {
  p._resetAliases();
  const g = p.guardPayload({ t: '翔と生徒の様子。翔は積極的' }, state);
  assert.ok(!g.safe.t.includes('翔'));
  assert.match(g.safe.t, /^生徒\d+と生徒の様子。生徒\d+は積極的$/);
});

test('姓と名の間に空白がある名前は、空白なし・姓だけ・名だけでも隠す', () => {
  p._resetAliases();
  const g = p.guardPayload({ t: '架空一郎、架空さん、一郎くん' }, state);
  for (const n of ['架空一郎', '架空', '一郎']) assert.ok(!g.safe.t.includes(n), n);
});

test('指導者名・学校名・メール・電話を伏せ、項目ごと削除する', () => {
  p._resetAliases();
  const g = p.guardPayload({ instructorName: '指導太郎', note: '連絡は taro@example.com か 090-1234-5678、架空市立サンプル小学校まで' }, state);
  const out = sent(g.safe);
  assert.ok(!('instructorName' in g.safe));
  for (const n of ['taro@example.com', '090-1234-5678', '架空市立サンプル小学校']) assert.ok(!out.includes(n), n);
});

test('画像データは書き換えない', () => {
  p._resetAliases();
  const img = 'data:image/jpeg;base64,/9j/4AAQ0312345678abc090-1234-5678==';
  assert.equal(p.guardPayload({ img }, state).safe.img, img);
});

test('最終検査：隠しきれない実名があれば検出する', () => {
  assert.deepEqual(p.findLeaks({ t: '仮田花子' }, state), ['仮田花子']);
  assert.deepEqual(p.findLeaks({ t: '生徒1と（非公開）' }, state), []);
});

test('サーバー側でもメール・電話・指導者名の項目を伏せる（二重の防御）', () => {
  const out = scrubContacts({ schoolName: 'X', a: ['mail a@b.jp', 'tel 03-1234-5678'], img: 'data:image/png;base64,0312345678' });
  assert.equal(JSON.stringify(out), JSON.stringify({ a: ['mail （メール非公開）', 'tel （電話番号非公開）'], img: 'data:image/png;base64,0312345678' }));
});

test('AIへの送信は ai.js の送信ガードを通る1か所だけ', () => {
  const files = fs.readdirSync(new URL('../src', import.meta.url), { recursive: true }).filter((f) => /\.(js|jsx)$/.test(f));
  const callers = files.filter((f) => /['"`]\/api\/ai['"`]/.test(fs.readFileSync(new URL('../src/' + f, import.meta.url), 'utf8')));
  assert.deepEqual(callers.map((f) => f.replace(/\\/g, '/')), ['lib/ai.js']);
  const ai = fs.readFileSync(new URL('../src/lib/ai.js', import.meta.url), 'utf8');
  assert.match(ai, /const g = guardPayload\(payload, getState\(\), extraNames\);\s*\n\s*if \(g\.leaks\.length\) throw/);
  assert.match(ai, /sendAi\(task, g\.safe/);
});

test('共有リンク・ライブラリ公開用：実名を仮名に置き換え、所属は伏せる（共有先では戻らない）', () => {
  p._resetAliases();
  const safe = p.anonymizeForSharing({ plan: { generatedContent: { support: '仮田花子へ個別に声かけ（指導太郎）' } }, evaluation: { overallAssessment: '翔と試験次郎が活躍' } }, state);
  const out = sent(safe);
  for (const n of ALL) assert.ok(!out.includes(n), n);
  assert.match(out, /生徒\d+へ個別に声かけ（（非公開））/);
});

test('サーバーのライブラリ公開でも所属の項目・連絡先を伏せる', async () => {
  const src = fs.readFileSync(new URL('../api/app.js', import.meta.url), 'utf8');
  assert.match(src, /const plan = scrubContacts\(b\.plan\)/);
  assert.match(src, /summary: scrubContacts\(/);
});
