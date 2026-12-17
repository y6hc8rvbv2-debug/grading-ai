import {randomUUID} from "node:crypto";
import {NextResponse} from "next/server";
import {billingEnabled,billingUser,sameOrigin} from "@/lib/billing/server";
import {createAdminClient} from "@/lib/supabase/server";
import {verifyPassword} from "@/lib/security";
import {isNativeUserAgent} from "@/lib/native";
import {ready,sandbox} from "@/lib/billing/store-api";
import {refresh} from "@/lib/billing/store";
import {product} from "@/lib/billing/mobile";

const reply=(body:object,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"no-store"}});
export async function POST(req:Request) {
  if (!sameOrigin(req) || !isNativeUserAgent(req.headers.get("user-agent"))) return reply({},403);
  try {
    const {schoolId:s,user}=await billingUser(true);
    const {action,store,id,password,reference,nonce}=await req.json();
    if ((store!=="apple" && store!=="google") || !billingEnabled() || !ready(store)) return reply({enabled:false});
    const db=createAdminClient();
    const cfg=await db.rpc("billing_is_enabled");
    if (cfg.data!==true) return reply({enabled:false});
    if (action==="init") {
      for (const table of ["billing_accounts","store_bindings"]) {
        const {error}=await db.from(table).upsert({school_id:s},{onConflict:"school_id",ignoreDuplicates:true});
        if (error) throw Error();
      }
    }
    const {data:b,error}=await db.from("store_bindings").select("*").eq("school_id",s).single();
    if (!b || error) throw Error();
    if (action==="verify") {
      if (typeof reference!=="string" || !reference || reference.length>2048) return reply({},400);
      return reply({active:await refresh(b,store,reference)});
    }
    if (action==="release" && typeof nonce==="string") {
      const r=await db.rpc("store_apply",{s,op:"release",provider_in:store,nonce});
      if (r.error) throw Error();
      return reply({ok:true});
    }
    const selling=(process.env.STORE_SALES==="live" && process.env.VERCEL_ENV==="production") || (process.env.STORE_SALES==="test" && sandbox(s));
    if (action==="init") {
      if (b.sealed && Date.parse(b.checked_at)<Date.now()-300000 && (!b.retry_until || Date.parse(b.retry_until)>Date.now()))
        await refresh(b).catch(()=>false);
      const {data:a}=await db.from("billing_accounts").select("status,store_provider,subscription_id,checkout_plan,review_subscription_id,prepaid_until").eq("school_id",s).single();
      if (!a) throw Error();
      return reply({enabled:true,owner:b.owner_token,provider:a.store_provider,
        available:selling && a.status==="free" && !a.subscription_id && !a.checkout_plan && !a.review_subscription_id && !(Date.parse(a.prepaid_until)>Date.now())});
    }
    if (action!=="hold" || !selling) return reply({},403);
    product(id);
    if (!await verifyPassword(user.email,password)) return reply({error:"管理者パスワードを確認してください。"},401);
    const lock=randomUUID();
    const r=await db.rpc("store_apply",{s,op:"hold",provider_in:store,nonce:lock});
    if (r.error) return reply({error:"別の契約または手続きがあります。購入を復元するか、時間をおいてください。"},409);
    return reply({nonce:lock,owner:b.owner_token});
  } catch { return reply({error:"ストアでの契約を確認できません。購入済みの場合は再購入せず、復元してください。"},503); }
}
