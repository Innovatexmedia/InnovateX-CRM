import { describe, expect, it } from 'vitest';

import { pruneAudience, sameAudience, toggleAudienceTag } from './audience';

describe('toggleAudienceTag', () => {
  it('adds and removes a tag', () => {
    const added = toggleAudienceTag(
      { include: ['a'], exclude: [] },
      'include',
      'b'
    );
    expect(added).toEqual({ include: ['a', 'b'], exclude: [] });
    expect(toggleAudienceTag(added, 'include', 'a')).toEqual({
      include: ['b'],
      exclude: [],
    });
  });

  it('moves a tag across instead of putting it on both sides', () => {
    expect(
      toggleAudienceTag({ include: ['a'], exclude: ['b'] }, 'exclude', 'a')
    ).toEqual({
      include: [],
      exclude: ['b', 'a'],
    });
  });
});

describe('pruneAudience', () => {
  it('drops deleted tags from both sides', () => {
    expect(
      pruneAudience({ include: ['a', 'gone'], exclude: ['gone2', 'b'] }, [
        'a',
        'b',
      ])
    ).toEqual({
      include: ['a'],
      exclude: ['b'],
    });
  });
});

describe('sameAudience', () => {
  it('ignores order and notices a change on either side', () => {
    const base = { include: ['a', 'b'], exclude: ['c'] };
    expect(sameAudience(base, { include: ['b', 'a'], exclude: ['c'] })).toBe(
      true
    );
    expect(sameAudience(base, { include: ['a'], exclude: ['c'] })).toBe(false);
    expect(
      sameAudience(base, { include: ['a', 'b'], exclude: ['c', 'd'] })
    ).toBe(false);
  });
});
