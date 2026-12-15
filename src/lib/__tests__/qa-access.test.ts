import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { middleware } from "@/middleware";
import { createQaSession, QA_SESSION_SECONDS, qaAccessConfig, qaAccessConfigured, qaAccessProblem, qaCookieName, qaCronAllowed, qaPasswordMatches, safeQaNext, validQaSession, type QaAccessConfig } from "../qa-access";

const fixture: QaAccessConfig = {
  enabled: true, secure: true, password: "synthetic-qa-password-for-tests", sessionSecret: "synthetic-session-key-for-tests", cronSecret: "synthetic-cron-key-for-tests",
};
const now = Date.UTC(2026, 8, 6);

function setQaEnv() {
  vi.stubEnv("APP_ENV", "qa");
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("QA_ACCESS_PASSWORD", fixture.password);
  vi.stubEnv("SESSION_SECRET", fixture.sessionSecret);
  vi.stubEnv("CRON_SECRET", fixture.cronSecret);
}
afterEach(() => vi.unstubAllEnvs());

describe("QA password and session contract", () => {
  it("reports configuration codes without exposing values or hashes", () => {
    expect(qaAccessProblem({ ...fixture, password: "" })).toBe("QA_PASSWORD_MISSING");
    expect(qaAccessProblem({ ...fixture, password: "short" })).toBe("QA_PASSWORD_TOO_SHORT");
    expect(qaAccessProblem({ ...fixture, password: "x".repeat(257) })).toBe("QA_PASSWORD_TOO_LONG");
    expect(qaAccessProblem({ ...fixture, sessionSecret: "short" })).toBe("QA_SIGNING_KEY_INVALID");
    expect(qaAccessProblem(fixture)).toBeNull();
  });
  it("fails closed for missing, short, oversized and default credentials", async () => {
    for (const password of ["", "short", "a".repeat(257)]) {
      const c = { ...fixture, password };
      expect(qaAccessConfigured(c)).toBe(false);
      expect(await qaPasswordMatches(password, c)).toBe(false);
      expect(await validQaSession("anything", c)).toBe(false);
      await expect(createQaSession(c)).rejects.toThrow("not configured");
    }
    expect(qaAccessConfigured({ ...fixture, sessionSecret: "dev-only-session-secret-change-me" })).toBe(false);
  });
  it("compares the password exactly, supporting Unicode without trimming", async () => {
    expect(await qaPasswordMatches(fixture.password, fixture)).toBe(true);
    expect(await qaPasswordMatches(`${fixture.password} `, fixture)).toBe(false);
    expect(await qaPasswordMatches("wrong-password", fixture)).toBe(false);
    const unicode = { ...fixture, password: "סיסמה-בדיקה-סינתטית-בלבד" };
    expect(await qaPasswordMatches(unicode.password, unicode)).toBe(true);
  });
  it("issues unique signed sessions without the password and expires exactly at 24h", async () => {
    const token = await createQaSession(fixture, now);
    expect(token).not.toContain(fixture.password);
    expect(await createQaSession(fixture, now)).not.toBe(token);
    expect(await validQaSession(token, fixture, now)).toBe(true);
    expect(await validQaSession(token, fixture, now + QA_SESSION_SECONDS * 1000 - 1)).toBe(true);
    expect(await validQaSession(token, fixture, now + QA_SESSION_SECONDS * 1000)).toBe(false);
  });
  it("rejects forged, changed, malformed and future tokens", async () => {
    const token = await createQaSession(fixture, now);
    const parts = token.split(".");
    for (const value of [undefined, "true", "authorized", "x".repeat(201), token.replace("v1.", "v2."), `${parts.slice(0, 3).join(".")}.${"a".repeat(43)}`]) {
      expect(await validQaSession(value, fixture, now)).toBe(false);
    }
    expect(await validQaSession(await createQaSession(fixture, now + 1000), fixture, now)).toBe(false);
  });
  it("revokes entry when either password or signing secret changes", async () => {
    const token = await createQaSession(fixture, now);
    expect(await validQaSession(token, { ...fixture, password: `${fixture.password}-new` }, now)).toBe(false);
    expect(await validQaSession(token, { ...fixture, sessionSecret: `${fixture.sessionSecret}-new` }, now)).toBe(false);
  });
  it("uses a host-bound production cookie and only enables on explicit QA", () => {
    expect(qaCookieName(fixture)).toBe("__Host-findme_qa");
    expect(qaCookieName({ ...fixture, secure: false })).toBe("findme_qa");
    for (const appEnv of ["development", "production", ""]) {
      vi.stubEnv("APP_ENV", appEnv);
      expect(qaAccessConfig().enabled).toBe(false);
    }
  });
  it.each(["https://evil.test", "//evil.test", "/\\evil.test", "/\nevil.test", "/qa-access?next=/", "x", " "])("rejects unsafe next: %j", (value) => {
    expect(safeQaNext(value)).toBe("/");
  });
  it("preserves an internal play or mail link through login", () => {
    expect(safeQaNext("/auth/magic-link?token=synthetic&next=%2Flibrary")).toBe("/auth/magic-link?token=synthetic&next=%2Flibrary");
    expect(safeQaNext("/#demo")).toBe("/#demo");
  });
});

