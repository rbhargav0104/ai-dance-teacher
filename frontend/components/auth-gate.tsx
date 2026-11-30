"use client";

import { useEffect, useRef, useState } from "react";

import { setAuthProvider } from "@/lib/api";
import type { HealthResponse } from "@/lib/types";

import { useStudioStatus } from "./studio-status";

type SupabaseModule = typeof import("@/lib/supabase-auth");
type Client = Awaited<ReturnType<SupabaseModule["getSupabase"]>>;

type Account =
  | { kind: "pending" }
  | { kind: "failed" }
  | { kind: "signed-out"; sb: Client; mod: SupabaseModule; linkError: string | null; notice: string | null }
  | { kind: "signed-in"; sb: Client; email: string | null };

interface Mode {
  key: string;
  auth: "local" | "supabase" | "unreachable";
  config: { supabase_url: string; supabase_anon_key: string } | null;
}

function modeFrom(health: HealthResponse): Mode {
  const config = health.auth ?? null;
  return {
    key: `${health.auth_mode}|${config ? `${config.supabase_url}|${config.supabase_anon_key}` : ""}`,
    auth: health.auth_mode === "supabase" ? "supabase" : "local",
    config,
  };
}

/**
 * Decides how this browser authenticates, from the server's /api/health:
 * - local mode: anonymous dev sessions (unchanged), children render straight away;
 * - supabase mode: nothing under /studio renders (so no API call is made) until the learner is
 *   signed in; signing out or a session that can't be renewed returns to the sign-in screen.
 */
