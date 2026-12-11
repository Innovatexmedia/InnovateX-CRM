/**
 * Webhook handlers for WhatsApp Business app coexistence.
 *
 * Entry point: `handleCoexistenceWebhookChange`, called from the main
 * WhatsApp webhook for the fields in `isCoexistenceWebhookField`.
 *
 * Design rules (these rows are history / phone-app activity, not new
 * inbound customer messages):
 *   - nothing here triggers flows, automations, AI replies, opt-keyword
 *     matching or public webhooks, and nothing bumps `unread_count`;
 *   - every insert is idempotent on (conversation_id, message_id), so a
 *     Meta retry or a replayed history chunk never duplicates a message;
 *   - media is best-effort — a failed download leaves a text marker
 *     instead of failing the whole chunk (a throw would make Meta retry
 *     the delivery).
 */

import { decrypt } from './encryption'
import { getMediaUrl } from './meta-api'
import { mirrorInboundMedia } from './mirror-inbound-media'
import { hasUsableIdentity, type WaContactPayload } from './wa-identity'
import { findOrCreateContact, findOrCreateConversation } from './inbound-resolve'
import {
  HISTORY_DECLINED_CODE,
  clampProgress,
  identityFromEcho,
  identityFromThread,
  interpretAccountUpdate,
  isHistoryMessageFromBusiness,
  mapHistoryStatus,
  metaTimestampToIso,
  parseCoexistenceContent,
  parseStateSyncItem,
  type CoexistenceMessage,
  type HistoryChunkMeta,
  type HistoryThread,
} from './coexistence'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any

export interface CoexistenceChange {
  field: string
  value: unknown
  /** `entry.id` — the WABA id. */
  wabaId: string
}

interface ConfigRow {
  id: string
  account_id: string
  user_id: string
  access_token: string
  mirror_inbound_media?: boolean | null
  coexistence_history_progress?: number | null
  coexistence_history_status?: string | null
}

function obj(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}
function arr<T = unknown>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : []
}

export async function handleCoexistenceWebhookChange(change: CoexistenceChange, db: Db): Promise<void> {
  if (change.field === 'account_update') {
    await handleAccountUpdate(change.wabaId, change.value, db)
    return
  }

  const value = obj(change.value)
  const phoneNumberId = obj(value.metadata).phone_number_id
  if (typeof phoneNumberId !== 'string') return

  const { data: rows, error } = await db
    .from('whatsapp_config')
    .select(
      'id, account_id, user_id, access_token, mirror_inbound_media, coexistence_history_progress, coexistence_history_status',
    )
    .eq('phone_number_id', phoneNumberId)
  if (error) {
    console.error('[coexistence] config lookup failed:', error.message)
    return
  }
  if (!rows || rows.length !== 1) {
    console.error(`[coexistence] ${change.field}: no unique config for phone_number_id`, phoneNumberId)
    return
  }
  const config = rows[0] as ConfigRow
  const displayPhone = obj(value.metadata).display_phone_number as string | undefined

  switch (change.field) {
    case 'smb_message_echoes':
      await handleEchoes(db, config, value)
      break
    case 'history':
      await handleHistory(db, config, value, displayPhone)
      break
    case 'smb_app_state_sync':
      await handleStateSync(db, config, value)
      break
  }
}

// ------------------------------------------------------------------
// account_update
// ------------------------------------------------------------------

async function handleAccountUpdate(wabaId: string, value: unknown, db: Db): Promise<void> {
  const effect = interpretAccountUpdate(value)
  if (!effect.status) return

  const patch: Record<string, unknown> = {
    status: effect.status,
    coexistence_disconnect_reason: effect.reason,
    updated_at: new Date().toISOString(),
  }
  if (effect.status === 'connected') patch.connected_at = new Date().toISOString()

  const { error } = await db.from('whatsapp_config').update(patch).eq('waba_id', wabaId)
  if (error) console.error('[coexistence] account_update failed:', error.message)
}

// ------------------------------------------------------------------
// Media (echoes only — history ships placeholders)
// ------------------------------------------------------------------

