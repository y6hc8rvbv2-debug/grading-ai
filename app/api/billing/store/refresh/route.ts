import {authorizeGoogle,appleVerifier} from "@/lib/billing/store-auth";
import {APP_ID} from "@/lib/billing/mobile";
import {createAdminClient} from "@/lib/supabase/server";
import {bearerMatches} from "@/lib/security";
import {hashReceipt,refresh} from "@/lib/billing/store";
export const maxDuration=300;
export const dynamic="force-dynamic";
export async function GET(req:Request) {
  if (!process.env.CRON_SECRET || !bearerMatches(req,process.env.CRON_SECRET)) return new Response(null,{status:403});
  const db=createAdminClient();
  const {data,error}=await db.from("store_bindings").select("*").not("sealed","is",null)
    .or("retry_until.is.null,retry_until.gt."+new Date().toISOString()).order("checked_at").limit(100);
  if (error) return new Response(null,{status:503});
  let failed=0;
  for(let i=0;i<data.length;i+=8) {
    const results=await Promise.allSettled(data.slice(i,i+8).map(row=>refresh(row)));
    failed+=results.filter(x=>x.status==="rejected").length;
  }
  return Response.json({checked:data.length,failed},{status:failed?503:200});
}
// Notifications are hints only. Re-read a previously verified receipt from the store.
// Neither a notification nor its contents can grant a plan or choose a school.
export async function POST(req:Request) {
  try {
    const body=await req.json();
    const decode=(s:string)=>JSON.parse(Buffer.from(s,"base64url").toString());
    const apple=typeof body.signedPayload==="string";
    let ref:string;
    if (apple) {
      const test=decode(body.signedPayload.split(".")[1]).data?.environment==="Sandbox";
      const verifier=appleVerifier(test);
      const event=await verifier.verifyAndDecodeNotification(body.signedPayload);
      if (event.notificationType==="TEST") return new Response(null,{status:204});
      if (!event.data?.signedTransactionInfo) return new Response(null,{status:204});
      ref=(await verifier.verifyAndDecodeTransaction(event.data.signedTransactionInfo)).originalTransactionId||"";
    } else {
      await authorizeGoogle(req);
      const event=decode(body.message.data);
      if (event.packageName!==APP_ID) throw Error();
      if (!event.subscriptionNotification && !event.voidedPurchaseNotification) return new Response(null,{status:204});
      ref=(event.subscriptionNotification||event.voidedPurchaseNotification).purchaseToken;
    }
    if (typeof ref!=="string" || !ref || ref.length>2048) throw Error();
    const {data,error}=await createAdminClient().from("store_bindings").select("*").eq("receipt_hash",hashReceipt(apple?"apple":"google",ref)).maybeSingle();
    if (error) return new Response(null,{status:503});
    if (data) {
      try { await refresh(data); } catch { return new Response(null,{status:503}); }
    }
    return new Response(null,{status:204});
  } catch { return new Response(null,{status:400}); }
}
