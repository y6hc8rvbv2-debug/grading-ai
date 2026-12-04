// ストア申請エージェント：Google Play（Android）専用の部分
import { PLAY_CATEGORY, PLAY_TRACKS, sig } from './common.js';

export const ANDROID_SECRETS = ['PLAY_SERVICE_ACCOUNT_JSON_BASE64', 'ANDROID_KEYSTORE_BASE64', 'ANDROID_KEYSTORE_PASSWORD', 'ANDROID_KEY_ALIAS'];

export const ANDROID_REQUIRED = ['fastlane/metadata/android/ja-JP/title.txt', 'fastlane/metadata/android/ja-JP/short_description.txt',
  'fastlane/metadata/android/ja-JP/full_description.txt', 'fastlane/metadata/android/ja-JP/changelogs/default.txt',
  'scripts/prepare-android.sh', '.github/workflows/googleplay.yml', 'docs/manual-steps-android.md'];

export function androidPermissions(analysis) {
  const s = sig(analysis);
  const perms = [];
  if (s.camera) perms.push('android.permission.CAMERA');
  if (s.microphone) perms.push('android.permission.RECORD_AUDIO', 'android.permission.MODIFY_AUDIO_SETTINGS');
  if (s.location) perms.push('android.permission.ACCESS_COARSE_LOCATION', 'android.permission.ACCESS_FINE_LOCATION');
  return perms;
}

// 審査で止まりそうな点（Google Play 固有）
export function androidChecks(analysis, opts, add) {
  const s = sig(analysis);
  add('auto', 'icon', 'アイコン（512×512）とフィーチャーグラフィック（1024×500）を自動作成します', 'ストア掲載に必須の画像です。サイトのアイコンから作り、無ければ頭文字で作ります。');
  add('auto', 'screenshots', 'スマホ用スクリーンショットを自動撮影します', '1080×1920 で2〜3枚撮影して登録します（Google Play は最低2枚必要）。');
  add('auto', 'targetsdk', '最新の Android（API 36）向けに自動設定します', '古い設定のままだと新規アプリは受け付けてもらえません。');
  const perms = androidPermissions(analysis);
  if (perms.length) add('auto', 'permissions', 'カメラ・マイク等の権限を自動で追加します', perms.map((p) => p.split('.').pop()).join(' / '));
  add('warn', 'firstupload', '最初の1回だけ、アプリ本体（AAB）を Play Console に手動でアップロードします', 'Google の仕組み上、新しいアプリの初回だけはAPIで登録できません。ファイルは自動で作られ、setup.sh がダウンロードします。');
  add('warn', 'testers', '新しく作った個人の開発者アカウントは、本番公開の前に「12人で14日間のテスト」が必要です', 'まずは「内部テスト」か「クローズドテスト」で配信し、条件を満たしてから本番に切り替えてください。法人アカウントは対象外です。');
  if (s.login) add('warn', 'demo', 'ログインがあるため、審査用のログイン情報の登録が必要です', 'Play Console の「アプリのアクセス権」に入力します（手順書に記載）。');
  if (s.signup && !s.accountDeletion) add('warn', 'deletion', 'アカウント削除の方法（アプリ内とWebページ）が必要です', '会員登録があるアプリは、アプリ内と、アプリ外のWebページの両方で削除を依頼できる必要があります（データ削除ポリシー）。');
  if (s.payments) add('warn', 'billing', '有料機能の販売は Google Play の課金が必要な場合があります', 'デジタルの機能・コンテンツをアプリ内で売る場合は Google Play 請求サービスが必須です（お支払いポリシー）。');
  if (s.ai || s.chat) add('warn', 'ugc', 'AI・チャット機能には「不適切な内容を報告する」機能が必要です', '生成AIアプリのポリシー。アプリ内から問題のある出力を報告できるようにしてください。');
  if (s.ads || s.analytics || s.login) add('warn', 'datasafety', '「データ セーフティ」で収集データを申告してください', '回答例は docs/manual-steps-android.md に自動記入済みです。');
  if (/小学|子ども|子供|キッズ|kids|children/i.test([analysis && analysis.page && analysis.page.title, analysis && analysis.page && analysis.page.textSample].join(' '))) {
    add('warn', 'families', '子ども向けアプリは「ファミリー ポリシー」の追加要件があります', '対象年齢に13歳未満を含めると、広告・データ収集に厳しい条件がつきます。');
  }
  add('warn', 'wrapper', 'Webサイトをそのまま包んだだけのアプリは却下されることがあります', 'スパムと最低限の機能に関するポリシー。オフライン画面は自動で追加済みです。アプリならではの機能があると通りやすくなります。');
}

