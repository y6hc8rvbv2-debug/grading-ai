// サーバー側の個人情報の伏せ字（二重の防御）
// 端末側の送信ガード（src/lib/privacy.js）をすり抜けたメールアドレス・電話番号・所属の項目があっても、
// AIに渡す前・共有ライブラリに保存する前に必ず伏せる。画像データ（data:...;base64,）は触らない。
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONE_RE = /(?<!\d)(?:\+81[-\s]?|0)\d{1,4}[-\s(]?\d{1,4}[-\s)]?\d{3,4}(?!\d)/g;
const DROP = new Set(['instructorName', 'schoolName', 'schoolEnvironment', 'studentCharacteristics', 'specialNeedsInfo', 'email', 'phone', 'address', 'accessCode', 'deviceKey']);

export function scrubContacts(v) {
  if (typeof v === 'string') return /^data:[\w.+-]+\/[\w.+-]+;base64,/.test(v) ? v : v.replace(EMAIL_RE, '（メール非公開）').replace(PHONE_RE, '（電話番号非公開）');
  if (Array.isArray(v)) return v.map(scrubContacts);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([k]) => !DROP.has(k)).map(([k, x]) => [k, scrubContacts(x)]));
  return v;
}
