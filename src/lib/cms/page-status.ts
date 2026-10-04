import type { PostStatus, Prisma } from "@prisma/client";

/**
 * Page publication state lives in `status` + `publishedAt` (the boolean `published`
 * column was dropped by migration 20260801200700). These helpers are the single
 * source of truth for how the public site filters pages and how the admin form's
 * `published` boolean maps onto the stored fields.
 */

export type PageStatusFields = {
  readonly status: PostStatus;
  readonly publishedAt: Date | null;
};

export type PageTransition = "page:publish" | "page:unpublish" | "page:update";

/**
 * Filter for pages that are visible on the public site. Shared by `/api/pages`,
 * `/(public)/[slug]` and the sitemap so the three can never disagree.
 */
export function publishedPageWhere(now: Date = new Date()): Prisma.PageWhereInput {
  return { status: "PUBLISHED", publishedAt: { lte: now } };
}

export function isPagePublished(page: { readonly status: PostStatus }): boolean {
  return page.status === "PUBLISHED";
}

/**
 * Maps the admin form's `published` boolean onto `status`/`publishedAt`.
 * - `published: false` always returns the page to DRAFT with no publish time.
 * - Re-saving an already PUBLISHED page keeps its original `publishedAt`.
 * - Any other page (DRAFT, SCHEDULED, ...) that receives `published: true` is
 *   published now.
 */
export function resolvePageStatusWrite(
  published: boolean,
  existing?: PageStatusFields | null,
  now: Date = new Date(),
): { status: PostStatus; publishedAt: Date | null } {
  if (!published) {
    return { status: "DRAFT", publishedAt: null };
  }
  if (existing?.status === "PUBLISHED") {
    return { status: "PUBLISHED", publishedAt: existing.publishedAt ?? now };
  }
  return { status: "PUBLISHED", publishedAt: now };
}

/** Audit action derived from the `previous -> next` status transition. */
export function pageTransition(previous: PostStatus | null, next: PostStatus): PageTransition {
  const wasPublished = previous === "PUBLISHED";
  const isPublished = next === "PUBLISHED";
  if (!wasPublished && isPublished) {
    return "page:publish";
  }
  if (wasPublished && !isPublished) {
    return "page:unpublish";
  }
  return "page:update";
}

/** Adds the derived legacy `published` field kept for API/export compatibility. */
export function withDerivedPublished<T extends { readonly status: PostStatus }>(
  page: T,
): T & { published: boolean } {
  return { ...page, published: isPagePublished(page) };
}
