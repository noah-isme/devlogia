import { describe, expect, it } from "vitest";

import { mapLegacyPage, type LegacyPageRow } from "@/lib/cms/legacy-page";

function row(published: unknown): LegacyPageRow {
  return {
    id: "page_1",
    title: "About",
    slug: "about",
    contentMdx: "# About",
    published,
    createdAt: new Date("2025-01-01T00:00:00.000Z"),
    updatedAt: new Date("2025-02-01T12:00:00.000Z"),
  };
}

describe("mapLegacyPage", () => {
  it.each([true, 1, BigInt(1)])("maps published=%s to PUBLISHED with publishedAt = updatedAt", (value) => {
    const result = mapLegacyPage(row(value));

    expect(result).toEqual({
      ok: true,
      page: {
        id: "page_1",
        title: "About",
        slug: "about",
        contentMdx: "# About",
        status: "PUBLISHED",
        publishedAt: new Date("2025-02-01T12:00:00.000Z"),
        createdAt: new Date("2025-01-01T00:00:00.000Z"),
        updatedAt: new Date("2025-02-01T12:00:00.000Z"),
      },
    });
  });

  it.each([false, 0, BigInt(0)])("maps published=%s to DRAFT with no publishedAt", (value) => {
    const result = mapLegacyPage(row(value));

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.page.status).toBe("DRAFT");
      expect(result.page.publishedAt).toBeNull();
    }
  });

  it.each([null, undefined, 2, "yes", "1", BigInt(2)])("returns an error for invalid published=%s", (value) => {
    const result = mapLegacyPage(row(value));

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/Invalid legacy published value/);
    }
  });

  it("is deterministic: mapping the same row twice yields identical output", () => {
    const source = row(1);

    expect(mapLegacyPage(source)).toEqual(mapLegacyPage(source));
  });

  it("does not share the publishedAt Date instance with the source row", () => {
    const source = row(true);
    const result = mapLegacyPage(source);

    expect(result.ok && result.page.publishedAt).not.toBe(source.updatedAt);
  });
});
