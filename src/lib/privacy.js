// AIへの送信ガード（すべてのAI呼び出しが必ずここを通る）
// どの画面・どの機能から送っても、次を自動で行う：
//  1. 端末に保存されている児童生徒名（名簿・ノート・観察・特別支援の記録）を「生徒N」の仮名に置き換える
//  2. 指導者名・学校名を伏せる
//  3. メールアドレス・電話番号を伏せる
//  4. 送信直前に、実名が1つでも残っていないか検査し、残っていたら送信を中止する
//  5. AIの返答に含まれる仮名を、端末の中でだけ実名に戻す
// 仮名の対応表はこの画面を開いている間だけメモリに置き、保存も送信もしない。

// 名前 → 仮名 の対応表（ページを開いている間は固定。どの機能でも同じ名前は同じ仮名になる）
const toAlias = new Map();
const toName = new Map();
const ALIAS_RE = /生徒\d+(?!\d)/g;

export function aliasOf(name) {
  const n = String(name || '').trim();
  if (!n) return n;
  if (!toAlias.has(n)) {
    const a = `生徒${toAlias.size + 1}`;
    toAlias.set(n, a);
    toName.set(a, n);
  }
  return toAlias.get(n);
}

// 仮名そのもの（「生徒3」など）や短すぎる語は名前として扱わない
const isName = (n) => typeof n === 'string' && n.trim().length >= 1 && !/^生徒\d+$/.test(n.trim());

// 端末に保存されている、児童生徒の名前をすべて集める
export function knownStudentNames(state, extra = []) {
  const s = state || {};
  const names = [
    ...(s.roster || []).map((r) => r && r.name),
    ...(s.notes || []).map((n) => n && n.studentName),
    ...(s.specialNeeds || []).map((x) => x && x.studentName),
    ...(s.behaviors || []).flatMap((b) => (b && Array.isArray(b.students) ? b.students : [])),
    ...extra,
    ...toAlias.keys(), // この画面で一度でも仮名にした名前（未保存の入力も含む）
  ];
  const out = [];
  for (const raw of names) {
    if (!isName(raw)) continue;
    const n = raw.trim();
    out.push(n);
    // 「山田 太郎」のように空白を含む名前は、姓・名・空白なしの形でも隠す
    const parts = n.split(/[\s　]+/).filter((p) => p.length >= 2);
    if (parts.length > 1) { out.push(parts.join('')); parts.forEach((p) => out.push(p)); }
  }
  return [...new Set(out)];
}

// 指導者名・学校名（AIには送らない）
export function knownOrgNames(state) {
  const s = state || {};
  const vals = [
    ...(s.plans || []).flatMap((p) => [p && p.instructorName, p && p.schoolName]),
    s.profile && s.profile.name, s.profile && s.profile.displayName, s.profile && s.profile.schoolName,
  ];
  return [...new Set(vals.filter((v) => typeof v === 'string' && v.trim().length >= 2).map((v) => v.trim()))];
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONE_RE = /(?<!\d)(?:\+81[-\s]?|0)\d{1,4}[-\s(]?\d{1,4}[-\s)]?\d{3,4}(?!\d)/g;

// 文章の中の名前を置き換える（長い名前から先に。「山田太郎」を「山田」より先に処理する）
// いったん目印に置き換えてから仮名にするので、1文字の名前でも「生徒3」などの仮名を壊さない
const isBinary = (t) => /^data:[\w.+-]+\/[\w.+-]+;base64,/.test(t); // 写真などの画像データは文章ではないので触らない

function hideText(text, students, orgs) {
  if (typeof text !== 'string' || !text || isBinary(text)) return text;
  // すでに入っている仮名は目印で保護する
  const kept = [];
  let t = text.replace(ALIAS_RE, (a) => { kept.push(a); return `\u0001${kept.length - 1}\u0001`; });
  const marks = [];
  const mark = (v) => { marks.push(v); return `\u0002${marks.length - 1}\u0002`; };
  for (const n of [...students].sort((a, b) => b.length - a.length)) if (t.includes(n)) t = t.split(n).join(mark(aliasOf(n)));
  for (const o of [...orgs].sort((a, b) => b.length - a.length)) if (t.includes(o)) t = t.split(o).join(mark('（非公開）'));
  t = t.replace(EMAIL_RE, '（メール非公開）').replace(PHONE_RE, '（電話番号非公開）');
  return t.replace(/\u0002(\d+)\u0002/g, (_, i) => marks[+i]).replace(/\u0001(\d+)\u0001/g, (_, i) => kept[+i]);
}

// 送らない項目（キー名で判定）
const DROP_KEYS = new Set(['instructorName', 'schoolName', 'accessCode', 'deviceKey', 'email', 'phone', 'address']);

function mapDeep(v, fn) {
  if (typeof v === 'string') return fn(v);
  if (Array.isArray(v)) return v.map((x) => mapDeep(x, fn));
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v)) if (!DROP_KEYS.has(k)) out[k] = mapDeep(x, fn);
    return out;
  }
  return v;
}

function collectStrings(v, out = []) {
  if (typeof v === 'string') { if (!isBinary(v)) out.push(v); } else if (Array.isArray(v)) v.forEach((x) => collectStrings(x, out));
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => collectStrings(x, out));
  return out;
}

// 仮名 → 実名（端末の中で、AIの返答を表示・保存する時だけ使う）
export function restoreText(text) {
  if (typeof text !== 'string') return text;
  return text.replace(ALIAS_RE, (a) => toName.get(a) || a);
}
export const restoreDeep = (v) => (typeof v === 'string' ? restoreText(v) : Array.isArray(v) ? v.map(restoreDeep) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, restoreDeep(x)])) : v);

// 送信前の最終検査：実名・指導者名・学校名・メールが残っていないか（仮名と伏せ字は除いて調べる）
export function findLeaks(payload, state) {
  const text = collectStrings(payload).join('\n').replace(ALIAS_RE, '').replace(/（(非公開|メール非公開|電話番号非公開)）/g, '');
  const leaks = [];
  for (const n of [...knownStudentNames(state), ...knownOrgNames(state)]) if (text.includes(n)) leaks.push(n);
  EMAIL_RE.lastIndex = 0;
  if (EMAIL_RE.test(text)) leaks.push('メールアドレス');
  EMAIL_RE.lastIndex = 0;
  return leaks;
}

// AIに送る直前に必ず呼ぶ。safe を送り、返答は restoreDeep で戻す
export function guardPayload(payload, state, extraNames = []) {
  const students = knownStudentNames(state, extraNames);
  const orgs = knownOrgNames(state);
  const safe = mapDeep(payload, (t) => hideText(t, students, orgs));
  const leaks = findLeaks(safe, { ...state, roster: [...((state && state.roster) || []), ...extraNames.map((name) => ({ name }))] });
  return { safe, leaks, restoreDeep, restoreText };
}

// 共有リンク・ライブラリ公開用：実名を仮名に置き換えた「戻さない」版を作る。隠しきれなければ例外
// （共有先には対応表が無いので、仮名から実名に戻ることはない）
export function anonymizeForSharing(obj, state) {
  const g = guardPayload(obj, state);
  if (g.leaks.length) throw new Error('個人情報を守るため、共有を中止しました。仮名に置き換えられない名前や連絡先が含まれています。');
  return g.safe;
}

// テスト用：対応表を空にする
export function _resetAliases() { toAlias.clear(); toName.clear(); }
