import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = {
  id: string;
  title: string;
  slug: string;
  status: "DRAFT" | "PUBLISHED" | "SCHEDULED";
  publishedAt: Date | null;
  updatedAt: Date;
};

type Where = { status?: string; publishedAt?: { lte?: Date } };

const past = new Date("2026-01-01T00:00:00.000Z");
const future = new Date(Date.now() + 7 * 86_400_000);

const pageRows: Row[] = [
  { id: "p1", title: "About", slug: "about", status: "PUBLISHED", publishedAt: past, updatedAt: past },
  { id: "p2", title: "Draft", slug: "draft-page", status: "DRAFT", publishedAt: null, updatedAt: past },
  { id: "p3", title: "Later", slug: "scheduled-page", status: "SCHEDULED", publishedAt: future, updatedAt: past },
  { id: "p4", title: "Embargo", slug: "embargoed-page", status: "PUBLISHED", publishedAt: future, updatedAt: past },
];

const postRows: Row[] = [
  { id: "b1", title: "Post", slug: "hello", status: "PUBLISHED", publishedAt: past, updatedAt: past },
  { id: "b2", title: "Draft post", slug: "draft-post", status: "DRAFT", publishedAt: null, updatedAt: past },
];

// Strict in-memory filter: unknown filter keys throw, mirroring Prisma rejecting a
// filter on a dropped column (e.g. `published`).
function applyWhere(rows: Row[], where: Where | undefined) {
  if (!where) return rows;
  for (const key of Object.keys(where)) {
    if (key !== "status" && key !== "publishedAt") {
      throw new Error(`Unknown argument \`${key}\``);
    }
  }
  return rows.filter((row) => {
    if (where.status && row.status !== where.status) return false;
    if (where.publishedAt?.lte) {
      if (!row.publishedAt || row.publishedAt.getTime() > where.publishedAt.lte.getTime()) return false;
    }
    return true;
  });
}

const pageFindMany = vi.fn(async (args: { where?: Where } = {}) => applyWhere(pageRows, args.where));
const safeFindMany = vi.fn(async (model: string, args: { where?: Where }) =>
  applyWhere(model === "page" ? pageRows : postRows, args.where),
);

vi.mock("@/lib/prisma", () => ({
  prisma: { page: { findMany: pageFindMany } },
  isDatabaseEnabled: true,
  safeFindMany,
}));
vi.mock("next/cache", () => ({ unstable_cache: <T>(fn: T) => fn }));
vi.mock("@/lib/seo", () => ({ siteConfig: { url: "https://devlogia.test" } }));
vi.mock("@/lib/ratelimit", () => ({
  buildRateLimitHeaders: () => ({}),
  checkRateLimit: async () => ({ success: true, remaining: 10 }),
  isRateLimitBypassed: () => false,
  parseRateLimit: (_value: unknown, fallback: number) => fallback,
  resolveRateLimitKey: () => "test",
}));

describe("public pages API", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns only published pages whose publish time has passed", async () => {
    const { GET } = await import("@/app/api/pages/route");

    const response = await GET(new Request("http://localhost/api/pages"));
    const json = await response.json();

    expect(response.status).toBe(200);
    expect(json.pages).toEqual([
      {
        id: "p1",
        title: "About",
        slug: "about",
        published: true,
        updatedAt: past.toISOString(),
        url: "https://devlogia.test/about",
      },
    ]);
  });

  it("does not return a DRAFT page", async () => {
    const { GET } = await import("@/app/api/pages/route");

    const json = await (await GET(new Request("http://localhost/api/pages"))).json();

    expect(json.pages.map((page: { slug: string }) => page.slug)).not.toContain("draft-page");
    expect(pageFindMany.mock.calls[0][0]).toMatchObject({ where: { status: "PUBLISHED" } });
  });
});

describe("sitemap", () => {
  beforeEach(() => vi.clearAllMocks());

  it("includes only PUBLISHED pages (and published posts)", async () => {
    const { GET } = await import("@/app/api/sitemap/route");

    const response = await GET(new Request("http://localhost/api/sitemap"));
    const xml = await response.text();

    expect(response.status).toBe(200);
    expect(xml).toContain("<loc>https://devlogia.test/about</loc>");
    expect(xml).toContain("<loc>https://devlogia.test/blog/hello</loc>");
    expect(xml).not.toContain("draft-page");
    expect(xml).not.toContain("scheduled-page");
    expect(xml).not.toContain("embargoed-page");
    expect(xml).not.toContain("draft-post");
    expect(safeFindMany).toHaveBeenCalledWith("page", expect.objectContaining({ where: expect.objectContaining({ status: "PUBLISHED" }) }));
  });
});
