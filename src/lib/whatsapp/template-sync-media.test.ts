import { describe, expect, it } from 'vitest';

import { resolveSyncedHeaderMediaUrl } from './template-sync-media';

const SAMPLE = 'https://scontent.whatsapp.net/v/t61/sample.jpg?x=1';

describe('resolveSyncedHeaderMediaUrl', () => {
  it('uses Meta’s approved sample when the row has no media yet', () => {
    expect(
      resolveSyncedHeaderMediaUrl({ headerType: 'image', metaSample: SAMPLE, existingUrl: null }),
    ).toBe(SAMPLE);
    expect(
      resolveSyncedHeaderMediaUrl({ headerType: 'video', metaSample: SAMPLE, existingUrl: '  ' }),
    ).toBe(SAMPLE);
    expect(
      resolveSyncedHeaderMediaUrl({ headerType: 'document', metaSample: SAMPLE, existingUrl: undefined }),
    ).toBe(SAMPLE);
  });

  it('never overwrites media the user already set', () => {
    expect(
      resolveSyncedHeaderMediaUrl({
        headerType: 'image',
        metaSample: SAMPLE,
        existingUrl: 'https://cdn.example.com/mine.jpg',
      }),
    ).toBeUndefined();
  });

  it('ignores non-media headers', () => {
    expect(
      resolveSyncedHeaderMediaUrl({ headerType: 'text', metaSample: SAMPLE, existingUrl: null }),
    ).toBeUndefined();
    expect(
      resolveSyncedHeaderMediaUrl({ headerType: null, metaSample: SAMPLE, existingUrl: null }),
    ).toBeUndefined();
  });

  it('ignores a missing sample or an opaque upload handle that is not a URL', () => {
    expect(
      resolveSyncedHeaderMediaUrl({ headerType: 'image', metaSample: undefined, existingUrl: null }),
    ).toBeUndefined();
    expect(
      resolveSyncedHeaderMediaUrl({ headerType: 'image', metaSample: '4::aW1hZ2U=:e:1', existingUrl: null }),
    ).toBeUndefined();
  });
});
