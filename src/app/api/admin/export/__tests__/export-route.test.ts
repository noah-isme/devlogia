import { describe, expect, it, vi } from "vitest";

const authMock = vi.fn();
const publishedAt = new Date("2026-02-01T00:00:00.000Z");

const prismaMock = {
  post: { findMany: vi.fn(async () => []) },
  page: {
    findMany: vi.fn(async () => [
      {
        id: "page_1",
        slug: "about",
        title: "About",
        contentMdx: "# About",
        status: "PUBLISHED",
        publishedAt,
        revisions: [
          { id: "rev_1", pageId: "page_1", status: "DRAFT", publishedAt: null },
          { id: "rev_2", pageId: "page_1", status: "PUBLISHED", publishedAt },
        ],
      },
      { id: "page_2", slug: "draft", title: "Draft", contentMdx: "", status: "DRAFT", publishedAt: null, revisions: [] },
    ]),
  },
  comment: { findMany: vi.fn(async () => []) },
  media: { findMany: vi.fn(async () => []) },
  tag: { findMany: vi.fn(async () => []) },
};

vi.mock("@/lib/auth", () => ({ auth: authMock }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock, isDatabaseEnabled: true }));

describe("admin export", () => {
  it("keeps the 1.0.0 shape with a derived published field on pages and revisions", async () => {
    authMock.mockResolvedValue({ user: { id: "admin_1", role: "admin" } });
    const { GET } = await import("@/app/api/admin/export/route");

    const response = await GET();
    const json = await response.json();

    expect(response.status).toBe(200);
    expect(json.exportVersion).toBe("1.0.0");
    expect(json.data.pages.map((page: { id: string; published: boolean }) => [page.id, page.published])).toEqual([
      ["page_1", true],
      ["page_2", false],
    ]);
    expect(json.data.pages[0]).toMatchObject({ status: "PUBLISHED", publishedAt: publishedAt.toISOString() });
    expect(json.data.pages[0].revisions.map((revision: { published: boolean }) => revision.published)).toEqual([
      false,
      true,
    ]);
  });
});
