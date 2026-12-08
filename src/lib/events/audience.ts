/** Client-safe audience-tag helpers for the create wizard and the edit dialog. */

export interface AudienceTags {
  include: string[];
  exclude: string[];
}

/** Add or remove a tag on one side. A tag is never on both sides at once. */
export function toggleAudienceTag(
  a: AudienceTags,
  side: keyof AudienceTags,
  id: string
): AudienceTags {
  const other = side === 'include' ? 'exclude' : 'include';
  const on = a[side].includes(id);
  return {
    ...a,
    [side]: on ? a[side].filter((x) => x !== id) : [...a[side], id],
    [other]: on ? a[other] : a[other].filter((x) => x !== id),
  };
}

/**
 * Drop ids of tags that have since been deleted. Campaigns store plain id
 * arrays, so they can linger there, and the API rejects unknown ids.
 */
export function pruneAudience(
  a: AudienceTags,
  existingTagIds: string[]
): AudienceTags {
  const known = new Set(existingTagIds);
  return {
    include: a.include.filter((id) => known.has(id)),
    exclude: a.exclude.filter((id) => known.has(id)),
  };
}

export function sameAudience(a: AudienceTags, b: AudienceTags): boolean {
  const same = (x: string[], y: string[]) =>
    x.length === y.length && x.every((id) => y.includes(id));
  return same(a.include, b.include) && same(a.exclude, b.exclude);
}