async function resolveMedia(
  db: Db,
  config: ConfigRow,
  accessToken: string,
  message: CoexistenceMessage,
  mediaId: string,
  fileName: string | null,
): Promise<string | null> {
  try {
    const info = await getMediaUrl({ mediaId, accessToken })
    if (config.mirror_inbound_media !== false) {
      const mirrored = await mirrorInboundMedia({
        storage: db.storage,
        accountId: config.account_id,
        mediaId,
        downloadUrl: info.url,
        accessToken,
        mimeType: info.mimeType,
        fileSize: info.fileSize,
        fileName,
        messageTimestamp: String(message.timestamp ?? ''),
      })
      if (mirrored) return mirrored
    }
    return `/api/whatsapp/media/${mediaId}`
  } catch (err) {
    console.error('[coexistence] media fetch failed:', mediaId, err instanceof Error ? err.message : err)
    return null
  }
}

// ------------------------------------------------------------------
// smb_message_echoes — messages typed in the WhatsApp Business app
// ------------------------------------------------------------------

async function handleEchoes(db: Db, config: ConfigRow, value: Record<string, unknown>): Promise<void> {
  const echoes = arr<CoexistenceMessage>(value.message_echoes)
  if (echoes.length === 0) return
  const contacts = arr<WaContactPayload>(value.contacts)

  let accessToken: string | null = null
  const token = () => (accessToken ??= decrypt(config.access_token))

  for (const echo of echoes) {
    if (!echo.id || echo.type === 'reaction') continue

    const identity = identityFromEcho(echo, contacts)
    if (!hasUsableIdentity(identity)) {
      console.error('[coexistence] echo has no customer identity; skipping', echo.id)
      continue
    }
    const contact = await findOrCreateContact(db, config.account_id, config.user_id, identity)
    if (!contact) continue
    const conv = await findOrCreateConversation(db, config.account_id, config.user_id, contact.contact.id)
    if (!conv) continue

    const content = parseCoexistenceContent(echo)
    const mediaUrl = content.mediaId
      ? await resolveMedia(db, config, token(), echo, content.mediaId, content.fileName)
      : null
    const createdAt = metaTimestampToIso(echo.timestamp)

    const { data: inserted, error } = await db
      .from('messages')
      .upsert(
        {
          conversation_id: conv.conversation.id,
          sender_type: 'agent',
          content_type: content.contentType,
          content_text: content.contentText,
          media_url: mediaUrl,
          media_type: content.mediaMime,
          message_id: echo.id,
          status: 'sent',
          created_at: createdAt,
          source: 'business_app',
        },
        { onConflict: 'conversation_id,message_id', ignoreDuplicates: true },
      )
      .select('id')
    if (error) {
      console.error('[coexistence] echo insert failed:', error.message)
      continue
    }
    if (!inserted || inserted.length === 0) continue // replay

    // Show the phone-typed message as the thread preview, without
    // touching unread_count (the business wrote it, nobody needs a nudge).
    await bumpConversationPreview(db, conv.conversation, content.contentText || `[${echo.type ?? 'message'}]`, createdAt)
  }
}

/** Refresh the conversation preview, but only when this message is newer than what's shown. */
async function bumpConversationPreview(
  db: Db,
  conversation: { id: string; last_message_at?: string | null },
  text: string,
  createdAtIso: string,
): Promise<void> {
  if (conversation.last_message_at && new Date(conversation.last_message_at) >= new Date(createdAtIso)) return
  const { error } = await db
    .from('conversations')
    .update({ last_message_text: text, last_message_at: createdAtIso, updated_at: new Date().toISOString() })
    .eq('id', conversation.id)
  if (error) console.error('[coexistence] conversation preview update failed:', error.message)
}

// ------------------------------------------------------------------
// history
// ------------------------------------------------------------------

interface HistoryItem {
  metadata?: HistoryChunkMeta
  threads?: HistoryThread[]
  errors?: Array<{ code?: number; title?: string; message?: string; error_data?: { details?: string } }>
}

