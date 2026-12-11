import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./encryption', () => ({ decrypt: vi.fn(() => 'token') }));
vi.mock('./meta-api', () => ({
  getMediaUrl: vi.fn(async () => ({ url: 'https://lookaside.example/x', mimeType: 'image/jpeg', fileSize: 10 })),
}));
vi.mock('./mirror-inbound-media', () => ({ mirrorInboundMedia: vi.fn(async () => 'https://cdn.example/m.jpg') }));
vi.mock('./inbound-resolve', () => ({
  findOrCreateContact: vi.fn(async () => ({ contact: { id: 'contact-1' }, wasCreated: true })),
  findOrCreateConversation: vi.fn(async () => ({
    conversation: { id: 'conv-1', last_message_at: null },
    created: true,
  })),
}));

import { handleCoexistenceWebhookChange } from './coexistence-handlers';
import { findOrCreateContact } from './inbound-resolve';

interface Call {
  table: string;
  op: 'select' | 'update' | 'upsert';
  payload?: unknown;
  opts?: unknown;
}

function makeDb(opts: { upsertResult?: { id: string }[]; configs?: unknown[] } = {}) {
  const calls: Call[] = [];
  const configs = opts.configs ?? [
    {
      id: 'cfg-1',
      account_id: 'acc-1',
      user_id: 'user-1',
      access_token: 'enc',
      mirror_inbound_media: true,
      coexistence_history_progress: 0,
      coexistence_history_status: 'requested',
    },
  ];
  const db = {
    storage: {},
    from(table: string) {
      let op: Call['op'] = 'select';
      const b: Record<string, unknown> = {
        select: () => b,
        eq: () => b,
        update: (payload: unknown) => {
          op = 'update';
          calls.push({ table, op, payload });
          return b;
        },
        upsert: (payload: unknown, o: unknown) => {
          op = 'upsert';
          calls.push({ table, op, payload, opts: o });
          return b;
        },
        then: (resolve: (v: unknown) => void) => {
          if (table === 'whatsapp_config' && op === 'select') return resolve({ data: configs, error: null });
          if (op === 'upsert') return resolve({ data: opts.upsertResult ?? [{ id: 'm1' }], error: null });
          return resolve({ data: null, error: null });
        },
      };
      return b;
    },
  };
  return { db, calls };
}

const meta = { phone_number_id: 'pn-1', display_phone_number: '+1 555 000 9999' };

beforeEach(() => vi.clearAllMocks());

describe('smb_message_echoes', () => {
  it('stores a phone-typed message as an agent message tagged business_app, without touching unread', async () => {
    const { db, calls } = makeDb();
    await handleCoexistenceWebhookChange(
      {
        field: 'smb_message_echoes',
        wabaId: 'waba-1',
        value: {
          metadata: meta,
          contacts: [{ wa_id: '15551234567', profile: { username: 'sam' } }],
          message_echoes: [
            { from: '15550009999', to: '15551234567', id: 'wamid.E1', timestamp: '1700000000', type: 'text', text: { body: 'Hello from phone' } },
          ],
        },
      },
      db,
    );

    const insert = calls.find((c) => c.table === 'messages' && c.op === 'upsert');
    expect(insert?.payload).toMatchObject({
      conversation_id: 'conv-1',
      sender_type: 'agent',
      content_type: 'text',
      content_text: 'Hello from phone',
      message_id: 'wamid.E1',
      status: 'sent',
      source: 'business_app',
      created_at: '2023-11-14T22:13:20.000Z',
    });
    expect(insert?.opts).toEqual({ onConflict: 'conversation_id,message_id', ignoreDuplicates: true });

    const preview = calls.find((c) => c.table === 'conversations' && c.op === 'update');
    expect(preview?.payload).toMatchObject({ last_message_text: 'Hello from phone' });
    expect(JSON.stringify(preview?.payload)).not.toContain('unread');
  });

  it('skips the preview update for a replayed echo', async () => {
    const { db, calls } = makeDb({ upsertResult: [] });
    await handleCoexistenceWebhookChange(
      {
        field: 'smb_message_echoes',
        wabaId: 'w',
        value: { metadata: meta, message_echoes: [{ to: '15551234567', id: 'wamid.E1', timestamp: '1700000000', type: 'text', text: { body: 'x' } }] },
      },
      db,
    );
    expect(calls.some((c) => c.table === 'conversations')).toBe(false);
  });

  it('mirrors echoed media', async () => {
    const { db, calls } = makeDb();
    await handleCoexistenceWebhookChange(
      {
        field: 'smb_message_echoes',
        wabaId: 'w',
        value: {
          metadata: meta,
          message_echoes: [{ to: '15551234567', id: 'wamid.E2', timestamp: '1700000000', type: 'image', image: { id: 'media-1', mime_type: 'image/jpeg' } }],
        },
      },
      db,
    );
    const insert = calls.find((c) => c.table === 'messages' && c.op === 'upsert');
    expect(insert?.payload).toMatchObject({ content_type: 'image', media_url: 'https://cdn.example/m.jpg', media_type: 'image/jpeg' });
  });
});

