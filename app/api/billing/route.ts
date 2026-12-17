import { NextResponse } from "next/server";
import { isNativeUserAgent } from "@/lib/native";
import { randomBytes } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/server";
import { REAUTH_ERROR, publicError, verifyPassword } from "@/lib/security";
import { CLEAR_CHECKOUT, appUrl, contractLabel, billingEnabled, billingUser, nightEnabled, planAvailability, stripeMode, planPriceId, sameOrigin, stripeClient, syncSubscription, verifiedSchoolTaxRate } from "@/lib/billing/server";
import { BILLING_PLANS, billingPlan } from "@/lib/billing/catalog";

export const dynamic = "force-dynamic";
export async function GET() {
  try {
    const { db, schoolId, user } = await billingUser();
    if (!billingEnabled()) return NextResponse.json({ enabled: false, nightEnabled: false });
    // ver6：前払いの期限（0019 の prepaid_until）。0019 の前の DB では列が無いので、無ければ外して読み直す
    let { data: account, error } = await db.from("billing_accounts").select("plan_id,status,quota,period_start,period_end,night,personal,prepaid_until").eq("school_id", schoolId).maybeSingle();
    if (error) ({ data: account, error } = await db.from("billing_accounts").select("plan_id,status,quota,period_start,period_end,night,personal").eq("school_id", schoolId).maybeSingle());
    if (error) throw Error("契約台帳の準備が完了していません。");
    // 0026 の列（従量課金・学校の Opus単独）。0026 の前の DB では無いので、無ければ元の列だけで読み直す
    const {data: mobile} = await db.from("billing_accounts").select("store_provider").eq("school_id",schoolId).maybeSingle();
    const period = account?.period_start || new Date(0).toISOString();
    type UsageRow = { amount: number; kind?: string; overage_yen?: number; opus_yen?: number };
    let usage: UsageRow[] | null;
    const u1 = await db.from("billing_usage").select("amount,kind,overage_yen,opus_yen").eq("school_id", schoolId).eq("period_start", period).in("status", ["reserved", "done"]);
    if (u1.error) {
      const u2 = await db.from("billing_usage").select("amount").eq("school_id", schoolId).eq("period_start", period).in("status", ["reserved", "done"]);
      if (u2.error) throw Error("利用量を確認できません。");
      usage = u2.data;
    } else usage = u1.data;
    // 0026：上限を超えた分の従量課金（管理者の設定・今月の額）と料金。0026 の前の DB では無いので、無ければ出さない
    const { data: ov } = await db.from("billing_accounts").select("overage_enabled,overage_cap_yen").eq("school_id", schoolId).maybeSingle();
    const { data: prices } = await db.rpc("billing_prices");
    const rows = usage ?? [];
    const overage = ov ? { enabled: !!ov.overage_enabled, capYen: ov.overage_cap_yen ?? 0, count: rows.filter((u) => u.kind === "overage").length,
      spentYen: rows.reduce((n, u) => n + (u.overage_yen ?? 0), 0), schoolOpusYen: rows.reduce((n, u) => n + (u.opus_yen ?? 0), 0) } : null;
    const { data: profile } = await db.from("profiles").select("role").eq("id", user.id).single();
    const { data: jobs } = await db.from("grading_jobs").select("id").eq("created_by", user.id).eq("status", "running");
    const { data: orders } = jobs?.length ? await db.from("billing_orders").select("id").in("id", jobs.map(j => j.id)).eq("status", "pending") : { data: [] };
    // コースごとに申し込めるか（理由つき）。料金ID・秘密は返さない
    const availability = Object.fromEntries(BILLING_PLANS.map((p) => [p.id, planAvailability(p)]));
    // 確認待ちの契約（0018。料金表に無い料金ID）。管理者だけに理由を返す（料金ID そのものは返さない）
    const { data: rv } = await db.from("billing_accounts").select("review_reason,review_at").eq("school_id", schoolId).maybeSingle();
    const canManage = profile?.role === "admin";
    const review = rv?.review_at ? { at: rv.review_at, reason: canManage ? rv.review_reason : null } : null;
    return NextResponse.json({ enabled: true, storeProvider: mobile?.store_provider, nightEnabled: nightEnabled(), canManage, pendingOrders: orders || [], account, planLabel: contractLabel(account?.plan_id), review,
      used: rows.filter((u) => u.kind !== "overage").length, opusAmount: rows.reduce((n, x) => n + x.amount, 0), availability, overage, prices: prices ?? null });
  } catch (e) { return NextResponse.json({ error: publicError(e, "契約情報を確認できません。時間をおいて、もう一度お試しください。", "billing") }, { status: 503 }); }
}
export async function POST(req: Request) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "別のサイトからの操作を拒否しました。" }, { status: 403 });
  // ストア用のアプリの中では、申し込み・支払いを受け付けない（lib/native.ts）
  if (isNativeUserAgent(req.headers.get("user-agent"))) return NextResponse.json({ error: "アプリでは、お申し込み・お支払いはできません。" }, { status: 403 });
  try {
    if (!billingEnabled()) throw Error("決済の設定が完了していません。");
    const { user, schoolId, db: userDb } = await billingUser(true);
    const body = await req.json();
    // 再認証（2026-10-22）：申し込み・契約の管理の前に管理者のパスワードを確かめる（「契約を再確認」は読むだけなので不要）
    if (body?.action !== "resync" && !(await verifyPassword(user.email, body?.password)))
      return NextResponse.json({ error: REAUTH_ERROR, code: "reauth" }, { status: 401 });
    // 0026：上限を超えた分の従量課金の設定（管理者・パスワードの確認のあと。DB の関数が管理者だけ・有料の月額契約だけを確かめ、監査ログに残す）
    if (body?.action === "overage") {
      const enabled = body?.enabled === true;
      const cap = Math.round(Number(body?.capYen));
      if (!Number.isFinite(cap)) throw Error("月の上限額を数字で入れてください。");
      const { data, error } = await userDb.rpc("set_overage_settings", { p_enabled: enabled, p_cap_yen: cap });
      if (error) throw Error(/[ぁ-んァ-ン一-龥]/.test(error.message) ? error.message : "従量課金の設定を保存できませんでした。");
      return NextResponse.json({ ok: true, overage: data });
    }
    const db = createAdminClient();
    let { data: account } = await db.from("billing_accounts").select("*").eq("school_id", schoolId).maybeSingle();
    if (!account) {
      const { error } = await db.from("billing_accounts").upsert({ school_id: schoolId }, { onConflict: "school_id", ignoreDuplicates: true });
      if (error) throw Error("契約情報を作成できません。");
      ({ data: account } = await db.from("billing_accounts").select("*").eq("school_id", schoolId).single());
    }
    if (account?.store_provider || Date.parse(account?.store_hold_until)>Date.now()) return NextResponse.json({error:"ストアの契約または購入手続きがあります。購入元でご確認ください。"},{status:409});
    const stripe = stripeClient();
    // 契約を再確認（管理者）：Stripe の契約を読み直して反映する。旧プランの対応表を入れたあと、確認待ちを解くのに使う。
    // 料金・契約は変えない（読むだけ）。対応が分からなければ確認待ちのまま
    if (body?.action === "resync") {
      const target = account?.review_subscription_id || account?.subscription_id;
      if (!target) throw Error("確認する契約がありません。");
      const r = await syncSubscription(target);
      return NextResponse.json({ ok: true, review: r.review });
    }
    // 確認待ちの契約がある間は、新しい申し込みを受け付けない（二重の契約を防ぐ）
    if (account?.review_subscription_id && body?.action !== "portal") throw Error("確認待ちの契約があります。管理者が「契約を再確認」するか、お問い合わせください。");
    let customer = account?.customer_id as string | null;
    if (!customer) {
      const c = await stripe.customers.create({ email: user.email }, { idempotencyKey: `school-customer-${schoolId}` });
      customer = c.id;
      const { error } = await db.from("billing_accounts").update({ customer_id: customer }).eq("school_id", schoolId);
      if (error) throw Error("支払者を保存できません。");
    }
    if (body.action === "portal") {
      const portal = await stripe.billingPortal.sessions.create({ customer, return_url: appUrl() });
      return NextResponse.json({ url: portal.url });
    }
    // 受け付けるのはプランのキーだけ（画面から送られた金額・料金ID・上限は使わない）
    const plan = billingPlan(body?.planId);
    if (!plan) throw Error("このプランは現在申し込めません。");
    const available = planAvailability(plan);
    if (!available.ok) throw Error(available.reason);
    if (plan.night) {
      const { data: worker } = await db.from("billing_worker_state").select("last_seen").eq("id", true).single();
      if (!worker?.last_seen || Date.parse(worker.last_seen) < Date.now() - 3 * 60_000) throw Error("夜間処理を確認中です。後ほどお試しください。");
    }
    if (account?.subscription_id) throw Error("既存の契約は「契約・支払い管理」で変更してください。");
    // ver6：前払いの期間中は、月額の契約を重ねて申し込まない（二重の支払いを防ぐ）
    if (account?.prepaid_until && Date.parse(account.prepaid_until) > Date.now()) throw Error(`前払いの期間中です（${new Date(account.prepaid_until).toLocaleDateString("ja-JP")} まで）。期間が終わってから月額の契約をお申し込みください。`);
    // 以前の申し込み（決済画面）が残っていれば、状態を Stripe で確かめてから続ける。
    // 以前は完了・期限切れの申し込みの印が残り続け、解約後や24時間後に申し込み直せなかった
    if (account?.checkout_session_id) {
      const old = await stripe.checkout.sessions.retrieve(account.checkout_session_id);
      if (old.status === "open" && old.url && account.checkout_plan === plan.id) return NextResponse.json({ url: old.url });
      if (old.status === "complete") {
        if (old.subscription) await syncSubscription(typeof old.subscription === "string" ? old.subscription : old.subscription.id);
        throw Error("以前のお申し込みが完了しています。画面を再読み込みして、契約状況を確認してください。");
      }
      // 別のプランの決済画面が開いたままなら閉じる（支払われないように）。期限切れならそのまま
      if (old.status === "open") await stripe.checkout.sessions.expire(old.id);
      await db.from("billing_accounts").update(CLEAR_CHECKOUT).eq("school_id", schoolId).eq("checkout_session_id", old.id);
    } else if (account?.checkout_plan && account.checkout_plan !== plan.id && account.checkout_started_at
               && Date.parse(account.checkout_started_at) < Date.now() - 3600_000) {
      // 決済画面を作る途中で止まった申し込み（1時間以上前）は外す
      await db.from("billing_accounts").update(CLEAR_CHECKOUT).eq("school_id", schoolId).is("checkout_session_id", null).eq("checkout_started_at", account.checkout_started_at);
    }
    await db.from("billing_accounts").update({ checkout_plan: plan.id, checkout_started_at: new Date().toISOString() }).eq("school_id", schoolId).is("checkout_plan", null);
    const { data: lock, error: lockError } = await db.from("billing_accounts").select("checkout_plan,checkout_started_at,checkout_session_id").eq("school_id", schoolId).single();
    if (lockError || !lock || lock.checkout_plan !== plan.id) throw Error("別のプランの申し込みが進行中です。しばらくしてから、もう一度お試しください。");
    if (lock.checkout_session_id) {
      const other = await stripe.checkout.sessions.retrieve(lock.checkout_session_id);
      if (other.status === "open" && other.url) return NextResponse.json({ url: other.url });
      throw Error("申し込みの状態を確認しています。画面を再読み込みしてください。");
    }
    const priceId = planPriceId(plan).id;
    if (!priceId) throw Error("このプランの決済設定が未完了です。");
    // Stripe の料金がアプリの料金表と一致することを確かめる（金額・円・毎月・税区分・有効・テスト/本番の別）
    const price = await stripe.prices.retrieve(priceId);
    if (price.unit_amount !== plan.amount || price.currency !== "jpy" || price.recurring?.interval !== "month" || price.recurring.interval_count !== 1
        || price.tax_behavior !== plan.taxBehavior || !price.active || price.livemode !== (stripeMode() === "live")) {
      throw Error("決済側の料金設定がアプリの料金表と一致しません。");
    }
    // 学校（税別）は、作成済みの税率で消費税を加える（無ければ止める）
    const taxRates = plan.taxBehavior === "exclusive" ? [await verifiedSchoolTaxRate(stripe)] : undefined;
    const session = await stripe.checkout.sessions.create({ mode: "subscription", customer,
      line_items: [{ price: priceId, quantity: 1, ...(taxRates ? { tax_rates: taxRates } : {}) }], success_url: `${appUrl()}/billing/return`, cancel_url: appUrl(),
      integration_identifier: `saiten_${randomBytes(8).toString("hex").slice(0,8).replace(/[0-9]/g,"a")}`,
    }, { idempotencyKey: `subscribe-${schoolId}-${plan.id}-${lock.checkout_started_at}` });
    const { error: stored } = await db.from("billing_accounts").update({ checkout_session_id: session.id }).eq("school_id", schoolId);
    if (stored) throw Error("決済画面を保存できません。もう一度お試しください。");
    return NextResponse.json({ url: session.url });
  } catch (e) { return NextResponse.json({ error: publicError(e, "決済を開始できません。時間をおいて、もう一度お試しください。", "billing") }, { status: 400 }); }
}
