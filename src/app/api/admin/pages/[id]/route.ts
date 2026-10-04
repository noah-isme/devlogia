import { NextRequest, NextResponse } from "next/server";

import { auth } from "@/lib/auth";
import { recordAuditLog } from "@/lib/audit";
import { can } from "@/lib/rbac";
import { slugify } from "@/lib/utils";
import { pageSchema } from "@/lib/validations/page";
import { createPageRevisionSnapshot } from "@/lib/cms/revisions";
import { pageTransition, resolvePageStatusWrite, withDerivedPublished } from "@/lib/cms/page-status";
import { ensureUniqueSlug } from "@/lib/cms/slugs";
import { forbidden, notFound, unauthorized } from "@/lib/api/responses";

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const prismaModule = await import("@/lib/prisma");
  const { prisma } = prismaModule;
  const session = await auth();
  if (!session?.user) {
    return unauthorized();
  }
  if (!can(session.user, "page:update")) {
    return forbidden();
  }

  const existing = await prisma.page.findUnique({ where: { id } });
  if (!existing) {
    return notFound();
  }

  const json = await request.json().catch(() => ({}));
  const parsed = pageSchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const payload = parsed.data;
  const slug = await ensureUniqueSlug(prisma.page, slugify(payload.slug), id);

  const statusFields = resolvePageStatusWrite(payload.published, existing);
  const page = await prisma.page.update({
    where: { id },
    data: {
      title: payload.title,
      slug,
      contentMdx: payload.contentMdx,
      status: statusFields.status,
      publishedAt: statusFields.publishedAt,
    },
  });
  const transition = pageTransition(existing.status, page.status);

  await createPageRevisionSnapshot({
    prisma,
    page: existing,
    userId: session.user.id,
    reason: transition === "page:publish" ? "publish" : "manual",
  });

  await recordAuditLog({
    userId: session.user.id,
    action: "page:update",
    targetId: page.id,
    meta: { status: page.status, published: page.status === "PUBLISHED" },
  });

  if (transition !== "page:update") {
    await recordAuditLog({
      userId: session.user.id,
      action: transition,
      targetId: page.id,
      meta: { slug: page.slug },
    });
  }

  return NextResponse.json({ page: withDerivedPublished(page) });
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const prismaModule = await import("@/lib/prisma");
  const { prisma } = prismaModule;
  const session = await auth();
  if (!session?.user) {
    return unauthorized();
  }
  if (!can(session.user, "page:delete")) {
    return forbidden();
  }
  const page = await prisma.page.findUnique({ where: { id } });
  if (!page) {
    return notFound();
  }
  await prisma.$transaction([
    prisma.pageRevision.deleteMany({ where: { pageId: id } }),
    prisma.page.delete({ where: { id } }),
  ]);
  await recordAuditLog({
    userId: session.user.id,
    action: "page:delete",
    targetId: id,
    meta: { slug: page.slug },
  });
  return NextResponse.json({ success: true });
}
