import { coursesOf } from "@/lib/subscription-plans";

export const APP_ID = "jp.testgrade.app";
export type Store = "apple" | "google";
export const mobileProducts = coursesOf("personal", false).map(c => ({
  id: APP_ID + ".personal." + c.tier, plan: c.key, name: c.name, quota: c.limit,
}));
export function product(id: unknown) {
  const p = mobileProducts.find(x => x.id === id);
  if (!p) throw Error("product");
  return p;
}
export type Entitlement = {
  store: Store; reference: string; owner: string; id: string; order: string;
  start: number; end: number; active: boolean; test: boolean; acknowledge?: () => Promise<void>;
};
export function validateGrant(g: Entitlement, owner: string, test: boolean, now = Date.now()) {
  if (!owner || g.owner !== owner || g.test !== test || !g.order || !g.reference ||
      !Number.isFinite(g.start) || !Number.isFinite(g.end) || g.start <= 0 || g.start > now ||
      (g.active && (g.end <= now || g.end <= g.start))) throw Error("invalid");
  return product(g.id);
}
