// 2026-11-13 に足したセキュリティの仕組み（13 AI の脆弱性の点検）の単体テスト。15 海外からのアクセスの遮断は 2026-12-12 ユーザーの指示で削除
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { extractFindings, cleanFinding, toSarif } from "../../scripts/security/ai-sarif.mjs";

test("13：AI の点検結果は、形を確かめてから Code scanning の形（SARIF）にする", () => {
  const exec = [{ type: "assistant" }, { type: "result", structured_output: { findings: [
    { file: "proxy.ts", line: 10, severity: "high", category: "Auth Bypass", title: "例", description: "説明", recommendation: "直し方" },
    { file: "../etc/passwd", line: 1, severity: "high", category: "x", title: "外のファイル" },
    { file: "no/such/file.ts", line: 1, severity: "high", category: "x", title: "無いファイル" },
    { file: "proxy.ts", line: 1, severity: "urgent", category: "x", title: "知らない重さ" },
  ] } }];
  const found = extractFindings(exec);
  assert.equal(found.length, 4);
  const clean = found.map((f: unknown) => cleanFinding(f)).filter(Boolean);
  assert.equal(clean.length, 1);
  assert.equal(clean[0].category, "auth-bypass");
  const sarif = toSarif(clean);
  assert.equal(sarif.version, "2.1.0");
  assert.equal(sarif.runs[0].results[0].level, "error");
  assert.equal(sarif.runs[0].results[0].locations[0].physicalLocation.artifactLocation.uri, "proxy.ts");
  assert.equal(extractFindings([{ type: "assistant" }]), null);
  assert.deepEqual(toSarif([]).runs[0].results, []);
});

test("13：AI の点検の workflow は、結果をログに出さず、鍵が無ければ飛ばす", () => {
  const y = readFileSync(".github/workflows/security-ai.yml", "utf8");
  assert.match(y, /show_full_output: "false"/);
  assert.match(y, /uses: anthropics\/claude-code-action\/base-action@/);
  assert.match(y, /--restricted/);
  assert.match(y, /--tools "Read,Glob,Grep"/);
  assert.doesNotMatch(y, /display_report:|github_token:/); // Base Action にはレポート機能や GitHub トークンを渡さない
  assert.match(y, /upload-sarif/);
  assert.match(y, /HAS_KEY == 'true'/);
  assert.doesNotMatch(y, /pull_request_target/);
  assert.doesNotMatch(y, /structured_output \}\}/); // 結果を env・ログに展開しない
});

test("15：海外からのアクセスの遮断は使わない（2026-12-12 ユーザーの指示で削除）", () => {
  const src = readFileSync("proxy.ts", "utf8");
  assert.doesNotMatch(src, /x-vercel-ip-country|geoDecision|x-geo-check/);
});
