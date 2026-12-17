// 特定商取引法に基づく表記（有料プランを Web で申し込むときの表示）。料金は lib/subscription-plans.ts と同じ値を使う
import type { Metadata } from "next";
import { APP_INFO } from "@/lib/app-info";
import { FREE_QUOTA } from "@/lib/billing/catalog";
import { NIGHT_TEXT, OVERAGE_PERSONAL_YEN, OVERAGE_SCHOOL_YEN, PERSONAL_OPUS_SURCHARGE, SCHOOL_OPUS_SURCHARGE, coursesOf, limitLabel, priceLabel } from "@/lib/subscription-plans";
import { H2, Missing, PublicPage } from "@/components/PublicPage";
import { PAYMENT_METHODS } from "@/lib/billing/prepaid";

export const metadata: Metadata = { title: `特定商取引法に基づく表記｜${APP_INFO.name}` };

const yen = (n: number) => `${n.toLocaleString("ja-JP")}円`;

export default function TokushohoPage() {
  const row = (label: string, body: React.ReactNode) => (
    <tr><th scope="row" style={{ textAlign: "left", verticalAlign: "top", padding: "8px 12px 8px 0", whiteSpace: "nowrap" }}>{label}</th><td style={{ padding: "8px 0" }}>{body}</td></tr>
  );
  return (
    <PublicPage title="特定商取引法に基づく表記">
      <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 14, lineHeight: 1.8 }}>
        <tbody>
          {row("販売事業者", APP_INFO.provider || <Missing what="提供者名" />)}
          {row("運営責任者", APP_INFO.provider || <Missing what="提供者名" />)}
          {row("所在地・電話番号", "請求があった場合には、遅滞なく開示します（下のメールアドレスにご連絡ください）。")}
          {row("お問い合わせ", APP_INFO.supportEmail ? <a href={`mailto:${APP_INFO.supportEmail}`}>{APP_INFO.supportEmail}</a> : <Missing what="問い合わせ先" />)}
          {row("サービス", `${APP_INFO.name}（答案の写真の AI 採点・赤ペン・返却のサービス）`)}
          {row("販売価格", <>
            <div>無料プラン：0円（月{FREE_QUOTA}答案まで・3モデル併用で採点）</div>
            <div>App Store（日本）の通常採点・月額料金（税込）：ミニ1,650円、ライト2,700円、スタンダード3,800円、プロ12,100円。各プランの上限は同名の個人・塾の通常採点と共通です。</div>
            <div>アプリ内での料金は国・地域と購入元によって異なります。購入前にストアの表示をご確認ください。</div>
            <div style={{ marginTop: 10 }}><strong>Web 版の料金</strong></div>
            {(["personal", "school"] as const).map((aud) => (["通常採点", "夜間採点"] as const).map((kind, i) => (
              <div key={aud + kind} style={{ marginTop: 6 }}>
                <div>{aud === "personal" ? "個人・塾プラン" : "学校プラン"}（{kind}）</div>
                <ul style={{ margin: "2px 0" }}>
                  {coursesOf(aud, i === 1).map((x) => <li key={x.key}>{x.name}：{priceLabel(x)}・{limitLabel(x)}</li>)}
                </ul>
              </div>
            )))}
            <div>個人・塾プランの「Opus 単独」の採点：1回につき {yen(PERSONAL_OPUS_SURCHARGE)}（税込）</div>
            <div>学校プランの「Opus 単独」の採点：1回（1枚）につき {yen(SCHOOL_OPUS_SURCHARGE)}（税別）</div>
            <div>月の上限を超えた分（管理者が従量課金を有効にした月額契約だけ）：1回につき 個人・塾 {yen(OVERAGE_PERSONAL_YEN)}（税込）／学校 {yen(OVERAGE_SCHOOL_YEN)}（税別）。管理者が決めた月の上限額を超えて請求しません。</div>
            <div>学校プランの消費税：お支払いのときに、税別の月額に消費税（10%）を加えて請求します。</div>
            <div>1回（学校は1枚）＝生徒1人分の答案（2ページ・20問まで）の採点1回です（再採点も1回）。</div>
          </>)}
          {row("商品代金以外の必要料金", "インターネットの接続・通信の料金はお客様のご負担です。")}
          {row("お支払い方法", `月額（自動更新）：${PAYMENT_METHODS.monthly}（決済サービス Stripe）。前払い（1・3・6・12か月分）：${PAYMENT_METHODS.prepaid}、および${PAYMENT_METHODS.crypto}。以上は Web でのお支払いです。アプリ内の個人・塾向け通常月額契約は、App Store または Google Play の購入画面に表示された金額・方法で決済します。`)}
          {row("お支払いの時期", "月額料金は申し込みのときに初回を、以後は契約期間ごとの更新日に自動でお支払いいただきます。前払いは申し込みのときに、選んだ月数分をまとめてお支払いいただきます（コンビニ払い・銀行振込は表示された期限までに）。個人・塾プランの「Opus 単独」の追加料金は、その採点を申し込むときにお支払いいただきます。学校プランの「Opus 単独」の追加料金と、上限を超えた分の従量課金は、採点が終わった分を翌月の請求に加えてお支払いいただきます。")}
          {row("提供の時期", `お支払いの確認後、すぐに使えます。${NIGHT_TEXT}（終わる時刻はお約束できません）`)}
          {row("解約・返金", <>
            <div>アプリ内の契約は購入元のストアで解約・返金を申請してください。Web 契約の解約は「契約・支払い管理」からいつでもでき、その契約期間の終わりまで使えます。次の更新から請求されません。</div>
            <div>デジタルのサービスのため、支払い済みの月額料金は、法令で必要な場合を除き、日割りで返金しません。</div>
            <div>「Opus 単独」の採点に失敗したときは、その追加料金を返金します（学校プランは請求しません）。採点に失敗した回は、月の回数・従量課金に数えません。</div>
          </>)}
          {row("動作環境", "最新の Safari・Chrome・Edge（パソコン・タブレット・スマートフォン）")}
        </tbody>
      </table>
    </PublicPage>
  );
}
