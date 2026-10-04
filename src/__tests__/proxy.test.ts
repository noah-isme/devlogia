// @vitest-environment node
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-auth/jwt", () => ({
  getToken: vi.fn(async () => null),
}));

import proxy from "@/proxy";

function request(pathname: string) {
  return new NextRequest(new URL(pathname, "http://localhost:3001"), {
    headers: { "x-request-id": "req-test" },
  });
}

function expectSecurityHeaders(response: Response) {
  expect(response.headers.get("content-security-policy")).toContain(
    "default-src 'self'",
  );
  expect(response.headers.get("x-request-id")).toBe("req-test");
}

describe("proxy beta module gating", () => {
  beforeEach(() => {
    vi.stubEnv("MAINTENANCE_MODE", "false");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns a JSON 404 with security headers for a disabled API path", async () => {
    vi.stubEnv("BETA_MODULES", "federation");

    const response = await proxy(request("/api/billing/checkout"));

    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toContain("application/json");
    await expect(response.json()).resolves.toEqual({ error: "Not Found" });
    expectSecurityHeaders(response);
  });

  it("returns a plain 404 for a disabled page path", async () => {
    vi.stubEnv("BETA_MODULES", "federation");

    const response = await proxy(request("/developers"));

    expect(response.status).toBe(404);
    expectSecurityHeaders(response);
  });

  it("gates admin beta pages before auth runs", async () => {
    vi.stubEnv("BETA_MODULES", "federation");
    vi.stubEnv("AUTH_SECRET", "secret");

    const response = await proxy(request("/admin/marketplace"));

    expect(response.status).toBe(404);
  });

  it("gates /api/webhooks/stripe with the marketplace module", async () => {
    vi.stubEnv("BETA_MODULES", "federation");
    expect((await proxy(request("/api/webhooks/stripe"))).status).toBe(404);

    vi.stubEnv("BETA_MODULES", "marketplace");
    expect((await proxy(request("/api/webhooks/stripe"))).status).toBe(200);
  });

  it("passes enabled beta paths through with security headers", async () => {
    vi.stubEnv("BETA_MODULES", "federation,devportal");

    const apiResponse = await proxy(request("/api/federation"));
    expect(apiResponse.status).toBe(200);
    expectSecurityHeaders(apiResponse);

    const pageResponse = await proxy(request("/developers"));
    expect(pageResponse.status).toBe(200);
    expectSecurityHeaders(pageResponse);
  });

  it("never gates /api/ai/writer", async () => {
    vi.stubEnv("BETA_MODULES", "federation");
    vi.stubEnv("NODE_ENV", "production");

    const response = await proxy(request("/api/ai/writer"));

    expect(response.status).toBe(200);
    expectSecurityHeaders(response);
  });

  it("disables every beta module in production when BETA_MODULES is unset", async () => {
    vi.stubEnv("BETA_MODULES", "");
    vi.stubEnv("NODE_ENV", "production");

    expect((await proxy(request("/api/workspaces"))).status).toBe(404);
    expect((await proxy(request("/blog"))).status).toBe(200);
  });

  it("enables every beta module with BETA_MODULES=all in production", async () => {
    vi.stubEnv("BETA_MODULES", "all");
    vi.stubEnv("NODE_ENV", "production");

    expect((await proxy(request("/api/workspaces"))).status).toBe(200);
    expect((await proxy(request("/developers"))).status).toBe(200);
  });
});
