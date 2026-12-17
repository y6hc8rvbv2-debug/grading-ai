// ストア用のアプリ（Capacitor。capacitor.config.ts）の中で開かれているか。
// アプリ内はストア決済専用。Web の外部決済は表示しない。
export const NATIVE_UA_MARK = "TestSaitenApp/";

/** サーバー側：要求の User-Agent がアプリのものか */
export function isNativeUserAgent(ua: string | null | undefined): boolean {
  return !!ua && ua.includes(NATIVE_UA_MARK);
}

/** ブラウザ側：アプリの中で動いているか（Capacitor の橋渡し、または User-Agent の印） */
export function isNativeApp(): boolean {
  if (typeof window === "undefined") return false;
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  if (cap?.isNativePlatform?.()) return true;
  return isNativeUserAgent(navigator.userAgent);
}
