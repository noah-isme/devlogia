import { NextResponse } from "next/server";
import { z } from "zod";

import { auth } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { computeLineDiff } from "@/lib/cms/line-diff";
import { prisma } from "@/lib/prisma";

const querySchema = z.object({
  from: z.string().min(1), // revision ID to diff from
  to: z.string().min(1),   // revision ID to diff to
});

type RouteParams = {
  params: Promise<{ id: string }>;
};

export async function GET(request: Request, { params }: RouteParams) {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (!can(session.user, "post:read")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { id } = await params;
  const url = new URL(request.url);
  const parsed = querySchema.safeParse(Object.fromEntries(url.searchParams));

  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const { from: fromId, to: toId } = parsed.data;

  const post = await prisma.post.findUnique({
    where: { id },
    select: { id: true, title: true, slug: true, contentMdx: true },
  });

  if (!post) {
    return NextResponse.json({ error: "Post not found" }, { status: 404 });
  }

  const [fromRevision, toRevision] = await Promise.all([
    prisma.postRevision.findFirst({
      where: { id: fromId, postId: id },
      select: { id: true, title: true, contentMdx: true, createdAt: true },
    }),
    prisma.postRevision.findFirst({
      where: { id: toId, postId: id },
      select: { id: true, title: true, contentMdx: true, createdAt: true },
    }),
  ]);

  if (!fromRevision || !toRevision) {
    return NextResponse.json({ error: "One or both revisions not found" }, { status: 404 });
  }

  const fromContent = fromRevision.contentMdx ?? "";
  const toContent = toRevision.contentMdx ?? "";
  const diffLines = computeLineDiff(fromContent, toContent);

  const stats = {
    adds: diffLines.filter((l) => l.type === "add").length,
    deletes: diffLines.filter((l) => l.type === "delete").length,
    same: diffLines.filter((l) => l.type === "same").length,
  };

  return NextResponse.json({
    post: { id: post.id, title: post.title, slug: post.slug },
    from: { id: fromRevision.id, title: fromRevision.title, createdAt: fromRevision.createdAt },
    to: { id: toRevision.id, title: toRevision.title, createdAt: toRevision.createdAt },
    diffLines,
    stats,
  });
}