import "server-only";
import {appleVerifier} from "./store-auth";
import { sign } from "node:crypto";
import { APP_ID, product, type Entitlement, type Store } from "./mobile";

const env = process.env;
const seconds = () => Math.floor(Date.now()/1000);
function jwt(alg: "ES256"|"RS256", key: string, claims: object, kid?: string) {
  const msg = [{ alg, typ: "JWT", kid }, claims].map(x => Buffer.from(JSON.stringify(x)).toString("base64url")).join(".");
  const sig = sign("sha256", Buffer.from(msg), { key: key.replace(/\\n/g, "\n"), dsaEncoding:"ieee-p1363" });
  return msg + "." + sig.toString("base64url");
}
async function request(url: string, token: string, body?: string) {
  return fetch(url, { method: body === undefined ? "GET" : "POST", cache:"no-store", redirect:"error",
    signal:AbortSignal.timeout(9000), headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"}, body });
}
export function ready(store: Store) {
  return !!(env.STORE_TOKEN_KEY && Buffer.from(env.STORE_TOKEN_KEY,"base64").length === 32 &&
    (store === "apple" ? env.IAP_APPLE_ROOTS_B64 && env.IAP_APPLE_APP_ID && env.IAP_APPLE_KEY_ID && env.IAP_APPLE_ISSUER && env.IAP_APPLE_PRIVATE_KEY :
      env.IAP_GOOGLE_EMAIL && env.IAP_GOOGLE_PRIVATE_KEY));
}
export function sandbox(school: string) {
  return (env.IAP_TEST_SCHOOLS || "").split(",").map(s=>s.trim()).includes(school);
}
async function apple(ref: string, test: boolean): Promise<Entitlement> {
  if (!/^\d{1,30}$/.test(ref)) throw Error("id");
  const iat = seconds();
  const token = jwt("ES256", env.IAP_APPLE_PRIVATE_KEY!, {iss:env.IAP_APPLE_ISSUER, iat, exp:iat+300, aud:"appstoreconnect-v1", bid:APP_ID}, env.IAP_APPLE_KEY_ID);
  const host = test ? "api.storekit-sandbox.apple.com" : "api.storekit.apple.com";
  const response = await request("https://"+host+"/inApps/v1/subscriptions/"+ref, token);
  if (!response.ok) throw Error("apple");
  const result = await response.json();
  const environment = test ? "Sandbox" : "Production";
  if (result.bundleId !== APP_ID || result.environment !== environment) throw Error("bundle");
  const grants: Entitlement[] = [];
  for (const group of result.data) for (const entry of group.lastTransactions) {
    const verifier=appleVerifier(test);
    const tx = await verifier.verifyAndDecodeTransaction(entry.signedTransactionInfo);
    if (!tx.originalTransactionId || !tx.transactionId || !tx.appAccountToken || !tx.productId || !tx.purchaseDate || tx.bundleId !== APP_ID || tx.environment !== environment || tx.type !== "Auto-Renewable Subscription" ||
        tx.originalTransactionId !== entry.originalTransactionId || ![1,2,3,4,5].includes(entry.status)) continue;
    const end = entry.status === 4 ? (await verifier.verifyAndDecodeRenewalInfo(entry.signedRenewalInfo)).gracePeriodExpiresDate : tx.expiresDate;
    if (!end) throw Error("expiry");
    grants.push({store:"apple",reference:tx.originalTransactionId, owner:tx.appAccountToken?.toLowerCase(),
      id:tx.productId, order:tx.transactionId, start:tx.purchaseDate, end, test,
      active: !tx.revocationDate && !tx.isUpgraded && [1,4].includes(entry.status) && end>Date.now()});
  }
  const g = grants.find(x => x.reference===ref) ?? (grants.length===1 ? grants[0] : null);
  if (!g) throw Error("ambiguous");
  return g;
}
let cached: {token:string; until:number}|undefined;
async function googleToken() {
  const iat = seconds();
  if (cached && cached.until>iat) return cached.token;
  const aud = "https://oauth2.googleapis.com/token";
  const assertion = jwt("RS256",env.IAP_GOOGLE_PRIVATE_KEY!, {iss:env.IAP_GOOGLE_EMAIL,scope:"https://www.googleapis.com/auth/androidpublisher",aud,iat,exp:iat+1800});
  const r = await fetch(aud,{method:"POST",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(9000),
    body:new URLSearchParams({grant_type:"urn:ietf:params:oauth:grant-type:jwt-bearer",assertion})});
  if (!r.ok) throw Error("oauth");
  const data = await r.json();
  if (!data.access_token) throw Error("oauth");
  cached={token:data.access_token,until:iat+Number(data.expires_in)-90};
  return cached.token;
}
async function google(ref: string): Promise<Entitlement> {
  if (!/^[\w.~-]{10,2048}$/.test(ref)) throw Error("token");
  const token = await googleToken();
  const base = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications/"+APP_ID+"/purchases/";
  const response = await request(base+"subscriptionsv2/tokens/"+encodeURIComponent(ref),token);
  if (!response.ok) throw Error("play");
  const data = await response.json();
  const line = data.lineItems?.[0];
  if (data.lineItems?.length!==1 || !line.autoRenewingPlan || line.offerDetails?.basePlanId!=="monthly") throw Error("plan");
  const id = product(line.productId).id;
  const state = data.subscriptionState;
  const eligible = ["SUBSCRIPTION_STATE_ACTIVE","SUBSCRIPTION_STATE_CANCELED","SUBSCRIPTION_STATE_IN_GRACE_PERIOD"].includes(state);
  if (!eligible && !["SUBSCRIPTION_STATE_EXPIRED","SUBSCRIPTION_STATE_ON_HOLD","SUBSCRIPTION_STATE_PAUSED"].includes(state)) throw Error("pending");
  const end=Date.parse(line.expiryTime);
  return {store:"google", reference:ref, id, order:line.latestSuccessfulOrderId || data.latestOrderId,
    owner:data.externalAccountIdentifiers?.obfuscatedExternalAccountId, test:!!data.testPurchase,
    start:Date.parse(data.startTime),end,active:eligible && end>Date.now(),
    acknowledge: data.acknowledgementState==="ACKNOWLEDGEMENT_STATE_PENDING" ? async()=>{
      const r=await request(base+"subscriptions/"+id+"/tokens/"+encodeURIComponent(ref)+":acknowledge",token,"{}");
      if (!r.ok) throw Error("ack");
    } : undefined};
}
export function readStore(store: Store, reference: string, test: boolean) {
  return store==="apple" ? apple(reference,test) : google(reference);
}
