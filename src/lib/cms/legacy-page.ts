import type { PostStatus } from "@prisma/client";

/** Row shape returned by the ETL's raw `SELECT ... FROM Page` on the legacy MySQL DB. */
export type LegacyPageRow = {
  readonly id: string;
  readonly title: string;
  readonly slug: string;
  readonly contentMdx: string;
  readonly published: unknown;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type MappedLegacyPage = {
  readonly id: string;
  readonly title: string;
  readonly slug: string;
  readonly contentMdx: string;
  readonly status: PostStatus;
  readonly publishedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type LegacyPageMapResult =
  | { readonly ok: true; readonly page: MappedLegacyPage }
  | { readonly ok: false; readonly error: string };

function parseLegacyPublished(value: unknown): boolean | null {
  if (value === true || value === 1) {
    return true;
  }
  if (value === false || value === 0) {
    return false;
  }
  // MySQL BOOLEAN is TINYINT(1); some drivers surface it as bigint.
  if (typeof value === "bigint" && (value === BigInt(0) || value === BigInt(1))) {
    return value === BigInt(1);
  }
  return null;
}

/**
 * Maps a legacy Page row (boolean `published` column) to the current
 * `status`/`publishedAt` model. Deterministic: `publishedAt` comes from the row's
 * `updatedAt`, so re-running the ETL yields identical output.
 */
export function mapLegacyPage(row: LegacyPageRow): LegacyPageMapResult {
  const published = parseLegacyPublished(row.published);
  if (published === null) {
    let rendered: string;
    try {
      rendered = typeof row.published === "bigint" ? `${row.published}n` : JSON.stringify(row.published) ?? String(row.published);
    } catch {
      rendered = String(row.published);
    }
    return { ok: false, error: `Invalid legacy published value: ${rendered}` };
  }

  return {
    ok: true,
    page: {
      id: row.id,
      title: row.title,
      slug: row.slug,
      contentMdx: row.contentMdx,
      status: published ? "PUBLISHED" : "DRAFT",
      publishedAt: published ? new Date(row.updatedAt.getTime()) : null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    },
  };
}
