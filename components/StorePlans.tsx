"use client";
import {useEffect,useState} from "react";
import {Capacitor} from "@capacitor/core";
import {NativePurchases as sdk, PURCHASE_TYPE, type Product, type Transaction} from "@capgo/native-purchases";
import {mobileProducts,type Store} from "@/lib/billing/mobile";

type State={enabled:boolean;available:boolean;owner:string;provider:Store|null};
const productType=PURCHASE_TYPE.SUBS;
const platform=()=>Capacitor.getPlatform()==="ios"?"apple":"google";
class Notice extends Error {}
async function api(action:string,values:object={}) {
  const r=await fetch("/api/billing/store",{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({action,store:platform(),...values})});
  const data=await r.json();
  if (!r.ok) throw new Notice(data.error||"契約を確認できません。");
  return data;
}
const pending=new Map<string,Promise<boolean>>();
async function verify(t:Transaction,owner:string) {
  if (!mobileProducts.some(p=>p.id===t.productIdentifier) ||
      (t.appAccountToken && t.appAccountToken.toLowerCase()!==owner)) return false;
  const reference=platform()==="apple"?t.transactionId:t.purchaseToken;
  if (!reference || (platform()==="google" && t.purchaseState && t.purchaseState!=="1")) return false;
  const key=owner+":"+reference;
  if (!pending.has(key)) pending.set(key,(async()=>{
    const r=await api("verify",{reference});
    if (!r.active) return false;
    if (platform()==="apple" && t.needsFinish!==false)
      await sdk.finishTransaction({transactionId:t.transactionId}).catch(()=>{});
    return true;
  })().finally(()=>pending.delete(key)));
  return pending.get(key)!;
}
async function recover(owner:string,manual=false) {
  if (manual) await sdk.restorePurchases();
  const {purchases}=await sdk.getPurchases({productType,onlyCurrentEntitlements:true});
  let found=false;
  for (const t of purchases) if(await verify(t,owner)) found=true;
  return found;
}
export default function StorePlans({reload}:{reload:()=>void}) {
  const [state,setState]=useState<State|null>(null);
  const [products,setProducts]=useState<Product[]>([]);
  const [choice,choose]=useState("");
  const [password,setPassword]=useState("");
  const [busy,setBusy]=useState(false);
  const [message,say]=useState("");
  const store=platform();
  const title=store==="apple"?"App Store":"Google Play";
  useEffect(()=>{
    let gone=false;
    let remove:(()=>Promise<void>)|undefined;
    async function init() {
      if (!Capacitor.isPluginAvailable("NativePurchases")) return;
      const info:State=await api("init");
      if (!info.enabled || gone) return;
      await sdk.configure({autoFinishTransactions:false});
      const listener=await sdk.addListener("transactionUpdated",async t=>{
        if (gone) return;
        try {
          if (await verify(t,info.owner) && !gone) {
            setState({...info,provider:store,available:false}); reload();
            say("購入を確認し、採点枠を反映しました。");
          }
        } catch { say("確認待ちです。購入済みの場合は「購入を復元」をお試しください。"); }
      });
      remove=()=>listener.remove();
      if(gone) {await remove();return;}
      setState(info); reload();
      if (info.provider===store) {
        const {transactions}=await sdk.getUnfinishedTransactions();
        for (const t of transactions) await verify(t,info.owner);
        return;
      }
      if (!info.available) return;
      if (await recover(info.owner)) {
        setState({...info,provider:store,available:false}); reload();return;
      }
      const result=await sdk.getProducts({productType,productIdentifiers:mobileProducts.map(p=>p.id)});
      if (!gone) setProducts(result.products);
    }
    init().catch(()=>{if(!gone) say("ストア情報を取得できません。通信とログイン状態をご確認ください。");});
    return ()=>{gone=true;void remove?.();};
  },[store,reload]);
  if (!state) return message?<p role="status">{message}</p>:null;
  const offer=(id:string)=>products.find(p=>store==="apple"?p.identifier===id:
    p.planIdentifier===id && p.identifier==="monthly" && !p.offerId);
  async function perform(action:"buy"|"restore"|"manage") {
    if (busy || !state) return;
    setBusy(true);say("");
    try {
      if(action==="manage") {await sdk.manageSubscriptions();return;}
      let ok=false;
      if(action==="restore") ok=await recover(state.owner,true);
      else {
        const item=offer(choice);
        if (!item) return;
        const lock=await api("hold",{id:choice,password});
        setPassword("");
        if (!lock.nonce || lock.owner!==state.owner) throw new Notice("アカウントを再確認してください。");
        try {
          const t=await sdk.purchaseProduct({productIdentifier:choice,productType,appAccountToken:state.owner,
            ...(store==="google"?{planIdentifier:"monthly",offerToken:item.offerToken}:{}),autoAcknowledgePurchases:false});
          ok=await verify(t,state.owner);
        } catch(e) {
          if ((e as {code?:string}).code==="USER_CANCELED" || /cancelled by user|user cancelle?d/i.test(String(e))) {
            await api("release",{nonce:lock.nonce});throw new Notice("購入をキャンセルしました。");
          }
          throw e;
        }
      }
      if(ok) {setState({...state,provider:store,available:false});choose("");reload();}
      say(ok?"有効な契約を確認し、採点枠に反映しました。":"有効な購入を確認できません。承認待ちの場合は完了後に復元してください。");
    } catch(e) {say(e instanceof Notice?e.message:"購入を確認できませんでした。購入済みの場合は再購入せず、復元してください。");}
    finally {setBusy(false);setPassword("");}
  }
  const selected=mobileProducts.find(p=>p.id===choice);
  return <section style={{marginTop:16,lineHeight:1.65,fontSize:14}}>
    <strong>{title} 月額プラン</strong>
    {state.available && <>
      <p>個人・塾向けの通常採点です。現在の所属先で採点枠を共有します。</p>
      {mobileProducts.map(p=>{
        const item=offer(p.id);
        if(!item?.priceString) return null;
        return <label key={p.id} style={{display:"block",padding:"12px 6px",borderBottom:"1px solid #98a3b8"}}>
          <input type="radio" name="monthly" disabled={busy} checked={choice===p.id} onChange={()=>choose(p.id)}/>
          {p.name}　月{p.quota}答案　{item.priceString}／月</label>;
      })}
      {!products.length && <p>現在、購入できる商品はありません。</p>}
      {selected && <>
        <p>毎月自動更新されます。次回の更新を止めるには更新日の24時間前までに{title}で解約してください。アプリやアカウントの削除では解約されません。</p>
        <label>管理者パスワード <input type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} style={{maxWidth:"100%"}}/></label>
        <button style={{display:"block",margin:"12px 0",padding:12}} disabled={busy||!password} onClick={()=>perform("buy")}>{selected.name}を月額{offer(choice)?.priceString}で申し込む</button>
      </>}
    </>}
    {state.provider && state.provider!==store && <p>別のストアの契約が有効です。購入元で管理してください。</p>}
    <p><a href="/terms">利用規約</a>　{store==="apple" && <a href="https://www.apple.com/legal/internet-services/itunes/dev/stdeula/">使用許諾契約　</a>}　<a href="/privacy">プライバシーポリシー</a></p>
    <button style={{padding:10}} disabled={busy} onClick={()=>perform("restore")}>購入を復元</button>{" "}
    <button style={{padding:10}} disabled={busy} onClick={()=>perform("manage")}>契約の管理・解約</button>
    <p role="status">{busy?"ストアに確認しています…":message}</p>
  </section>;
}
