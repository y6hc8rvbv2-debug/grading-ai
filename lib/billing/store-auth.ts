import "server-only";
import {Environment,SignedDataVerifier} from "@apple/app-store-server-library";
import {createRemoteJWKSet,jwtVerify} from "jose";
import {APP_ID} from "./mobile";
const googleKeys=createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));
export async function authorizeGoogle(req:Request) {
  const email=process.env.IAP_PUSH_EMAIL, audience=process.env.IAP_PUSH_AUDIENCE;
  if (!email || !audience) throw Error("config");
  const token=req.headers.get("authorization")?.match(/^Bearer (\S+)$/)?.[1];
  if (!token) throw Error("bearer");
  const {payload}=await jwtVerify(token,googleKeys,{algorithms:["RS256"],audience,issuer:["https://accounts.google.com","accounts.google.com"],requiredClaims:["exp","iat"]});
  if (payload.email!==email || payload.email_verified!==true) throw Error("principal");
}
const verifiers=new Map<boolean,SignedDataVerifier>();
export function appleVerifier(test:boolean) {
  if(!verifiers.has(test)) {
    const roots=(process.env.IAP_APPLE_ROOTS_B64||"").split(",").filter(Boolean).map(c=>Buffer.from(c,"base64"));
    const id=Number(process.env.IAP_APPLE_APP_ID);
    if(!roots.length || (!test && !(Number.isSafeInteger(id)&&id>0))) throw Error("apple config");
    verifiers.set(test,new SignedDataVerifier(roots,true,test?Environment.SANDBOX:Environment.PRODUCTION,APP_ID,test?undefined:id));
  }
  return verifiers.get(test)!;
}
