import { beforeEach, describe, expect, it, vi } from 'vitest';

import { GET } from './route';

const { resolveEventAudience, state } = vi.hoisted(() => ({
  resolveEventAudience: vi.fn(async () => []),
  state: { due: [] as unknown[], fresh: {} as unknown },
}));

vi.mock('@/lib/events/service', () => ({
  eventContextOf: vi.fn(),
  fetchCustomValues: vi.fn(),
  resolveEventAudience,
}));

// Every query chain resolves to a canned answer for its table.
vi.mock('@/lib/automations/admin-client', () => ({
  supabaseAdmin: () => ({
    from(table: string) {
      let single = false;
      const b: Record<string, unknown> = {};
      for (const m of [
        'select',
        'update',
        'eq',
        'lt',
        'lte',
        'order',
        'limit',
        'in',
      ])
        b[m] = () => b;
      b.maybeSingle = () => {
        single = true;
        return b;
      };
      b.then = (resolve: (v: unknown) => void) => {
        if (table === 'event_campaigns') return resolve({ data: state.fresh });
        if (table === 'broadcasts') return resolve({ data: null });
        return resolve({
          data: single ? { id: 'r1' } : state.due,
          error: null,
          count: 1,
        });
      };
      return b;
    },
  }),
}));

describe('events cron', () => {
  beforeEach(() => {
    process.env.AUTOMATION_CRON_SECRET = 'secret';
  });

  it('uses the audience tags as edited after the run picked up the reminder', async () => {
    const campaign = {
      id: 'c1',
      status: 'active',
      event_at: new Date(Date.now() + 3600_000).toISOString(),
      audience_tag_ids: ['test-tag'],
      exclude_tag_ids: [],
    };
    state.due = [
      {
        id: 'r1',
        offset_minutes: -60,
        send_at: new Date().toISOString(),
        event_campaigns: campaign,
      },
    ];
    state.fresh = {
      ...campaign,
      audience_tag_ids: ['real-tag'],
      exclude_tag_ids: ['skip-tag'],
    };

    await GET(
      new Request('http://x/api/events/cron', {
        headers: { 'x-cron-secret': 'secret' },
      })
    );

    expect(resolveEventAudience).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        audience_tag_ids: ['real-tag'],
        exclude_tag_ids: ['skip-tag'],
      })
    );
  });
});
