import {test} from "node:test";
import assert from "node:assert/strict";
import {mobileProducts,validateGrant,type Entitlement} from "../../lib/billing/mobile";
import {readStore} from "../../lib/billing/store-api";
import {generateKeyPairSync} from "node:crypto";
import {authorizeGoogle} from "../../lib/billing/store-auth";

const grant:Entitlement={store:"apple",owner:"test-owner",reference:"123",order:"1",test:false,
  id:mobileProducts[0].id,start:10,end:30,active:true};
test("ストア対象は個人・塾の通常4コースだけ",()=>{
  assert.deepEqual(mobileProducts.map(x=>x.quota),[100,200,300,1000]);
  for (const p of mobileProducts) assert.equal(validateGrant({...grant,id:p.id},grant.owner,false,20).plan,p.plan);
});
test("異なる所属・試験購入・期限切れ・未登録商品を拒否",()=>{
  for(const v of [{owner:"another"},{test:true},{end:19},{start:25},{id:"school-mini"},{order:""},{end:NaN}])
    assert.throws(()=>validateGrant({...grant,...v},grant.owner,false,20));
});
test("不正形式の取引番号、認証のないPushを拒否",async()=>{
  await assert.rejects(readStore("apple","not-a-transaction",false));
  await assert.rejects(readStore("google","../",false));
  await assert.rejects(authorizeGoogle(new Request("https://localhost/")));
});
test("Google Play の解約後の有効期間、保留、期限切れ、購入承認を代役で検証",async t=>{
  const {privateKey}=generateKeyPairSync("rsa",{modulusLength:2048});
  process.env.IAP_GOOGLE_PRIVATE_KEY=privateKey.export({format:"pem",type:"pkcs8"}).toString();
  process.env.IAP_GOOGLE_EMAIL="test@example.invalid";
  let state="CANCELED",acks=0;
  t.mock.method(globalThis,"fetch",async(url:string)=>{
    if(url.includes("oauth2.googleapis.com")) return Response.json({access_token:"fake",expires_in:1800});
    if(url.endsWith(":acknowledge")) {acks++;return new Response(null,{status:204});}
    return Response.json({subscriptionState:"SUBSCRIPTION_STATE_"+state,startTime:new Date(Date.now()-60000).toISOString(),
      acknowledgementState:"ACKNOWLEDGEMENT_STATE_PENDING",externalAccountIdentifiers:{obfuscatedExternalAccountId:grant.owner},
      lineItems:[{productId:grant.id,offerDetails:{basePlanId:"monthly"},autoRenewingPlan:{autoRenewEnabled:false},
        latestSuccessfulOrderId:"test-1",expiryTime:new Date(Date.now()+60000).toISOString()}]});
  });
  const read=()=>readStore("google","token.mock.12345",false);
  const g=await read();assert.equal(g.active,true);
  assert.equal(validateGrant(g,grant.owner,false).quota,100);
  assert.equal(acks,0);await g.acknowledge?.();assert.equal(acks,1);
  for(state of ["ACTIVE","IN_GRACE_PERIOD"]) assert.equal((await read()).active,true);
  for(state of ["EXPIRED","ON_HOLD","PAUSED"]) assert.equal((await read()).active,false);
  state="PENDING";await assert.rejects(read());
});
