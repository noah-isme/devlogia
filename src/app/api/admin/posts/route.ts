import { NextResponse } from "next/server";

import type { PostStatus, Prisma } from "@prisma/client";

import { auth } from "@/lib/auth";
import { recordAuditLog } from "@/lib/audit";
import { can } from "@/lib/rbac";
import { slugify } from "@/lib/utils";
import { notifySearchEngines, siteConfig } from "@/lib/seo";
import { triggerOutbound } from "@/lib/webhooks";
import { createPostSchema, postStatusValues } from "@/lib/validations/post";
import { createPostRevisionSnapshot } from "@/lib/cms/revisions";
import { ensureUniqueSlug } from "@/lib/cms/slugs";
import { forbidden, unauthorized } from "@/lib/api/responses";

type AdminPostWithTags = Prisma.PostGetPayload<{
  include: { tags: { include: { tag: true } } };
}>;

function badRequestResponse(message: string) {
  return NextResponse.json({ error: message }, { status: 400 });
}

function normalizeTags(tags: string[] | undefined) {
  return Array.from(
    new Set(
      (tags ?? [])
        .map((tag) => tag.trim())
        .filter(Boolean),
    ),
  );
}

export async function GET(request: Request) {
  const prismaModule = await import("@/lib/prisma");
  const { safeFindMany } = prismaModule;
  const session = await auth();
  if (!session?.user) {
    return unauthorized();
  }

  const { user } = session;

  const { searchParams } = new URL(request.url);
  const status = searchParams.get("status");
  const filters: Prisma.PostWhereInput = {};
  if (status && (postStatusValues as readonly string[]).includes(status)) {
    filters.status = status as PostStatus;
  }
  if (user.role === "writer") {
    filters.authorId = user.id;
  }

  const posts = await safeFindMany<AdminPostWithTags>("post", {
    where: Object.keys(filters).length ? filters : undefined,
    orderBy: { updatedAt: "desc" },
    include: { tags: { include: { tag: true } } },
  });

  return NextResponse.json({ posts });
}

export async function POST(request: Request) {
  const session = await auth();

  if (!session?.user) {
    return unauthorized();
  }

  if (!can(session.user, "post:create")) {
    return forbidden();
  }

  const prismaModule = await import("@/lib/prisma");
  const { prisma } = prismaModule;

  const json = await request.json().catch(() => ({}));
  const data = createPostSchema.parse(json ?? {});

  const { user } = session;
  const isWriter = user.role === "writer";

  const title = data?.title?.trim() || "Untitled draft";
  const defaultSlugSource = data?.slug ?? title;
  const baseSlug = slugify(defaultSlugSource) || `untitled-${Date.now()}`;
  const slug = await ensureUniqueSlug(prisma.post, baseSlug);
  const normalizedTags = normalizeTags(data?.tags);
  const status = (isWriter ? "DRAFT" : data?.status ?? "DRAFT") as PostStatus;
  const requestedPublishedAt = data?.publishedAt ? new Date(data.publishedAt) : null;
  if (!isWriter && status === "SCHEDULED") {
    if (!requestedPublishedAt) {
      return badRequestResponse("Scheduled posts require a future publish time");
    }
    if (requestedPublishedAt.getTime() <= Date.now()) {
      return badRequestResponse("Scheduled publish time must be in the future");
    }
  }
  const publishedAt = !isWriter
    ? status === "PUBLISHED"
      ? requestedPublishedAt ?? new Date()
      : status === "SCHEDULED"
        ? requestedPublishedAt
        : requestedPublishedAt
    : null;

  const post = await prisma.post.create({
    data: {
      title,
      slug,
      summary: data?.summary ?? null,
      contentMdx:
        data?.contentMdx ??
        `# ${title}\n\nStart writing your post. You can use **markdown** and <Callout>MDX</Callout> components.`,
      coverUrl: data?.coverUrl ?? null,
      status,
      publishedAt,
      authorId: user.id,
      tags: {
        create: normalizedTags.map((tagName) => {
          const slugged = slugify(tagName);
          return {
            tag: {
              connectOrCreate: {
                where: { slug: slugged },
                create: { name: tagName, slug: slugged },
              },
            },
          };
        }),
      },
    },
    include: { tags: { include: { tag: true } } },
  });

  await recordAuditLog({
    userId: session.user.id,
    action: "post:create",
    targetId: post.id,
    meta: { status: post.status },
  });

  await createPostRevisionSnapshot({
    prisma,
    post,
    userId: session.user.id,
    reason: post.status === "PUBLISHED" ? "publish" : data?.revisionReason ?? "autosave",
  });

  if (post.status === "SCHEDULED") {
    await recordAuditLog({
      userId: session.user.id,
      action: "post:scheduled",
      targetId: post.id,
      meta: { slug: post.slug, publishedAt: post.publishedAt?.toISOString() ?? null },
    });
  }

  if (post.status === "PUBLISHED") {
    await recordAuditLog({
      userId: session.user.id,
      action: "post:publish",
      targetId: post.id,
      meta: { slug: post.slug },
    });
    const publicUrl = `${siteConfig.url}/blog/${post.slug}`;
    await triggerOutbound("post.published", {
      id: post.id,
      slug: post.slug,
      status: post.status,
      url: publicUrl,
    });
    void notifySearchEngines();
  }

  return NextResponse.json({ post }, { status: 201 });
}
