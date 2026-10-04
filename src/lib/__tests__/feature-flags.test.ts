import { describe, expect, it } from "vitest";

import {
  BETA_MODULES,
  getHiddenBetaHrefs,
  isBetaModuleEnabled,
  parseBetaModules,
  resolveBetaModule,
} from "@/lib/feature-flags";

describe("parseBetaModules", () => {
  it("parses a trimmed, case-insensitive comma list", () => {
    expect([...parseBetaModules(" Federation , devportal,")]).toEqual([
      "federation",
      "devportal",
    ]);
  });

  it("enables every betaModule for 'all'", () => {
    expect(parseBetaModules("all")).toEqual(new Set(BETA_MODULES));
    expect(parseBetaModules("ALL")).toEqual(new Set(BETA_MODULES));
  });

  it("ignores unknown betaModule names", () => {
    expect([...parseBetaModules("federation,recommendations,bogus")]).toEqual([
      "federation",
    ]);
  });

  it("returns an empty set for empty or missing values", () => {
    expect(parseBetaModules("").size).toBe(0);
    expect(parseBetaModules(undefined).size).toBe(0);
    expect(parseBetaModules(null).size).toBe(0);
  });
});

describe("isBetaModuleEnabled", () => {
  it("uses an explicit list regardless of NODE_ENV", () => {
    for (const NODE_ENV of ["production", "development", "test"]) {
      const env = { NODE_ENV, BETA_MODULES: "federation" };
      expect(isBetaModuleEnabled("federation", env)).toBe(true);
      expect(isBetaModuleEnabled("marketplace", env)).toBe(false);
    }
  });

  it("enables everything with 'all' in production", () => {
    const env = { NODE_ENV: "production", BETA_MODULES: "all" };
    for (const betaModule of BETA_MODULES) {
      expect(isBetaModuleEnabled(betaModule, env)).toBe(true);
    }
  });

  it("falls back to NODE_ENV when unset", () => {
    for (const betaModule of BETA_MODULES) {
      expect(isBetaModuleEnabled(betaModule, { NODE_ENV: "production" })).toBe(
        false,
      );
      expect(isBetaModuleEnabled(betaModule, { NODE_ENV: "development" })).toBe(
        true,
      );
      expect(isBetaModuleEnabled(betaModule, { NODE_ENV: "test" })).toBe(true);
      expect(isBetaModuleEnabled(betaModule, {})).toBe(true);
    }
  });

  it("treats an empty or blank string as unset", () => {
    expect(
      isBetaModuleEnabled("devportal", {
        NODE_ENV: "production",
        BETA_MODULES: "",
      }),
    ).toBe(false);
    expect(
      isBetaModuleEnabled("devportal", {
        NODE_ENV: "development",
        BETA_MODULES: "  ",
      }),
    ).toBe(true);
  });

  it("disables everything when the list only names unknown modules", () => {
    const env = { NODE_ENV: "development", BETA_MODULES: "bogus" };
    for (const betaModule of BETA_MODULES) {
      expect(isBetaModuleEnabled(betaModule, env)).toBe(false);
    }
  });
});

describe("resolveBetaModule", () => {
  it.each([
    ["/admin/workspaces", "workspaces"],
    ["/api/workspaces/abc/members", "workspaces"],
    ["/api/collab/ws1", "workspaces"],
    ["/admin/marketplace", "marketplace"],
    ["/api/billing/checkout", "marketplace"],
    ["/api/webhooks/stripe", "marketplace"],
    ["/admin/federation/settings", "federation"],
    ["/api/federation", "federation"],
    ["/admin/ai", "extensions"],
    ["/api/plugins/1", "extensions"],
    ["/api/extensions", "extensions"],
    ["/api/ai/extensions", "extensions"],
    ["/api/ai/usage", "extensions"],
    ["/developers", "devportal"],
    ["/developers/sdk", "devportal"],
    ["/api/devportal/webhooks/test", "devportal"],
    ["/internal", "devportal"],
    ["/api/internal/reviews/1", "devportal"],
  ])("maps %s to %s", (pathname, expected) => {
    expect(resolveBetaModule(pathname)).toBe(expected);
  });

  it.each([
    "/",
    "/blog",
    "/api/ai/writer",
    "/api/ai/seo",
    "/api/ai/outline",
    "/api/ai/headlines",
    "/api/ai/tone",
    "/api/ai/translate",
    "/api/ai/export",
    "/api/ai/extensionsx",
    "/api/docs",
    "/api/openapi.json",
    "/api/recommendations",
    "/admin/airflow",
    "/developersx",
    "/internalize",
    "/api/webhooks/other",
    "/admin/insights",
  ])("does not gate %s", (pathname) => {
    expect(resolveBetaModule(pathname)).toBeNull();
  });
});

describe("getHiddenBetaHrefs", () => {
  it("lists page hrefs of disabled modules only", () => {
    const hidden = getHiddenBetaHrefs({
      NODE_ENV: "production",
      BETA_MODULES: "federation",
    });
    expect(hidden).toContain("/developers");
    expect(hidden).toContain("/admin/marketplace");
    expect(hidden).not.toContain("/admin/federation");
    expect(hidden.some((href) => href.startsWith("/api/"))).toBe(false);
  });

  it("is empty when everything is enabled", () => {
    expect(getHiddenBetaHrefs({ BETA_MODULES: "all" })).toEqual([]);
  });
});