// Google Play 用のファイル
export function androidFiles(analysis, o, files, forPlay) {
  const md = 'fastlane/metadata/android/ja-JP/';
  files[md + 'title.txt'] = forPlay(o.appName) + '\n';
  files[md + 'short_description.txt'] = forPlay(o.shortDescription || '') + '\n';
  files[md + 'full_description.txt'] = forPlay(o.description) + '\n';
  files[md + 'changelogs/default.txt'] = 'はじめてのリリースです。\n';
  files['scripts/prepare-android.sh'] = buildPrepareAndroid();
  files['.github/workflows/googleplay.yml'] = buildAndroidWorkflow();
  files['docs/manual-steps-android.md'] = buildManualStepsAndroid(analysis, o);
}

export function androidFastlane() {
  return `platform :android do
  desc "AAB を Google Play にアップロードし、ストア掲載情報・画像を登録して配信する"
  lane :release do
    require "base64"
    json = Base64.decode64(ENV.fetch("PLAY_SERVICE_ACCOUNT_JSON_BASE64"))
    track = ENV["PLAY_TRACK"].to_s.empty? || ENV["PLAY_TRACK"] == "config" ? CFG["playTrack"] : ENV["PLAY_TRACK"]
    aab = File.join(ROOT, "android/app/build/outputs/bundle/release/app-release.aab")

    begin
      validate_play_store_json_key(json_key_data: json)
    rescue => e
      UI.user_error!("Google Play のサービスアカウント鍵が使えません。docs/manual-steps-android.md の『準備』を確認してください: #{e.message}")
    end

    common = {
      package_name: CFG["bundleId"],
      json_key_data: json,
      track: track,
      aab: aab,
      metadata_path: File.join(ROOT, "fastlane/metadata/android"),
      skip_upload_apk: true
    }

    begin
      upload_to_play_store(**common, release_status: "completed")
      output("play_ready", "true")
      summary("## ✅ Google Play の「#{track}」トラックに配信しました（v#{CFG["version"]}）\\n#{track == "production" ? "審査結果は Google からメールで届きます。" : "テスターの端末に配信されます。"}")
    rescue => e
      msg = e.message.to_s
      if msg =~ /draft app/i
        upload_to_play_store(**common, release_status: "draft")
        output("play_ready", "true")
        summary("## ✅ 下書きとして登録しました\\nまだ一度も公開していないアプリのため、Play Console の『公開の概要』で「審査に送信」を押してください（初回のみ）。")
      elsif msg =~ /not found|applicationNotFound|No application was found|Package not found|not been uploaded/i
        output("play_ready", "false")
        summary(File.read(File.join(ROOT, "docs/manual-steps-android.md")))
        UI.important("Google Play Console にまだアプリがありません。docs/manual-steps-android.md の手順（初回のみ）を行ってから、もう一度実行してください。")
      else
        raise e
      end
    end
  end
end
`;
}

export function buildPrepareAndroid() {
  return `#!/usr/bin/env bash
# Android プロジェクトを自動で作る（Ubuntu の GitHub Actions 上で実行）
set -euo pipefail
cd "$(dirname "$0")/.."

npm install --no-audit --no-fund

if [ ! -d android ]; then
  npx cap add android
fi

node scripts/fetch-icon.mjs android
npx @capacitor/assets generate --android
npx cap sync android

GRADLE=android/app/build.gradle
# versionCode は毎回必ず増える必要がある：実行番号×10＋再実行回数
VC=$(( \${GITHUB_RUN_NUMBER:-0} * 10 + \${GITHUB_RUN_ATTEMPT:-1} ))
VN="$(node -p "require('./app.config.json').version")"
sed -i -E "s/versionCode [0-9]+/versionCode $VC/; s/versionName \\"[^\\"]*\\"/versionName \\"$VN\\"/" "$GRADLE"

# Google Play が求める最新の Android 向けに設定（古いと新規アプリを受け付けてもらえない）
sed -i -E "s/(compileSdkVersion|targetSdkVersion) = [0-9]+/\\1 = 36/" android/variables.gradle

# カメラ・マイク等の権限（サイトが使っている場合のみ）
node -e '
const fs = require("fs");
const p = "android/app/src/main/AndroidManifest.xml";
let x = fs.readFileSync(p, "utf8");
for (const perm of require("./app.config.json").androidPermissions || []) {
  if (!x.includes(perm)) x = x.replace("</manifest>", "    <uses-permission android:name=\\"" + perm + "\\" />\\n</manifest>");
}
fs.writeFileSync(p, x);
'

echo "Android プロジェクトの準備ができました（versionCode $VC / versionName $VN）"
`;
}

