/**
 * Minimal structural view of a Prisma model delegate with a unique `slug`
 * column. Both `prisma.page` and `prisma.post` satisfy it.
 */
export type SlugLookup = {
  findFirst(args: {
    where: { slug: string; NOT?: { id: string } };
    select: { id: true };
  }): Promise<{ id: string } | null>;
};

/**
 * Returns `baseSlug` if it is free, otherwise the first free `${baseSlug}-${n}`
 * (n = 1, 2, ...). When `excludeId` is given, a record with that id does not
 * count as a collision (so a record can keep its own slug on update).
 */
export async function ensureUniqueSlug(
  lookup: SlugLookup,
  baseSlug: string,
  excludeId?: string,
): Promise<string> {
  for (let counter = 0; ; counter += 1) {
    const candidate = counter === 0 ? baseSlug : `${baseSlug}-${counter}`;
    const existing = await lookup.findFirst({
      where: {
        slug: candidate,
        ...(excludeId ? { NOT: { id: excludeId } } : {}),
      },
      select: { id: true },
    });

    if (!existing) {
      return candidate;
    }
  }
}
