/**
 * Supabase sign-in for AUTH_MODE=supabase (production). Loaded only in that mode, so local dev
 * never downloads supabase-js. The API verifies every access token itself (signature, expiry,
 * issuer, audience, role) — nothing here is trusted by the server.
 *
 * Sign-in is passwordless: the learner asks for an email, then either types the one-time code from
 * it or opens its link on this device (PKCE: the link only works in the browser that asked).
 */
import type { Session, SupabaseClient } from "@supabase/supabase-js";

import { ApiError, type AuthProvider } from "./api";

export interface SupabaseConfig {
  supabase_url: string;
  supabase_anon_key: string;
}

export const STORAGE_KEY = "adt.supabase.v1";

let client: SupabaseClient | null = null;
let clientKey = "";

export async function getSupabase(config: SupabaseConfig): Promise<SupabaseClient> {
  const key = `${config.supabase_url}|${config.supabase_anon_key}`;
  if (client && clientKey === key) return client;
  const { createClient } = await import("@supabase/supabase-js");
  client = createClient(config.supabase_url, config.supabase_anon_key, {
    auth: {
      flowType: "pkce",
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      storageKey: STORAGE_KEY,
    },
  });
  clientKey = key;
  return client;
}

let pendingNotice: string | null = null;

/** A one-off message for the sign-in screen (e.g. after deleting the account). */
export function takeNotice(): string | null {
  const n = pendingNotice;
  pendingNotice = null;
  return n;
}

/** Token provider for api.ts backed by the signed-in Supabase session. */
export function supabaseProvider(sb: SupabaseClient): AuthProvider {
  const signedOut = () => new ApiError(401, "unauthenticated", "Sign in to continue.");
  return {
    kind: "supabase",
    async token() {
      const { data } = await sb.auth.getSession();
      if (!data.session) throw signedOut();
      return data.session.access_token;
    },
    async renew() {
      // The API refused the token (expired, revoked or rotated keys): refresh once. If that
      // fails, the session is over: sign out locally so the sign-in screen appears.
      const { data, error } = await sb.auth.refreshSession();
      if (error || !data.session) {
        await sb.auth.signOut({ scope: "local" }).catch(() => {});
        return null;
      }
      return data.session.access_token;
    },
    async afterAccountDeleted() {
      pendingNotice = "Everything in your studio was deleted, and you were signed out.";
      await sb.auth.signOut({ scope: "local" }).catch(() => {});
    },
  };
}

export type SignInError =
  | "invalid_email"
  | "rate_limited"
  | "wrong_code"
  | "network"
  | "signups_closed"
  | "unknown";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validEmail(email: string): boolean {
  return EMAIL_RE.test(email.trim()) && email.trim().length <= 254;
}

/** Map Supabase Auth errors (status + code/message) to what we tell the learner. */
export function classifyAuthError(err: { status?: number; code?: string; message?: string; name?: string } | null): SignInError {
  if (!err) return "unknown";
  const code = (err.code ?? "").toLowerCase();
  const msg = (err.message ?? "").toLowerCase();
  if (err.name === "AuthRetryableFetchError" || (err.status === 0 && !code)) return "network";
  if (err.status === 429 || code.includes("rate_limit") || msg.includes("rate limit")) return "rate_limited";
  if (code === "otp_expired" || code === "invalid_credentials" || msg.includes("expired") || msg.includes("invalid"))
    return "wrong_code";
  if (code === "signup_disabled" || code === "otp_disabled" || msg.includes("signups not allowed")) return "signups_closed";
  if (code === "email_address_invalid" || msg.includes("email address")) return "invalid_email";
  return "unknown";
}

export const SIGN_IN_MESSAGES: Record<SignInError, string> = {
  invalid_email: "That email address doesn't look right.",
  rate_limited: "Too many sign-in emails just now. Wait a minute, then try again.",
  wrong_code: "That code is wrong or has expired. Check the latest email, or ask for a new code.",
  network: "We couldn't reach the sign-in service. Check your connection and try again.",
  signups_closed: "New accounts aren't open on this studio yet.",
  unknown: "Sign-in didn't work. Try again in a moment.",
};

/** Remove the PKCE `code` / error parameters a sign-in link adds, keeping everything else. */
export function cleanAuthParams(href: string): string | null {
  const url = new URL(href);
  const keys = ["code", "error", "error_code", "error_description"];
  if (!keys.some((k) => url.searchParams.has(k)) && !url.hash.includes("error")) return null;
  for (const k of keys) url.searchParams.delete(k);
  if (url.hash.includes("error")) url.hash = "";
  return url.pathname + (url.search ? url.search : "") + url.hash;
}

/** A sign-in link that came back with an error (expired, opened in another browser, …). */
export function linkErrorFrom(href: string): string | null {
  const url = new URL(href);
  const hash = new URLSearchParams(url.hash.replace(/^#/, ""));
  const desc = url.searchParams.get("error_description") ?? hash.get("error_description");
  const code = url.searchParams.get("error_code") ?? hash.get("error_code");
  if (!desc && !code) return null;
  if ((code ?? "").includes("expired") || (desc ?? "").toLowerCase().includes("expired"))
    return "That sign-in link has expired. Ask for a new one below.";
  return "That sign-in link didn't work. Ask for a new one below.";
}

export type { Session };