export function buildAndroidWorkflow() {
  const env = ANDROID_SECRETS.map((n) => `      ${n}: \${{ secrets.${n} }}`).join('\n');
  return `# Google Play への申請を全自動で行うパイプライン
# main に push するか、Actions 画面の「Run workflow」で動きます。
name: Google Play 申請

on:
  workflow_dispatch:
    inputs:
      track:
        description: "配信先（config = app.config.json の設定どおり）"
        type: choice
        options: [config, internal, alpha, production]
        default: config
  push:
    branches: [main]
    paths: ["app.config.json", "fastlane/**", "www/**", "capacitor.config.json"]

concurrency:
  group: googleplay
  cancel-in-progress: false

permissions:
  contents: read

jobs:
  release:
    name: ビルドして Google Play に配信
    runs-on: ubuntu-latest
    timeout-minutes: 60
    env:
${env}
      PLAY_TRACK: \${{ inputs.track }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - uses: actions/setup-java@v4
        with:
          distribution: temurin
          java-version: "21"
      - uses: ruby/setup-ruby@v1
        with:
          ruby-version: "3.3"
          bundler-cache: true
      - name: 申請前チェック
        run: node scripts/preflight.mjs android
      - name: 日本語フォント（画像・スクリーンショット用）
        run: sudo apt-get update -qq && sudo apt-get install -y -qq fonts-noto-cjk
      - name: Android プロジェクトを作成
        run: bash scripts/prepare-android.sh
      - name: スクリーンショットを自動撮影
        run: |
          npx playwright install --with-deps chromium
          node scripts/screenshots.mjs android
      - name: 署名つきでビルド（AAB）
        run: |
          echo "$ANDROID_KEYSTORE_BASE64" | base64 --decode > "$RUNNER_TEMP/upload.p12"
          cd android
          ./gradlew bundleRelease --no-daemon \\
            -Pandroid.injected.signing.store.file="$RUNNER_TEMP/upload.p12" \\
            -Pandroid.injected.signing.store.password="$ANDROID_KEYSTORE_PASSWORD" \\
            -Pandroid.injected.signing.key.alias="$ANDROID_KEY_ALIAS" \\
            -Pandroid.injected.signing.key.password="$ANDROID_KEYSTORE_PASSWORD"
      - name: AAB を保存（初回の手動アップロード用）
        uses: actions/upload-artifact@v4
        with:
          name: app-release-aab
          path: android/app/build/outputs/bundle/release/app-release.aab
          retention-days: 30
      - name: Google Play へアップロード・掲載情報登録・配信
        id: play
        run: bundle exec fastlane android release
      - name: 一時ファイルの削除
        if: always()
        run: rm -f "$RUNNER_TEMP/upload.p12"
`;
}