async function handleHistory(
  db: Db,
  config: ConfigRow,
  value: Record<string, unknown>,
  displayPhone: string | undefined,
): Promise<void> {
  for (const item of arr<HistoryItem>(value.history)) {
    // The business can decline history sharing in the Business app.
    const error = item.errors?.[0]
    if (error) {
      const declined = error.code === HISTORY_DECLINED_CODE
      await db
        .from('whatsapp_config')
        .update({
          coexistence_history_status: declined ? 'declined' : config.coexistence_history_status ?? 'requested',
          coexistence_sync_error: declined
            ? 'The business chose not to share chat history from the WhatsApp Business app.'
            : `History sync error ${error.code ?? ''}: ${error.error_data?.details ?? error.title ?? error.message ?? 'unknown'}`,
          updated_at: new Date().toISOString(),
        })
        .eq('id', config.id)
      continue
    }

    for (const thread of item.threads ?? []) {
      await importThread(db, config, thread, displayPhone)
    }

    const progress = clampProgress(item.metadata?.progress)
    if (progress !== null) {
      const best = Math.max(progress, config.coexistence_history_progress ?? 0)
      config.coexistence_history_progress = best
      await db
        .from('whatsapp_config')
        .update({
          coexistence_history_progress: best,
          coexistence_history_status: best >= 100 ? 'complete' : 'in_progress',
          coexistence_sync_error: null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', config.id)
    }
  }
}

async function importThread(
  db: Db,
  config: ConfigRow,
  thread: HistoryThread,
  displayPhone: string | undefined,
): Promise<void> {
  const messages = (thread.messages ?? []).filter((m) => m.id && m.type !== 'reaction')
  if (messages.length === 0) return

  const identity = identityFromThread(thread)
  if (!hasUsableIdentity(identity)) {
    console.error('[coexistence] history thread has no customer identity; skipping', thread.id)
    return
  }
  const contact = await findOrCreateContact(db, config.account_id, config.user_id, identity)
  if (!contact) return
  const conv = await findOrCreateConversation(db, config.account_id, config.user_id, contact.contact.id)
  if (!conv) return

  let newest: { at: string; text: string } | null = null
  const rows = messages.map((m) => {
    const content = parseCoexistenceContent(m)
    const createdAt = metaTimestampToIso(m.timestamp)
    const fromBusiness = isHistoryMessageFromBusiness(m, thread, displayPhone)
    if (!newest || createdAt > newest.at) {
      newest = { at: createdAt, text: content.contentText || `[${m.type ?? 'message'}]` }
    }
    return {
      conversation_id: conv.conversation.id,
      sender_type: fromBusiness ? 'agent' : 'customer',
      content_type: content.contentType,
      content_text: content.contentText,
      media_url: null,
      media_type: content.mediaMime,
      message_id: m.id,
      // Customer messages we are only learning about now are, by
      // definition, delivered; business ones carry Meta's own status.
      status: fromBusiness ? mapHistoryStatus(m.history_context?.status) : 'delivered',
      created_at: createdAt,
      source: 'history_sync',
    }
  })

  const { error } = await db
    .from('messages')
    .upsert(rows, { onConflict: 'conversation_id,message_id', ignoreDuplicates: true })
  if (error) {
    console.error('[coexistence] history insert failed:', error.message)
    return
  }
  const latest = newest as { at: string; text: string } | null
  if (latest) await bumpConversationPreview(db, conv.conversation, latest.text, latest.at)
}

// ------------------------------------------------------------------
// smb_app_state_sync — the Business app's contacts
// ------------------------------------------------------------------

async function handleStateSync(db: Db, config: ConfigRow, value: Record<string, unknown>): Promise<void> {
  for (const raw of arr(value.state_sync)) {
    const item = parseStateSyncItem(raw)
    if (!item) continue
    // Never delete a CRM contact because it was removed from the phone's
    // address book — the CRM may hold deals, tags and history for it.
    if (item.action === 'remove' || item.action === 'unknown') continue
    if (!item.phone && !item.waUserId) continue

    const identity = {
      phone: item.phone,
      waUserId: item.waUserId,
      waParentUserId: null,
      waUsername: item.waUsername,
      name: item.fullName ?? '',
    }
    await findOrCreateContact(db, config.account_id, config.user_id, identity)
  }
}
