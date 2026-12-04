// ストア申請エージェント：App Store（iOS）専用の部分
import { LIMITS, cut, isHttps, sig } from './common.js';

export const IOS_SECRETS = ['ASC_KEY_ID', 'ASC_ISSUER_ID', 'ASC_KEY_P8_BASE64', 'APPLE_TEAM_ID'];
export const REVIEW_SECRETS = ['REVIEW_FIRST_NAME', 'REVIEW_LAST_NAME', 'REVIEW_PHONE', 'REVIEW_EMAIL', 'DEMO_USER', 'DEMO_PASSWORD'];

// 審査で止まりそうな点（App Store 固有）
export function iosChecks(analysis, opts, add) {
  const p = (analysis && analysis.page) || {};
  const s = sig(analysis);
  const mf = analysis && analysis.manifest;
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
}

// App Store 用のファイル
export function iosFiles(analysis, o, files, forIos) {
  const md = 'fastlane/metadata/ios/';
  files[md + 'copyright.txt'] = o.copyright + '\n';
  files[md + 'primary_category.txt'] = o.category + '\n';
  files[md + 'ja/name.txt'] = forIos(o.appName) + '\n';
  files[md + 'ja/subtitle.txt'] = forIos(o.subtitle || '') + '\n';
  files[md + 'ja/description.txt'] = forIos(o.description) + '\n';
  files[md + 'ja/keywords.txt'] = forIos(o.keywords || '') + '\n';
  files[md + 'ja/promotional_text.txt'] = forIos(o.promo || '') + '\n';
  files[md + 'ja/privacy_url.txt'] = (o.privacyUrl || '') + '\n';
  files[md + 'ja/support_url.txt'] = (o.supportUrl || o.url) + '\n';
  files[md + 'ja/marketing_url.txt'] = (o.marketingUrl || '') + '\n';
  files['fastlane/review_notes.txt'] = buildReviewNotes(analysis, o) + '\n';
  files['scripts/prepare-ios.sh'] = buildPrepareIos();
  files['.github/workflows/appstore.yml'] = buildIosWorkflow();
  files['docs/manual-steps-ios.md'] = buildManualStepsIos(analysis, o);
}

export const IOS_REQUIRED = ['fastlane/metadata/ios/ja/name.txt', 'fastlane/metadata/ios/ja/description.txt', 'fastlane/metadata/ios/ja/privacy_url.txt',
  'scripts/prepare-ios.sh', '.github/workflows/appstore.yml', 'docs/manual-steps-ios.md'];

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

export function iosFastlane() {
  return `platform :ios do
  def asc_key
    app_store_connect_api_key(
      key_id: ENV.fetch("ASC_KEY_ID"),
      issuer_id: ENV.fetch("ASC_ISSUER_ID"),
      key_content: ENV.fetch("ASC_KEY_P8_BASE64"),
      is_key_content_base64: true,
      in_house: false
    )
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
      summary(File.read(File.join(ROOT, "docs/manual-steps-ios.md")))
      UI.important("App Store Connect にまだアプリがありません。docs/manual-steps-ios.md の手順（初回のみ・約10分）を行ってから、もう一度実行してください。")
    end
  end

  desc "ビルド → TestFlight へアップロード → メタデータ・スクショ登録 → 審査へ提出"
  lane :release do
    key = asc_key
    team = ENV.fetch("APPLE_TEAM_ID")
    key_path = ENV.fetch("ASC_KEY_PATH")
    build_number = ENV["GITHUB_RUN_NUMBER"] ? "#{ENV["GITHUB_RUN_NUMBER"]}.#{ENV.fetch("GITHUB_RUN_ATTEMPT", "1")}" : Time.now.strftime("%y%m%d%H%M")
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
      metadata_path: File.join(ROOT, "fastlane/metadata/ios"),
      screenshots_path: File.join(ROOT, "fastlane/screenshots/ios"),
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

export function buildPrepareIos() {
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

export function buildIosWorkflow() {
  const env = [...IOS_SECRETS, ...REVIEW_SECRETS].map((n) => `      ${n}: \${{ secrets.${n} }}`).join('\n');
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
        run: node scripts/preflight.mjs ios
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
          node scripts/screenshots.mjs ios
      - name: ビルド → アップロード → 審査提出
        run: bundle exec fastlane ios release
      - name: 一時ファイルの削除
        if: always()
        run: rm -f "$RUNNER_TEMP/AuthKey.p8"
`;
}

export function buildManualStepsIos(analysis, o) {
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

  return `# 【App Store】初回だけの手作業（約10分・4項目）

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