describe("QA middleware and cron boundary", () => {
  it.each(["/", "/create", "/checkout", "/play/synthetic", "/admin", "/demo/noa-portrait.png", "/scenes/synthetic/base.webp", "/worlds/synthetic/thumb.webp"])("gates anonymous page or asset %s", async (path) => {
    setQaEnv();
    const res = await middleware(new NextRequest(`https://qa.findmeworlds.com${path}`));
    expect(res.status).toBe(307);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/qa-access");
    expect(res.headers.get("cache-control")).toContain("no-store");
  });
  it("lets a mail client fetch only the ready mail's flat JPEG pictures without a QA session", async () => {
    setQaEnv();
    for (const method of ["GET", "HEAD"]) {
      const res = await middleware(new NextRequest("https://qa.findmeworlds.com/email/kingdom-castlegate-detectives-v1.jpg", { method }));
      expect(res.headers.get("x-middleware-next")).toBe("1");
      expect(res.headers.get("cache-control")).toBe("public, max-age=86400");
      expect(res.headers.get("x-robots-tag")).toContain("noindex");
    }
    for (const path of ["/email/kingdom.png", "/email/kingdom.webp", "/email/sub/kingdom.jpg", "/email/Kingdom.jpg", "/email/kingdom.jpg.html",
      "/email/", "/email", "/emails/kingdom.jpg", "/x/email/kingdom.jpg", "/scenes/kingdom-castlegate-detectives-v1/base.webp"]) {
      const res = await middleware(new NextRequest(`https://qa.findmeworlds.com${path}`));
      expect(res.status, path).toBe(307);
      expect(new URL(res.headers.get("location")!).pathname, path).toMatch(/^\/qa-access\/?$/);
    }
    const post = await middleware(new NextRequest("https://qa.findmeworlds.com/email/kingdom-castlegate-detectives-v1.jpg", { method: "POST" }));
    expect(post.status).toBe(401);
  });
  it.each(["/api/dev/mock-pay", "/api/drafts/photo", "/api/webhooks/payment", "/api/jobs/tick", "/create", "/qa-access", "/_next/static/fake.js"])("blocks direct unauthenticated POST %s", async (path) => {
    setQaEnv();
    const res = await middleware(new NextRequest(`https://qa.findmeworlds.com${path}`, { method: "POST", headers: { "x-middleware-subrequest": "middleware:middleware:middleware:middleware:middleware", "x-vercel-protection-bypass": "fake", "cookie": "__Host-findme_qa=true" } }));
    expect(res.status).toBe(401);
  });
  it("permits an authenticated request without forwarding a password", async () => {
    setQaEnv();
    const token = await createQaSession(fixture);
    const res = await middleware(new NextRequest("https://qa.findmeworlds.com/create", { headers: { cookie: `__Host-findme_qa=${token}` } }));
    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(res.headers.get("x-robots-tag")).toContain("noindex");
    expect(res.headers.get("cache-control")).toContain("no-store");
  });
  it("leaves the two picture routes their own private caching, and keeps documents and other assets no-store", async () => {
    setQaEnv();
    const cookie = `__Host-findme_qa=${await createQaSession(fixture)}`;
    const at = (path: string) => middleware(new NextRequest(`https://qa.findmeworlds.com${path}`, { headers: { cookie } }));
    for (const path of ["/api/passport/media?childId=c&gameId=g&board=b&kind=photo&id=t", "/api/assets/ast_synthetic?e=1&s=x"]) {
      const res = await at(path);
      expect(res.headers.get("x-middleware-next")).toBe("1");
      expect(res.headers.get("cache-control")).toBeNull();
    }
    for (const path of ["/api/passport?childId=c", "/api/passport/media/other", "/api/assets/a/b", "/family", "/demo/noa-portrait.png"]) {
      expect((await at(path)).headers.get("cache-control")).toContain("no-store");
    }
    // Without the QA session the gate still answers, uncacheable, before either route runs.
    const anonymous = await middleware(new NextRequest("https://qa.findmeworlds.com/api/passport/media?childId=c"));
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get("cache-control")).toContain("no-store");
  });
  it("permits only private revalidation of authored static board images after the gate", async () => {
    setQaEnv();
    const token = await createQaSession(fixture);
    for (const method of ["GET", "HEAD"]) for (const path of ["/scenes/synthetic/base.webp", "/scenes/synthetic/v2/foreground.png", "/worlds/synthetic/thumb.jpg"]) {
      const res = await middleware(new NextRequest(`https://qa.findmeworlds.com${path}`, { method, headers: {
        cookie: `__Host-findme_qa=${token}`, "if-none-match": '"synthetic-etag"',
      } }));
      expect(res.headers.get("x-middleware-next")).toBe("1");
      expect(res.headers.get("cache-control")).toBe("private, max-age=0, must-revalidate");
    }
    for (const path of ["/scenes/synthetic/page.html", "/scenes/synthetic/base.svg", "/scenes/synthetic/base.webp/other", "/private/photo.png", "/demo/noa-portrait.png"]) {
      const res = await middleware(new NextRequest(`https://qa.findmeworlds.com${path}`, { headers: { cookie: `__Host-findme_qa=${token}` } }));
      expect(res.headers.get("cache-control")).toContain("no-store");
    }
  });
  it("does not let conditional static requests bypass an expired or revoked QA session", async () => {
    setQaEnv();
    const token = await createQaSession(fixture);
    const expired = await createQaSession(fixture, Date.now() - QA_SESSION_SECONDS * 1000 - 1000);
    const request = (value?: string) => new NextRequest("https://qa.findmeworlds.com/scenes/synthetic/base.webp", { headers: {
      "if-none-match": '"synthetic-etag"', ...(value ? { cookie: `__Host-findme_qa=${value}` } : {}),
    } });
    for (const value of [undefined, "forged", expired]) {
      const res = await middleware(request(value));
      expect(res.status).toBe(307);
      expect(res.headers.get("cache-control")).toContain("no-store");
      expect(res.headers.get("x-middleware-next")).toBeNull();
    }
    vi.stubEnv("QA_ACCESS_PASSWORD", `${fixture.password}-rotated`);
    const revoked = await middleware(request(token));
    expect(revoked.status).toBe(307);
    expect(revoked.headers.get("cache-control")).toContain("no-store");
    expect(revoked.headers.get("x-middleware-next")).toBeNull();
  });
  it("keeps login and its static UI available, but missing config closes everything else", async () => {
    setQaEnv();
    vi.stubEnv("QA_ACCESS_PASSWORD", "");
    for (const path of ["/qa-access", "/_next/static/css/test.css"]) {
      expect((await middleware(new NextRequest(`https://qa.findmeworlds.com${path}`))).headers.get("x-middleware-next")).toBe("1");
    }
    expect((await middleware(new NextRequest("https://qa.findmeworlds.com/create"))).status).toBe(503);
  });
  it("admits only the internal job routes and methods with a valid bearer", async () => {
    setQaEnv();
    const origin = "https://qa.findmeworlds.com";
    const authorization = `Bearer ${fixture.cronSecret}`;
    for (const name of ["tick", "maintenance", "worker"]) {
      for (const method of name === "worker" ? ["POST"] : ["GET", "POST"]) {
        const req = new NextRequest(`${origin}/api/jobs/${name}`, { method, headers: { authorization } });
        expect(await qaCronAllowed(req, fixture)).toBe(true);
        expect((await middleware(req)).headers.get("x-middleware-next")).toBe("1");
        expect(await qaCronAllowed(new Request(req.url + "?gameId=synthetic", { method, headers: { authorization } }), fixture)).toBe(false);
      }
    }
    for (const path of ["/api/jobs/worker", "/api/jobs/tick/", "/api/dev/mock-pay", "/create"]) {
      expect(await qaCronAllowed(new Request(origin + path, { headers: { authorization } }), fixture)).toBe(false);
    }
    expect(await qaCronAllowed(new Request("https://qa.findmeworlds.com/api/jobs/tick", { headers: { authorization: "Bearer wrong" } }), fixture)).toBe(false);
  });
  it("leaves development and production routing unchanged", async () => {
    for (const appEnv of ["development", "production"]) {
      vi.stubEnv("APP_ENV", appEnv);
      expect((await middleware(new NextRequest("https://example.test/create"))).headers.get("x-middleware-next")).toBe("1");
    }
  });
});
