import { describe, expect, it, vi } from "vitest";

import { ensureUniqueSlug, type SlugLookup } from "@/lib/cms/slugs";

function lookupWith(records: Array<{ id: string; slug: string }>) {
  const findFirst = vi.fn<SlugLookup["findFirst"]>(async ({ where }) => {
    const match = records.find(
      (record) => record.slug === where.slug && (!where.NOT || record.id !== where.NOT.id),
    );
    return match ? { id: match.id } : null;
  });
  return { findFirst };
}

describe("ensureUniqueSlug", () => {
  it("returns the base slug when it is free", async () => {
    const lookup = lookupWith([]);

    await expect(ensureUniqueSlug(lookup, "hello")).resolves.toBe("hello");
    expect(lookup.findFirst).toHaveBeenCalledTimes(1);
    expect(lookup.findFirst).toHaveBeenCalledWith({ where: { slug: "hello" }, select: { id: true } });
  });

  it("suffixes -1, -2, ... until a free slug is found (no excludeId)", async () => {
    const lookup = lookupWith([
      { id: "a", slug: "hello" },
      { id: "b", slug: "hello-1" },
    ]);

    await expect(ensureUniqueSlug(lookup, "hello")).resolves.toBe("hello-2");
    expect(lookup.findFirst.mock.calls.map(([args]) => args.where.slug)).toEqual([
      "hello",
      "hello-1",
      "hello-2",
    ]);
    for (const [args] of lookup.findFirst.mock.calls) {
      expect(args.where).not.toHaveProperty("NOT");
    }
  });

  it("lets a record keep its own slug when excludeId matches it", async () => {
    const lookup = lookupWith([{ id: "self", slug: "hello" }]);

    await expect(ensureUniqueSlug(lookup, "hello", "self")).resolves.toBe("hello");
    expect(lookup.findFirst).toHaveBeenCalledWith({
      where: { slug: "hello", NOT: { id: "self" } },
      select: { id: true },
    });
  });

  it("still suffixes on collisions with other records when excludeId is given", async () => {
    const lookup = lookupWith([
      { id: "other", slug: "hello" },
      { id: "self", slug: "hello-1" },
    ]);

    await expect(ensureUniqueSlug(lookup, "hello", "self")).resolves.toBe("hello-1");
    expect(lookup.findFirst.mock.calls.map(([args]) => args.where)).toEqual([
      { slug: "hello", NOT: { id: "self" } },
      { slug: "hello-1", NOT: { id: "self" } },
    ]);
  });
});
