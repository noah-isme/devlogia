import { describe, expect, it } from "vitest";

import {
  pageTransition,
  publishedPageWhere,
  resolvePageStatusWrite,
  withDerivedPublished,
} from "@/lib/cms/page-status";

const now = new Date("2026-10-04T10:00:00.000Z");
const earlier = new Date("2026-01-01T00:00:00.000Z");

describe("publishedPageWhere", () => {
  it("filters to PUBLISHED pages whose publish time has passed", () => {
    expect(publishedPageWhere(now)).toEqual({ status: "PUBLISHED", publishedAt: { lte: now } });
  });
});

describe("resolvePageStatusWrite", () => {
  it("publishes a new page now", () => {
    expect(resolvePageStatusWrite(true, null, now)).toEqual({ status: "PUBLISHED", publishedAt: now });
  });

  it("keeps publishedAt when re-saving an already published page", () => {
    expect(resolvePageStatusWrite(true, { status: "PUBLISHED", publishedAt: earlier }, now)).toEqual({
      status: "PUBLISHED",
      publishedAt: earlier,
    });
  });

  it("publishes a SCHEDULED page immediately", () => {
    const future = new Date("2027-01-01T00:00:00.000Z");
    expect(resolvePageStatusWrite(true, { status: "SCHEDULED", publishedAt: future }, now)).toEqual({
      status: "PUBLISHED",
      publishedAt: now,
    });
  });

  it("returns a SCHEDULED or PUBLISHED page to DRAFT on published=false", () => {
    expect(resolvePageStatusWrite(false, { status: "SCHEDULED", publishedAt: earlier }, now)).toEqual({
      status: "DRAFT",
      publishedAt: null,
    });
    expect(resolvePageStatusWrite(false, { status: "PUBLISHED", publishedAt: earlier }, now)).toEqual({
      status: "DRAFT",
      publishedAt: null,
    });
  });
});

describe("pageTransition", () => {
  it.each([
    [null, "PUBLISHED", "page:publish"],
    [null, "DRAFT", "page:update"],
    ["DRAFT", "PUBLISHED", "page:publish"],
    ["SCHEDULED", "PUBLISHED", "page:publish"],
    ["PUBLISHED", "DRAFT", "page:unpublish"],
    ["PUBLISHED", "PUBLISHED", "page:update"],
    ["DRAFT", "DRAFT", "page:update"],
  ] as const)("%s -> %s is %s", (previous, next, expected) => {
    expect(pageTransition(previous, next)).toBe(expected);
  });
});

describe("withDerivedPublished", () => {
  it("derives published from status", () => {
    expect(withDerivedPublished({ id: "p", status: "PUBLISHED" as const })).toEqual({
      id: "p",
      status: "PUBLISHED",
      published: true,
    });
    expect(withDerivedPublished({ id: "p", status: "SCHEDULED" as const }).published).toBe(false);
  });
});
