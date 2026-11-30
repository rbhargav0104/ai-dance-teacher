import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { __resetSessionForTests, ApiError, getMe, setAuthProvider, type AuthProvider } from "@/lib/api";
import {
  classifyAuthError,
  cleanAuthParams,
  linkErrorFrom,
  SIGN_IN_MESSAGES,
  validEmail,
} from "@/lib/supabase-auth";

import { json } from "./fixtures";

const me = { user_id: "u", auth_provider: "supabase", created_at: "", preferences: {} };
const unauth = () => json({ error: { code: "invalid_session", message: "no" }, request_id: null }, 401);

function fakeProvider(tokens: string[], renewed: (string | null)[]): AuthProvider & { renewCalls: number } {
  const p = {
    kind: "supabase" as const,
    renewCalls: 0,
    token: async () => tokens.shift() ?? "none",
    renew: async () => {
      p.renewCalls++;
      return renewed.shift() ?? null;
    },
    afterAccountDeleted: async () => {},
  };
  return p;
}

describe("pluggable auth provider (supabase mode)", () => {
  beforeEach(() => __resetSessionForTests());
  afterEach(() => vi.unstubAllGlobals());

  it("sends the provider's token and never creates a local session", async () => {
    setAuthProvider(fakeProvider(["sb-access"], []));
    const fetchMock = vi.fn().mockResolvedValueOnce(json(me));
    vi.stubGlobal("fetch", fetchMock);
    await expect(getMe()).resolves.toEqual(me);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe("Bearer sb-access");
  });

  it("on 401 renews once (refresh token) and retries once", async () => {
    const p = fakeProvider(["old"], ["new"]);
    setAuthProvider(p);
    const fetchMock = vi.fn().mockResolvedValueOnce(unauth()).mockResolvedValueOnce(json(me));
    vi.stubGlobal("fetch", fetchMock);
    await expect(getMe()).resolves.toEqual(me);
    expect(p.renewCalls).toBe(1);
    expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe("Bearer new");
    expect(fetchMock.mock.calls.some((c) => c[0] === "/api/session")).toBe(false);
  });

  it("when renewal fails, surfaces the 401 without a retry", async () => {
    const p = fakeProvider(["old"], [null]);
    setAuthProvider(p);
    const fetchMock = vi.fn().mockResolvedValueOnce(unauth());
    vi.stubGlobal("fetch", fetchMock);
    const err = await getMe().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("a signed-out provider fails before any request", async () => {
    setAuthProvider({
      kind: "supabase",
      token: async () => {
        throw new ApiError(401, "unauthenticated", "Sign in to continue.");
      },
      renew: async () => null,
      afterAccountDeleted: async () => {},
    });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(getMe()).rejects.toMatchObject({ code: "unauthenticated" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("sign-in helpers", () => {
  it("validates emails", () => {
    expect(validEmail("dancer@example.com")).toBe(true);
    expect(validEmail("  dancer@example.com ")).toBe(true);
    expect(validEmail("dancer@example")).toBe(false);
    expect(validEmail("not an email")).toBe(false);
    expect(validEmail("a@b.co".padStart(260, "x"))).toBe(false);
  });

  it("maps Supabase Auth errors to learner messages", () => {
    expect(classifyAuthError({ status: 429, code: "over_email_send_rate_limit" })).toBe("rate_limited");
    expect(classifyAuthError({ status: 403, code: "otp_expired", message: "Token has expired or is invalid" })).toBe("wrong_code");
    expect(classifyAuthError({ name: "AuthRetryableFetchError", status: 0 })).toBe("network");
    expect(classifyAuthError({ status: 422, code: "otp_disabled", message: "Signups not allowed for otp" })).toBe("signups_closed");
    expect(classifyAuthError({ status: 400, code: "email_address_invalid" })).toBe("invalid_email");
    expect(classifyAuthError({ status: 500, message: "boom" })).toBe("unknown");
    expect(classifyAuthError(null)).toBe("unknown");
    for (const m of Object.values(SIGN_IN_MESSAGES)) expect(m.length).toBeGreaterThan(10);
  });

  it("cleans sign-in parameters from the URL and keeps the rest", () => {
    expect(cleanAuthParams("http://x/studio?demo=1&code=abc")).toBe("/studio?demo=1");
    expect(cleanAuthParams("http://x/studio?code=abc")).toBe("/studio");
    expect(cleanAuthParams("http://x/studio#error=access_denied&error_code=otp_expired")).toBe("/studio");
    expect(cleanAuthParams("http://x/studio?demo=1")).toBeNull();
  });

  it("explains a failed sign-in link", () => {
    expect(linkErrorFrom("http://x/studio#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired")).toMatch(/expired/);
    expect(linkErrorFrom("http://x/studio?error=server_error&error_description=boom")).toMatch(/didn't work/);
    expect(linkErrorFrom("http://x/studio?demo=1")).toBeNull();
  });
});
