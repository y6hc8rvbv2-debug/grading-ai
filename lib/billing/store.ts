import "server-only";
import {createCipheriv, createDecipheriv, randomBytes, createHash} from "node:crypto";
import {createAdminClient} from "@/lib/supabase/server";
import {readStore, ready, sandbox} from "./store-api";
import {validateGrant, type Store} from "./mobile";

type Binding = { school_id:string; owner_token:string; provider:Store|null; sealed:string|null };
const key = () => Buffer.from(process.env.STORE_TOKEN_KEY!, "base64");
export const hashReceipt = (store:Store,ref:string) => createHash("sha256").update(store+":"+ref).digest("hex");
function seal(ref:string, school:string) {
  const iv=randomBytes(12), c=createCipheriv("aes-256-gcm",key(),iv);
  c.setAAD(Buffer.from(school));
  return Buffer.concat([iv,c.update(ref,"utf8"),c.final(),c.getAuthTag()]).toString("base64");
}
function open(value:string,school:string) {
  const b=Buffer.from(value,"base64"), c=createDecipheriv("aes-256-gcm",key(),b.subarray(0,12));
  c.setAAD(Buffer.from(school));
  c.setAuthTag(b.subarray(-16));
  return Buffer.concat([c.update(b.subarray(12,-16)),c.final()]).toString();
}
export async function refresh(row: Binding, store=row.provider, supplied?:string) {
  if (!store || !ready(store)) throw Error("disabled");
  const s=row.school_id;
  const ref=supplied ?? open(row.sealed!,s);
  const observed=new Date().toISOString();
  const g=await readStore(store,ref,sandbox(s));
  const p=validateGrant(g,row.owner_token,sandbox(s));
  const {data,error}=await createAdminClient().rpc("store_apply",{
    s,op:"sync",provider_in:store,nonce:null,receipt:hashReceipt(store,g.reference),
    cipher:seal(g.reference,s),order_in:g.order,plan:p.plan,starts:new Date(g.start).toISOString(),
    ends:new Date(g.end).toISOString(),live:g.active,observed,
  });
  if (error) throw Error("conflict");
  if (data===true && g.acknowledge) await g.acknowledge();
  return data===true;
}
