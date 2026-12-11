import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('./meta-api', () => ({
  requestSmbAppData: h.request,
  MetaApiError: class MetaApiError extends Error {},
  describeMetaError: (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback),
}));

import { runCoexistenceSync } from './coexistence-sync';

function makeDb() {
  const updates: Record<string, unknown>[] = [];
  const db = {
    from: () => ({
      update: (patch: Record<string, unknown>) => {
        updates.push(patch);
        return { eq: async () => ({ error: null }) };
      },
    }),
  };
  return { db, updates };
}

const base = { accountId: 'acc', phoneNumberId: 'pn', accessToken: 't' };
const onboarded = '2026-12-10T10:00:00.000Z';
const soon = new Date('2026-12-10T10:05:00.000Z');

beforeEach(() => {
  h.request.mockReset();
  h.request.mockImplementation(async ({ syncType }: { syncType: string }) => ({ requestId: `req-${syncType}` }));
});

describe('runCoexistenceSync', () => {
  it('requests contacts first, then history, and records both', async () => {
    const { db, updates } = makeDb();
    const r = await runCoexistenceSync({
      ...base,
      db,
      state: { onboardedAt: onboarded, contactsRequestedAt: null, historyRequestedAt: null },
      now: soon,
    });
    expect(h.request.mock.calls.map((c) => c[0].syncType)).toEqual(['smb_app_state_sync', 'history']);
    expect(r).toMatchObject({ contacts: 'requested', history: 'requested', error: null });
    expect(updates.some((u) => u.coexistence_contacts_request_id === 'req-smb_app_state_sync')).toBe(true);
    expect(updates.some((u) => u.coexistence_history_status === 'requested')).toBe(true);
  });

  it('does not repeat a sync that was already requested', async () => {
    const { db } = makeDb();
    const r = await runCoexistenceSync({
      ...base,
      db,
      state: { onboardedAt: onboarded, contactsRequestedAt: onboarded, historyRequestedAt: null },
      now: soon,
    });
    expect(h.request.mock.calls.map((c) => c[0].syncType)).toEqual(['history']);
    expect(r.contacts).toBe('skipped');
  });

  it('stops after a failed contacts request and reports why (history not attempted)', async () => {
    h.request.mockRejectedValueOnce(new Error('Meta says no'));
    const { db, updates } = makeDb();
    const r = await runCoexistenceSync({
      ...base,
      db,
      state: { onboardedAt: onboarded, contactsRequestedAt: null, historyRequestedAt: null },
      now: soon,
    });
    expect(h.request).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ contacts: 'failed', history: 'skipped' });
    expect(r.error).toContain('Meta says no');
    expect(updates.at(-1)?.coexistence_sync_error).toContain('Contacts');
  });

  it('does not call Meta once the 24h window has passed', async () => {
    const { db } = makeDb();
    const r = await runCoexistenceSync({
      ...base,
      db,
      state: { onboardedAt: onboarded, contactsRequestedAt: null, historyRequestedAt: null },
      now: new Date('2026-12-11T10:00:01.000Z'),
    });
    expect(h.request).not.toHaveBeenCalled();
    expect(r.expired).toBe(true);
    expect(r.error).toContain('24-hour');
  });
});
