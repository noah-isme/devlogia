import { NextResponse } from "next/server";

import { auth } from "@/lib/auth";
import { recordAuditLog } from "@/lib/audit";
import { can } from "@/lib/rbac";
import { slugify } from "@/lib/utils";
import { pageSchema } from "@/lib/validations/page";
import { createPageRevisionSnapshot } from "@/lib/cms/revisions";
import { pageTransition, resolvePageStatusWrite, withDerivedPublished } from "@/lib/cms/page-status";
import { ensureUniqueSlug } from "@/lib/cms/slugs";
import { forbidden, unauthorized } from "@/lib/api/responses";

export async function GET() {
  const prismaModule = await import("@/lib/prisma");
  const { prisma } = prismaModule;
  const session = await auth();
  if (!session?.user) {
    return unauthorized();
  }

  const pages = await prisma.page.findMany({ orderBy: { updatedAt: "desc" } });
  return NextResponse.json({ pages: pages.map(withDerivedPublished) });
}

export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user) {
    return unauthorized();
  }
  if (!can(session.user, "page:create")) {
    return forbidden();
  }

  const body = await request.json().catch(() => ({}));
  const parsed = pageSchema.partial().safeParse(body);

  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const prismaModule = await import("@/lib/prisma");
  const { prisma } = prismaModule;
  const payload = parsed.data;
  const title = payload?.title ?? "Untitled page";
  const slug = await ensureUniqueSlug(
    prisma.page,
    payload?.slug ? slugify(payload.slug) : slugify(title) || `page-${Date.now()}`,
  );

  const statusFields = resolvePageStatusWrite(payload?.published ?? false);
  const page = await prisma.page.create({
    data: {
      title,
      slug,
      contentMdx:
        payload?.contentMdx ?? `# ${title}\n\nWelcome to your new page. Update this content in the admin dashboard.`,
      status: statusFields.status,
      publishedAt: statusFields.publishedAt,
    },
  });
  const transition = pageTransition(null, page.status);

  await recordAuditLog({
    userId: session.user.id,
    action: "page:create",
    targetId: page.id,
    meta: { status: page.status, published: page.status === "PUBLISHED" },
  });

  await createPageRevisionSnapshot({
    prisma,
    page,
    userId: session.user.id,
    reason: transition === "page:publish" ? "publish" : "manual",
  });

  if (transition === "page:publish") {
    await recordAuditLog({
      userId: session.user.id,
      action: "page:publish",
      targetId: page.id,
      meta: { slug: page.slug },
    });
  }

  return NextResponse.json({ page: withDerivedPublished(page) }, { status: 201 });
}
