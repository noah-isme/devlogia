import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.fn();
const recordAuditLogMock = vi.fn();
const createPageRevisionSnapshotMock = vi.fn();
const restorePageRevisionMock = vi.fn();

const prismaMock = {
  page: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  pageRevision: {
    findMany: vi.fn(),
  },
};

vi.mock("@/lib/auth", () => ({ auth: authMock }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock, isDatabaseEnabled: true }));
vi.mock("@/lib/audit", () => ({ recordAuditLog: recordAuditLogMock }));
vi.mock("@/lib/rbac", () => ({ can: () => true }));
vi.mock("@/lib/cms/revisions", () => ({
  createPageRevisionSnapshot: createPageRevisionSnapshotMock,
  restorePageRevision: restorePageRevisionMock,
}));

const editor = { id: "editor_1", role: "editor", isActive: true };
const createdAt = new Date("2026-01-01T00:00:00.000Z");
const firstPublishedAt = new Date("2026-02-01T00:00:00.000Z");

type StoredPage = {
  id: string;
  title: string;
  slug: string;
  contentMdx: string;
  status: "DRAFT" | "PUBLISHED" | "SCHEDULED";
  publishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

function storedPage(overrides: Partial<StoredPage> = {}): StoredPage {
  return {
    id: "page_1",
    title: "About",
    slug: "about",
    contentMdx: "# About",
    status: "DRAFT",
    publishedAt: null,
    createdAt,
    updatedAt: createdAt,
    ...overrides,
  };
}

function jsonRequest(url: string, method: string, body: object) {
  return new NextRequest(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function patchBody(published: boolean) {
  return { title: "About us", slug: "about", contentMdx: "# About us", published };
}

const params = { params: Promise.resolve({ id: "page_1" }) };

function auditActions() {
  return recordAuditLogMock.mock.calls.map(([entry]) => (entry as { action: string }).action);
}

describe("admin pages routes (status/publishedAt)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMock.mockResolvedValue({ user: editor });
    prismaMock.page.findFirst.mockResolvedValue(null);
    prismaMock.page.create.mockImplementation(async ({ data }) => storedPage({ ...data }));
    prismaMock.page.update.mockImplementation(async ({ data }) => storedPage({ ...data }));
  });

  it("POST publishes a new page and returns published/status/publishedAt", async () => {
    const { POST } = await import("@/app/api/admin/pages/route");

    const response = await POST(
      jsonRequest("http://localhost/api/admin/pages", "POST", { ...patchBody(true) }),
    );
    const json = await response.json();

    expect(response.status).toBe(201);
    const { data } = prismaMock.page.create.mock.calls[0][0];
    expect(data).not.toHaveProperty("published");
    expect(data.status).toBe("PUBLISHED");
    expect(data.publishedAt).toBeInstanceOf(Date);
    expect(json.page).toMatchObject({ published: true, status: "PUBLISHED" });
    expect(typeof json.page.publishedAt).toBe("string");
    expect(auditActions()).toEqual(["page:create", "page:publish"]);
    expect(createPageRevisionSnapshotMock).toHaveBeenCalledWith(expect.objectContaining({ reason: "publish" }));
  });

  it("POST without published creates a DRAFT", async () => {
    const { POST } = await import("@/app/api/admin/pages/route");

    const response = await POST(jsonRequest("http://localhost/api/admin/pages", "POST", { title: "Draft page" }));
    const json = await response.json();

    expect(json.page).toMatchObject({ published: false, status: "DRAFT", publishedAt: null });
    expect(auditActions()).toEqual(["page:create"]);
  });

  it("PATCH re-saving a published page keeps its original publishedAt", async () => {
    const { PATCH } = await import("@/app/api/admin/pages/[id]/route");
    prismaMock.page.findUnique.mockResolvedValue(storedPage({ status: "PUBLISHED", publishedAt: firstPublishedAt }));

    const response = await PATCH(jsonRequest("http://localhost/api/admin/pages/page_1", "PATCH", patchBody(true)), params);
    const json = await response.json();

    expect(response.status).toBe(200);
    const { data } = prismaMock.page.update.mock.calls[0][0];
    expect(data).toMatchObject({ status: "PUBLISHED", publishedAt: firstPublishedAt });
    expect(data).not.toHaveProperty("published");
    expect(json.page).toMatchObject({
      published: true,
      status: "PUBLISHED",
      publishedAt: firstPublishedAt.toISOString(),
    });
    expect(auditActions()).toEqual(["page:update"]);
  });

  it("PATCH published=false unpublishes and clears publishedAt", async () => {
    const { PATCH } = await import("@/app/api/admin/pages/[id]/route");
    prismaMock.page.findUnique.mockResolvedValue(storedPage({ status: "PUBLISHED", publishedAt: firstPublishedAt }));

    const response = await PATCH(jsonRequest("http://localhost/api/admin/pages/page_1", "PATCH", patchBody(false)), params);
    const json = await response.json();

    expect(json.page).toMatchObject({ published: false, status: "DRAFT", publishedAt: null });
    expect(auditActions()).toEqual(["page:update", "page:unpublish"]);
    expect(createPageRevisionSnapshotMock).toHaveBeenCalledWith(expect.objectContaining({ reason: "manual" }));
  });

  it("PATCH published=true on a SCHEDULED page publishes it now", async () => {
    const { PATCH } = await import("@/app/api/admin/pages/[id]/route");
    const future = new Date(Date.now() + 86_400_000);
    prismaMock.page.findUnique.mockResolvedValue(storedPage({ status: "SCHEDULED", publishedAt: future }));
    const before = Date.now();

    const response = await PATCH(jsonRequest("http://localhost/api/admin/pages/page_1", "PATCH", patchBody(true)), params);
    const json = await response.json();

    const { data } = prismaMock.page.update.mock.calls[0][0];
    expect(data.status).toBe("PUBLISHED");
    expect(data.publishedAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(data.publishedAt.getTime()).toBeLessThan(future.getTime());
    expect(json.page).toMatchObject({ published: true, status: "PUBLISHED" });
    expect(auditActions()).toEqual(["page:update", "page:publish"]);
    expect(createPageRevisionSnapshotMock).toHaveBeenCalledWith(expect.objectContaining({ reason: "publish" }));
  });

  it("PATCH published=false on a SCHEDULED page returns it to DRAFT", async () => {
    const { PATCH } = await import("@/app/api/admin/pages/[id]/route");
    prismaMock.page.findUnique.mockResolvedValue(
      storedPage({ status: "SCHEDULED", publishedAt: new Date(Date.now() + 86_400_000) }),
    );

    const response = await PATCH(jsonRequest("http://localhost/api/admin/pages/page_1", "PATCH", patchBody(false)), params);
    const json = await response.json();

    expect(json.page).toMatchObject({ published: false, status: "DRAFT", publishedAt: null });
    expect(auditActions()).toEqual(["page:update"]);
  });

  it("GET list adds the derived published field", async () => {
    const { GET } = await import("@/app/api/admin/pages/route");
    prismaMock.page.findMany.mockResolvedValue([
      storedPage({ id: "a", status: "PUBLISHED", publishedAt: firstPublishedAt }),
      storedPage({ id: "b", status: "SCHEDULED", publishedAt: firstPublishedAt }),
    ]);

    const json = await (await GET()).json();

    expect(json.pages.map((page: { id: string; published: boolean; status: string }) => [page.id, page.published, page.status])).toEqual([
      ["a", true, "PUBLISHED"],
      ["b", false, "SCHEDULED"],
    ]);
  });

  it("restore returns the page with derived published/status/publishedAt", async () => {
    const { POST } = await import("@/app/api/admin/pages/[id]/revisions/[revisionId]/restore/route");
    restorePageRevisionMock.mockResolvedValue({ id: "rev_1" });
    prismaMock.page.findUnique.mockResolvedValue(storedPage({ status: "PUBLISHED", publishedAt: firstPublishedAt }));
    prismaMock.pageRevision.findMany.mockResolvedValue([]);

    const response = await POST(new Request("http://localhost/x", { method: "POST" }), {
      params: Promise.resolve({ id: "page_1", revisionId: "rev_1" }),
    });
    const json = await response.json();

    expect(json.page).toMatchObject({
      published: true,
      status: "PUBLISHED",
      publishedAt: firstPublishedAt.toISOString(),
    });
  });
});