export function AuthGate({ children }: { children: React.ReactNode }) {
  const { result } = useStudioStatus();

  // The decided mode only changes when the server reports a different one. Health polls every
  // 15 s, and an unreachable server doesn't tell us its mode, so it never flips a decided gate.
  const [mode, setMode] = useState<Mode | null>(null);
  const reported = result.kind === "ok" ? modeFrom(result.health) : null;
  if (reported && reported.key !== mode?.key) setMode(reported);
  else if (!reported && !mode && result.kind === "unreachable") setMode({ key: "unreachable", auth: "unreachable", config: null });

  const [account, setAccount] = useState<{ key: string; state: Account }>({ key: "", state: { kind: "pending" } });

  useEffect(() => {
    if (!mode) return;
    if (mode.auth !== "supabase" || !mode.config) {
      setAuthProvider(null);
      return;
    }
    const config = mode.config;
    const key = mode.key;
    let cancelled = false;
    let unsubscribe: (() => void) | null = null;
    (async () => {
      const mod = await import("@/lib/supabase-auth");
      const hadCode = new URL(window.location.href).searchParams.has("code");
      const linkError = mod.linkErrorFrom(window.location.href);
      const sb = await mod.getSupabase(config);
      const { data } = await sb.auth.getSession(); // waits for a sign-in link's code exchange
      if (cancelled) return;
      const cleaned = mod.cleanAuthParams(window.location.href);
      if (cleaned) window.history.replaceState(window.history.state, "", cleaned);

      // Either way the provider is Supabase's: a stray call fails as "sign in", never as a local session.
      setAuthProvider(mod.supabaseProvider(sb));
      const show = (session: { user: { email?: string | null } } | null, error: string | null) => {
        setAccount({
          key,
          state: session
            ? { kind: "signed-in", sb, email: session.user.email ?? null }
            : { kind: "signed-out", sb, mod, linkError: error, notice: mod.takeNotice() },
        });
      };
      show(
        data.session,
        linkError ??
          (hadCode && !data.session
            ? "That sign-in link only works in the browser where you asked for it. Type the code from the email instead, or ask for a new link here."
            : null),
      );
      const sub = sb.auth.onAuthStateChange((event, session) => {
        if (cancelled) return;
        if (event === "SIGNED_OUT") show(null, null);
        else if (event === "SIGNED_IN" && session) show(session, null);
      });
      unsubscribe = () => sub.data.subscription.unsubscribe();
    })().catch(() => {
      if (!cancelled) setAccount({ key, state: { kind: "failed" } });
    });
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [mode]);

  const gate: Account | { kind: "open" } | { kind: "misconfigured" } =
    mode === null
      ? { kind: "pending" }
      : mode.auth !== "supabase"
        ? { kind: "open" } // local mode, or a server we can't reach (pages show OFFLINE themselves)
        : !mode.config
          ? { kind: "misconfigured" }
          : account.key === mode.key
            ? account.state
            : { kind: "pending" };

  if (gate.kind === "pending") {
    return (
      <div className="mx-auto w-full max-w-7xl px-4 py-10 sm:px-8 sm:py-14" aria-busy aria-label="Loading the studio">
        <div className="h-72 animate-pulse rounded-3xl border border-line bg-raised/50" />
      </div>
    );
  }
  if (gate.kind === "misconfigured") {
    return (
      <AuthFrame eyebrow="Sign-in unavailable" title="This studio can't sign you in yet">
        <p className="text-muted">
          The server is set to use accounts, but its sign-in service isn&apos;t configured. Nothing is lost —
          try again later.
        </p>
      </AuthFrame>
    );
  }
  if (gate.kind === "failed") {
    return (
      <AuthFrame eyebrow="Sign-in unavailable" title="Sign-in didn't load">
        <p className="text-muted">We couldn&apos;t load the sign-in service. Check your connection and try again.</p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="mt-5 rounded-full bg-ink px-5 py-2.5 text-sm font-semibold text-studio"
        >
          Try again
        </button>
      </AuthFrame>
    );
  }
  if (gate.kind === "signed-out") {
    return <SignIn key={gate.notice ?? ""} sb={gate.sb} mod={gate.mod} initialError={gate.linkError} notice={gate.notice} />;
  }
  if (gate.kind === "signed-in") {
    return (
      <>
        <AccountBar email={gate.email} onSignOut={() => void gate.sb.auth.signOut({ scope: "local" })} />
        {children}
      </>
    );
  }
  return <>{children}</>;
}

function AccountBar({ email, onSignOut }: { email: string | null; onSignOut: () => void }) {
  return (
    <div className="border-b border-line/60 bg-raised/40">
      <div className="mx-auto flex max-w-7xl items-center justify-end gap-3 px-4 py-2 text-xs sm:px-8">
        <span className="min-w-0 truncate text-muted" data-testid="account-email">
          {email ?? "Signed in"}
        </span>
        <button
          type="button"
          onClick={onSignOut}
          className="shrink-0 rounded-full border border-line px-3 py-1 font-mono uppercase tracking-[0.14em] text-ink hover:border-lime"
        >
          Sign out
        </button>
      </div>
    </div>
  );
}

function AuthFrame({ eyebrow, title, children }: { eyebrow: string; title: string; children: React.ReactNode }) {
  return (
    <div className="mx-auto grid w-full max-w-7xl gap-10 px-4 py-12 sm:px-8 sm:py-20 lg:grid-cols-[1.1fr_1fr] lg:items-center">
      <div>
        <p className="font-mono text-[11px] uppercase tracking-[0.22em] text-lime">{eyebrow}</p>
        <h1 className="mt-4 font-display text-4xl font-bold leading-[1.02] tracking-tight sm:text-6xl">{title}</h1>
        <p className="mt-5 max-w-md text-lg leading-relaxed text-muted">
          Your dances, attempts and scores are private to your account. No passwords — we email you a one-time
          code.
        </p>
      </div>
      <div className="relative overflow-hidden rounded-3xl border border-line bg-raised/70 p-6 sm:p-8">
        <span className="absolute inset-x-0 top-0 h-1 bg-lime" aria-hidden />
        {children}
      </div>
    </div>
  );
}

const RESEND_SECONDS = 60;

function SignIn({
  sb,
  mod,
  initialError,
  notice,
}: {
  sb: Client;
  mod: SupabaseModule;
  initialError: string | null;
  notice: string | null;
}) {
  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(initialError);
  const [wait, setWait] = useState(0);
  const codeRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (wait <= 0) return;
    const id = window.setTimeout(() => setWait((w) => w - 1), 1000);
    return () => window.clearTimeout(id);
  }, [wait]);

  useEffect(() => {
    if (step === "code") codeRef.current?.focus();
  }, [step]);

  const send = async () => {
    const address = email.trim();
    if (!mod.validEmail(address)) {
      setError(mod.SIGN_IN_MESSAGES.invalid_email);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const redirect = window.location.origin + window.location.pathname + window.location.search;
      const { error: err } = await sb.auth.signInWithOtp({
        email: address,
        options: { shouldCreateUser: true, emailRedirectTo: redirect },
      });
      if (err) {
        setError(mod.SIGN_IN_MESSAGES[mod.classifyAuthError(err)]);
        return;
      }
      setStep("code");
      setCode("");
      setWait(RESEND_SECONDS);
    } catch {
      setError(mod.SIGN_IN_MESSAGES.network);
    } finally {
      setBusy(false);
    }
  };

  const verify = async () => {
    const token = code.replace(/\s+/g, "");
    if (!/^\d{6,10}$/.test(token)) {
      setError("Enter the code from the email (numbers only).");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { error: err } = await sb.auth.verifyOtp({ email: email.trim(), token, type: "email" });
      if (err) setError(mod.SIGN_IN_MESSAGES[mod.classifyAuthError(err)]);
      // success: onAuthStateChange(SIGNED_IN) opens the studio
    } catch {
      setError(mod.SIGN_IN_MESSAGES.network);
    } finally {
      setBusy(false);
    }
  };

  const input =
    "mt-2 h-12 w-full rounded-xl border border-line bg-studio px-4 text-base text-ink placeholder:text-muted/60 focus:border-lime focus:outline-none";
  const primary =
    "mt-5 inline-flex h-12 w-full items-center justify-center rounded-full bg-lime px-6 font-display text-sm font-semibold uppercase tracking-[0.12em] text-studio transition-opacity disabled:opacity-50";

  return (
    <AuthFrame eyebrow="Private studio" title={step === "email" ? "Sign in to dance" : "Check your email"}>
      {step === "email" ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
          noValidate
        >
          <label htmlFor="signin-email" className="text-sm font-medium text-ink">
            Email
          </label>
          <input
            id="signin-email"
            type="email"
            inputMode="email"
            autoComplete="email"
            placeholder="you@example.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={input}
            aria-invalid={error === mod.SIGN_IN_MESSAGES.invalid_email}
            aria-describedby={error ? "signin-error" : undefined}
          />
          <button type="submit" disabled={busy} className={primary}>
            {busy ? "Sending…" : "Email me a sign-in code"}
          </button>
          <p className="mt-4 text-xs leading-relaxed text-muted">
            New here? The same email creates your private studio.
          </p>
        </form>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void verify();
          }}
          noValidate
        >
          <p className="text-sm leading-relaxed text-muted">
            We sent a code to <span className="text-ink">{email.trim()}</span>. Type it here, or open the link in the
            email on this device.
          </p>
          <label htmlFor="signin-code" className="mt-5 block text-sm font-medium text-ink">
            Code
          </label>
          <input
            id="signin-code"
            ref={codeRef}
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]*"
            maxLength={10}
            placeholder="123456"
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/[^\d\s]/g, ""))}
            className={`${input} font-mono text-xl tracking-[0.4em]`}
            aria-describedby={error ? "signin-error" : undefined}
          />
          <button type="submit" disabled={busy} className={primary}>
            {busy ? "Checking…" : "Sign in"}
          </button>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-xs">
            <button
              type="button"
              onClick={() => {
                setStep("email");
                setError(null);
              }}
              className="text-muted underline-offset-4 hover:text-ink hover:underline"
            >
              Use a different email
            </button>
            <button
              type="button"
              disabled={busy || wait > 0}
              onClick={() => void send()}
              className="text-muted underline-offset-4 hover:text-ink hover:underline disabled:no-underline disabled:opacity-60"
            >
              {wait > 0 ? `Send a new code in ${wait}s` : "Send a new code"}
            </button>
          </div>
        </form>
      )}
      {notice && !error && step === "email" && (
        <p role="status" className="mt-4 rounded-xl border border-lime/40 bg-lime/10 px-4 py-3 text-sm text-ink">
          {notice}
        </p>
      )}
      {error && (
        <p id="signin-error" role="alert" className="mt-4 rounded-xl border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-ink">
          {error}
        </p>
      )}
    </AuthFrame>
  );
}
