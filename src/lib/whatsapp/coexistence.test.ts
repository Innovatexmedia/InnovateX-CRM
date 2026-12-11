import { describe, expect, it } from 'vitest';

import {
  COEXISTENCE_SYNC_WINDOW_MS,
  clampProgress,
  identityFromEcho,
  identityFromThread,
  interpretAccountUpdate,
  isCoexistenceWebhookField,
  isHistoryMessageFromBusiness,
  mapHistoryStatus,
  metaTimestampToIso,
  parseCoexistenceContent,
  parseStateSyncItem,
  planCoexistenceSync,
} from './coexistence';

describe('isCoexistenceWebhookField', () => {
  it('matches the four coexistence fields only', () => {
    for (const f of ['history', 'smb_app_state_sync', 'smb_message_echoes', 'account_update']) {
      expect(isCoexistenceWebhookField(f)).toBe(true);
    }
    expect(isCoexistenceWebhookField('messages')).toBe(false);
    expect(isCoexistenceWebhookField('message_template_status_update')).toBe(false);
  });
});

describe('parseCoexistenceContent', () => {
  it('reads text, media (with caption / filename) and locations', () => {
    expect(parseCoexistenceContent({ type: 'text', text: { body: 'hi' } })).toMatchObject({
      contentType: 'text',
      contentText: 'hi',
    });
    expect(
      parseCoexistenceContent({ type: 'image', image: { id: 'm1', mime_type: 'image/jpeg', caption: 'cap' } }),
    ).toMatchObject({ contentType: 'image', contentText: 'cap', mediaId: 'm1', mediaMime: 'image/jpeg' });
    expect(
      parseCoexistenceContent({ type: 'document', document: { id: 'd1', filename: 'a.pdf', mime_type: 'application/pdf' } }),
    ).toMatchObject({ contentType: 'document', contentText: 'a.pdf', fileName: 'a.pdf' });
    expect(
      parseCoexistenceContent({ type: 'location', location: { latitude: 1, longitude: 2, name: 'Home' } }).contentText,
    ).toBe('Home - 1,2');
  });

  it('maps stickers to image and history media placeholders to a marker', () => {
    expect(parseCoexistenceContent({ type: 'sticker', sticker: { id: 's' } }).contentType).toBe('image');
    expect(parseCoexistenceContent({ type: 'media_placeholder' })).toMatchObject({
      contentType: 'text',
      contentText: '[Media not available]',
      mediaId: null,
    });
  });

  it('never throws on unknown or malformed types', () => {
    expect(parseCoexistenceContent({ type: 'order' }).contentText).toBe('[Unsupported message type: order]');
    expect(parseCoexistenceContent({ type: 'text' }).contentText).toBeNull();
    expect(parseCoexistenceContent({}).contentType).toBe('text');
  });
});

describe('timestamps and statuses', () => {
  it('converts unix seconds', () => {
    expect(metaTimestampToIso('1700000000')).toBe('2023-11-14T22:13:20.000Z');
    expect(metaTimestampToIso(1700000000)).toBe('2023-11-14T22:13:20.000Z');
  });
  it('maps history statuses into the messages CHECK set', () => {
    expect(mapHistoryStatus('delivered')).toBe('delivered');
    expect(mapHistoryStatus('played')).toBe('read');
    expect(mapHistoryStatus('read')).toBe('read');
    expect(mapHistoryStatus('error')).toBe('failed');
    expect(mapHistoryStatus('pending')).toBe('sent');
    expect(mapHistoryStatus(undefined)).toBe('sent');
  });
  it('clamps progress', () => {
    expect(clampProgress(250)).toBe(100);
    expect(clampProgress(-3)).toBe(0);
    expect(clampProgress('abc')).toBeNull();
    expect(clampProgress(42.4)).toBe(42);
  });
});