describe('history', () => {
  const history = (progress: number) => ({
    metadata: meta,
    history: [
      {
        metadata: { phase: 0, chunk_order: 1, progress },
        threads: [
          {
            id: '15551234567',
            context: { wa_id: '15551234567' },
            messages: [
              { id: 'h1', from: '15551234567', timestamp: '1700000000', type: 'text', text: { body: 'hi' }, history_context: { status: 'read' } },
              { id: 'h2', from: '15550009999', timestamp: '1700000100', type: 'text', text: { body: 'hello' }, history_context: { status: 'delivered' } },
              { id: 'h3', from: '15550009999', timestamp: '1700000200', type: 'media_placeholder', history_context: { status: 'sent' } },
            ],
          },
        ],
      },
    ],
  });

  it('imports both directions idempotently, tagged history_sync, and tracks progress', async () => {
    const { db, calls } = makeDb();
    await handleCoexistenceWebhookChange({ field: 'history', wabaId: 'w', value: history(40) }, db);

    const insert = calls.find((c) => c.table === 'messages' && c.op === 'upsert');
    const rows = insert?.payload as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ sender_type: 'customer', status: 'delivered', source: 'history_sync' });
    expect(rows[1]).toMatchObject({ sender_type: 'agent', status: 'delivered', source: 'history_sync' });
    expect(rows[2]).toMatchObject({ content_text: '[Media not available]' });
    expect(insert?.opts).toEqual({ onConflict: 'conversation_id,message_id', ignoreDuplicates: true });

    const progress = calls.find((c) => c.table === 'whatsapp_config' && c.op === 'update');
    expect(progress?.payload).toMatchObject({ coexistence_history_progress: 40, coexistence_history_status: 'in_progress' });
  });

  it('marks the import complete at 100%', async () => {
    const { db, calls } = makeDb();
    await handleCoexistenceWebhookChange({ field: 'history', wabaId: 'w', value: history(100) }, db);
    const progress = calls.find((c) => c.table === 'whatsapp_config' && c.op === 'update');
    expect(progress?.payload).toMatchObject({ coexistence_history_progress: 100, coexistence_history_status: 'complete' });
  });

  it('records when the business declined history sharing', async () => {
    const { db, calls } = makeDb();
    await handleCoexistenceWebhookChange(
      {
        field: 'history',
        wabaId: 'w',
        value: { metadata: meta, history: [{ errors: [{ code: 2593109, title: 'History sync is turned off' }] }] },
      },
      db,
    );
    const upd = calls.find((c) => c.table === 'whatsapp_config' && c.op === 'update');
    expect(upd?.payload).toMatchObject({ coexistence_history_status: 'declined' });
    expect(calls.some((c) => c.table === 'messages')).toBe(false);
  });
});

describe('smb_app_state_sync', () => {
  it('creates contacts for add/edit and never deletes on remove', async () => {
    const { db } = makeDb();
    await handleCoexistenceWebhookChange(
      {
        field: 'smb_app_state_sync',
        wabaId: 'w',
        value: {
          metadata: meta,
          state_sync: [
            { type: 'contact', action: 'add', contact: { full_name: 'Sam Lee', phone_number: '15551234567' } },
            { type: 'contact', action: 'remove', contact: { phone_number: '15559999999' } },
          ],
        },
      },
      db,
    );
    expect(findOrCreateContact).toHaveBeenCalledTimes(1);
    expect(vi.mocked(findOrCreateContact).mock.calls[0][3]).toMatchObject({ phone: '15551234567', name: 'Sam Lee' });
  });
});

describe('account_update', () => {
  it('marks the connection disconnected on PARTNER_REMOVED', async () => {
    const { db, calls } = makeDb();
    await handleCoexistenceWebhookChange(
      { field: 'account_update', wabaId: 'waba-1', value: { event: 'PARTNER_REMOVED', disconnection_info: { reason: 'CHANGE_NUMBER' } } },
      db,
    );
    const upd = calls.find((c) => c.table === 'whatsapp_config' && c.op === 'update');
    expect(upd?.payload).toMatchObject({ status: 'disconnected' });
  });

  it('does nothing for unrelated events', async () => {
    const { db, calls } = makeDb();
    await handleCoexistenceWebhookChange({ field: 'account_update', wabaId: 'w', value: { event: 'ACCOUNT_VIOLATION' } }, db);
    expect(calls).toHaveLength(0);
  });
});

describe('unknown phone number', () => {
  it('ignores events for a number we have no unique config for', async () => {
    const { db, calls } = makeDb({ configs: [] });
    await handleCoexistenceWebhookChange(
      { field: 'smb_message_echoes', wabaId: 'w', value: { metadata: meta, message_echoes: [{ to: '1', id: 'x', type: 'text' }] } },
      db,
    );
    expect(calls.some((c) => c.table === 'messages')).toBe(false);
  });
});
