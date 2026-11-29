import { afterEach, describe, expect, it, vi } from "vitest";
import { api, ApiError, authApi, onSessionExpired } from "../api";
import { DEMO_USERS, personaFor, toSession } from "../auth";
import { isApplicantId, parseApplicantId } from "./ids";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe("cookie session client", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends the session cookie (same-origin) and no identity header", async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({}));
    vi.stubGlobal("fetch", fetchMock);
    await api.myPassport();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/me/passport");
    expect(init.credentials).toBe("same-origin");
    expect(init.headers).toEqual({ "Content-Type": "application/json" });
  });

  it("refreshes once on 401 and retries the call", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ detail: "Session invalid: token expired" }, 401))
      .mockResolvedValueOnce(json({ id: "x" }))            // POST /api/auth/refresh
      .mockResolvedValueOnce(json({ applicant_id: "01ARZ3NDEKTSV4RRFFQ69G5FAV" }));
    vi.stubGlobal("fetch", fetchMock);
    const detail = await api.myApplicant();
    expect(detail.applicant_id).toBe("01ARZ3NDEKTSV4RRFFQ69G5FAV");
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(["/api/me/applicant", "/api/auth/refresh", "/api/me/applicant"]);
  });

  it("tells listeners the session ended when the refresh fails too", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(json({}, 401)).mockResolvedValueOnce(json({}, 401)));
    const ended = vi.fn();
    const stop = onSessionExpired(ended);
    const error = await api.applicants().catch((e: unknown) => e);
    stop();
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(401);
    expect(ended).toHaveBeenCalledOnce();
  });

  it("never refreshes for the /auth endpoints themselves", async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ detail: "Sign in to continue" }, 401));
    vi.stubGlobal("fetch", fetchMock);
    await expect(authApi.me()).rejects.toBeInstanceOf(ApiError);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("treats 204 (sign-out) as success without a body", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    await expect(authApi.logout()).resolves.toBeUndefined();
  });

  it("keeps 404 a typed answer (another applicant's id is 'not found', not an error page)", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ detail: "Application not found" }, 404)));
    const error = await api.applicant("01ARZ3NDEKTSV4RRFFQ69G5FAV").catch((e: unknown) => e);
    expect((error as ApiError).status).toBe(404);
    expect((error as ApiError).message).toBe("Application not found");
  });
});

describe("accounts", () => {
  it("maps the server account to the session, without a full mobile number", () => {
    const s = toSession({
      id: "01ARZ3NDEKTSV4RRFFQ69G5FAV", role: "applicant", display_name: "Sunita Devi", org_id: "o",
      language: "hi", mobile: "••••••3210", employee_id: null, application_id: null, demo: null,
    });
    expect(s).toMatchObject({ name: "Sunita Devi", role: "applicant", mobile: "••••••3210", applicationId: null, demo: null });
  });

  it("has one seeded demo user per role", () => {
    expect(DEMO_USERS.map((u) => u.role)).toEqual(["applicant", "officer", "researcher"]);
    expect(personaFor("officer")).toBe("rohan");
  });
});

describe("public ids in URLs", () => {
  it("accepts ULIDs only, never sequential integers", () => {
    expect(isApplicantId("01ARZ3NDEKTSV4RRFFQ69G5FAV")).toBe(true);
    expect(parseApplicantId("42")).toBeNull();
    expect(parseApplicantId("01arz3ndektsv4rrffq69g5fav")).toBeNull();   // not canonical
    expect(parseApplicantId("01ARZ3NDEKTSV4RRFFQ69G5FAI")).toBeNull();   // I is not Crockford
    expect(parseApplicantId(null)).toBeNull();
  });
});