describe('identities', () => {
  it('uses the echo recipient as the customer', () => {
    const id = identityFromEcho(
      { id: 'e', to: '+91 98765 43210', to_user_id: 'IN.123456789' },
      [{ wa_id: '919876543210', profile: { username: 'sam' }, user_id: 'IN.123456789' }],
    );
    expect(id.phone).toBe('919876543210');
    expect(id.waUserId).toBe('IN.123456789');
    expect(id.waUsername).toBe('sam');
  });

  it('builds a thread identity from context, falling back to a numeric thread id', () => {
    expect(identityFromThread({ id: 't', context: { wa_id: '15551234567' } }).phone).toBe('15551234567');
    expect(identityFromThread({ id: '15551234567' }).phone).toBe('15551234567');
    expect(identityFromThread({ id: 'abc-thread' }).phone).toBe('');
  });

  it('tells business-sent history messages from customer ones', () => {
    const thread = { context: { wa_id: '15551234567' } };
    expect(isHistoryMessageFromBusiness({ from: '15551234567' }, thread, '+1 555 000 9999')).toBe(false);
    expect(isHistoryMessageFromBusiness({ from: '15550009999' }, thread, '+1 555 000 9999')).toBe(true);
    // BSUID-only thread
    const bs = { context: { user_id: 'US.111111' } };
    expect(isHistoryMessageFromBusiness({ from_user_id: 'US.111111' }, bs, '15550009999')).toBe(false);
    expect(isHistoryMessageFromBusiness({ from: '15550009999' }, bs, '15550009999')).toBe(true);
  });
});

describe('interpretAccountUpdate', () => {
  it('disconnects on PARTNER_REMOVED / ACCOUNT_OFFBOARDED and reconnects on ACCOUNT_RECONNECTED', () => {
    const removed = interpretAccountUpdate({
      event: 'PARTNER_REMOVED',
      disconnection_info: { reason: 'PRIMARY_INACTIVITY', initiated_by: 'SYSTEM' },
    });
    expect(removed.status).toBe('disconnected');
    expect(removed.reason).toContain('14 days');
    expect(interpretAccountUpdate({ event: 'ACCOUNT_OFFBOARDED' }).status).toBe('disconnected');
    expect(interpretAccountUpdate({ event: 'ACCOUNT_RECONNECTED' })).toMatchObject({ status: 'connected', reason: null });
  });
  it('ignores unrelated account_update events', () => {
    expect(interpretAccountUpdate({ event: 'ACCOUNT_VIOLATION' }).status).toBeNull();
    expect(interpretAccountUpdate(null).status).toBeNull();
  });
});

describe('parseStateSyncItem', () => {
  it('parses contacts and ignores other item types', () => {
    expect(
      parseStateSyncItem({
        type: 'contact',
        action: 'add',
        contact: { full_name: 'Sam Lee', phone_number: '+1 (555) 123-4567' },
      }),
    ).toMatchObject({ action: 'add', fullName: 'Sam Lee', phone: '15551234567' });
    expect(parseStateSyncItem({ type: 'other' })).toBeNull();
    expect(parseStateSyncItem({ type: 'contact', action: 'remove', contact: { phone_number: '1555' } })?.action).toBe('remove');
  });
});

describe('planCoexistenceSync', () => {
  const onboarded = '2026-12-10T10:00:00.000Z';
  const at = (ms: number) => new Date(new Date(onboarded).getTime() + ms);

  it('plans both syncs inside the window', () => {
    const p = planCoexistenceSync({ onboardedAt: onboarded, contactsRequestedAt: null, historyRequestedAt: null }, at(1000));
    expect(p).toMatchObject({ contacts: true, history: true, expired: false });
    expect(p.deadline).toBe(at(COEXISTENCE_SYNC_WINDOW_MS).toISOString());
  });

  it('never repeats a sync that already ran (each runs once)', () => {
    const p = planCoexistenceSync(
      { onboardedAt: onboarded, contactsRequestedAt: onboarded, historyRequestedAt: null },
      at(1000),
    );
    expect(p).toMatchObject({ contacts: false, history: true });
  });

  it('plans nothing and flags expiry after 24h with work outstanding', () => {
    const p = planCoexistenceSync(
      { onboardedAt: onboarded, contactsRequestedAt: null, historyRequestedAt: null },
      at(COEXISTENCE_SYNC_WINDOW_MS + 1),
    );
    expect(p).toMatchObject({ contacts: false, history: false, expired: true });
  });

  it('is not "expired" when everything was already requested', () => {
    const p = planCoexistenceSync(
      { onboardedAt: onboarded, contactsRequestedAt: onboarded, historyRequestedAt: onboarded },
      at(COEXISTENCE_SYNC_WINDOW_MS * 3),
    );
    expect(p.expired).toBe(false);
  });
});