export function buildManualStepsAndroid(analysis, o) {
  const s = sig(analysis);
  const data = [];
  if (s.login || s.signup) data.push('- **個人情報 › メールアドレス**：収集する / 目的「アカウント管理」「アプリの機能」/ 任意か必須かは実態に合わせる', '- **個人情報 › ユーザーID**：収集する / 目的「アカウント管理」');
  if (s.analytics) data.push('- **アプリのアクティビティ › アプリの操作**：収集する / 目的「分析」', '- **アプリの情報とパフォーマンス › クラッシュログ・診断**：収集する / 目的「分析」');
  if (s.ads) data.push('- **デバイスまたはその他の ID**：収集する / 目的「広告またはマーケティング」');
  if (s.photos || s.camera) data.push('- **写真と動画 › 写真**：収集する / 目的「アプリの機能」');
  if (s.ai || s.chat) data.push('- **メッセージ › その他のアプリ内メッセージ**（AIへの入力・チャット）：収集する / 目的「アプリの機能」');
  const dataText = data.length
    ? '「ユーザーデータを収集または共有しますか」→ **はい** / 「転送時に暗号化」→ **はい**。次を選択：\n' + data.join('\n')
    : '「ユーザーデータを収集または共有しますか」→ **いいえ**（サーバーに利用者データを保存していない場合）';
  const trackLabel = (PLAY_TRACKS.find(([id]) => id === o.playTrack) || PLAY_TRACKS[0])[1];

  return `# 【Google Play】初回だけの手作業（約20分）

> Google の仕組み上、次の作業だけは API で自動化できません。**回答はすべて下に書いてあるので、そのまま選ぶだけです。**
> 完了したら setup.sh の画面で Enter を押すか、GitHub の Actions 画面で「Google Play 申請」→「Run workflow」を押してください。

## 準備（setup.sh の前に1回）：APIキー（サービスアカウント）を作る
1. [Google Cloud Console](https://console.cloud.google.com/) でプロジェクトを作成（名前は自由）
2. 「APIとサービス」→「ライブラリ」→ **Google Play Android Developer API** を「有効にする」
3. 「IAMと管理」→「サービスアカウント」→「作成」（名前例：play-upload）→ 役割は付けずに完了
4. 作ったサービスアカウント →「鍵」→「鍵を追加」→「JSON」→ ダウンロード（setup.sh で場所を聞かれます）
5. [Play Console](https://play.google.com/console) →「ユーザーと権限」→「新しいユーザーを招待」→ サービスアカウントのメールアドレスを入力 →
   アプリの権限で **「リリースの管理」「ストアの掲載情報の管理」** を許可 → 招待

## 1. アプリを作成
Play Console →「アプリを作成」

| 項目 | 入力する値 |
|---|---|
| アプリ名 | ${o.appName} |
| デフォルトの言語 | 日本語 – ja-JP |
| アプリ / ゲーム | アプリ |
| 無料 / 有料 | 無料 |
| 申告 | 2つのチェック（ポリシー・米国輸出法）に同意 |

## 2. アプリのコンテンツ（左メニュー「ポリシー」→「アプリのコンテンツ」）
- **プライバシー ポリシー**：${o.privacyUrl || '（あなたのプライバシーポリシーのURL）'}
- **広告**：${s.ads ? 'はい、広告が含まれています' : 'いいえ、広告は含まれていません'}
- **アプリのアクセス権**：${s.login ? '「一部の機能が制限されている」→ 審査用のIDとパスワードと、ログイン手順を入力' : 'すべての機能が制限なく利用できる'}
- **コンテンツのレーティング**：カテゴリ「その他すべてのアプリ」→ 暴力・性的表現・言葉・薬物・ギャンブル：すべて **いいえ** /
  ユーザー同士のやり取り・コンテンツ共有：${s.chat ? '**はい**' : '**いいえ**'} / 位置情報の共有：${s.location ? '**はい**' : '**いいえ**'} / デジタル商品の購入：${s.payments ? '**はい**' : '**いいえ**'}
- **ターゲット ユーザー**：**18歳以上**（子ども向けでない場合。13歳未満を含めると追加の条件があります）
- **データ セーフティ**：${dataText}
- **政府・金融・健康などの申告**：該当なし
${s.signup ? '- **アカウントの削除**：アプリ内の削除方法と、削除を依頼できるWebページのURLを入力\n' : ''}
## 3. ストアの設定
「ストアの設定」→ アプリのカテゴリ：**${PLAY_CATEGORY[o.category] || 'ツール'}** / 連絡先メールアドレス：サポート用のアドレス

## 4. 最初のアプリ本体（AAB）をアップロード（初回のみ）
1. setup.sh が \`build/app-release.aab\` をダウンロード済みです（GitHub の Actions 画面 → 実行結果 →「app-release-aab」からも取得可）
2. Play Console →「テスト」→「内部テスト」→「新しいリリースを作成」
3. 「Google Play アプリ署名」は **既定のまま続行**（鍵は Google が安全に保管します）
4. \`app-release.aab\` をアップロード → リリース名はそのまま →「次へ」→「保存して公開」
5. 「テスター」タブで自分のメールアドレスを登録

---
✅ ここまで終われば、次回からは **ビルド → 掲載情報・画像の登録 → 配信（今の設定：${trackLabel}）** まで全自動です。

> 💡 2023年11月以降に作った**個人**の開発者アカウントは、本番公開の前に「12人以上のテスターで14日間のクローズドテスト」が必要です。
> 条件を満たしたら Play Console で本番へのアクセスを申請し、app.config.json の \`playTrack\` を \`production\` に変えて push してください。
`;
}
