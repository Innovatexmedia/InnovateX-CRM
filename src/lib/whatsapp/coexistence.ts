/**
 * Pure helpers for WhatsApp Business app coexistence — no I/O, so the
 * webhook payload handling is unit-testable.
 *
 * Meta docs (Business app onboarding):
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users/
 *
 * Webhook fields involved:
 *   history              — chunks of the chat history (up to 180 days)
 *   smb_app_state_sync   — the Business app's contacts
 *   smb_message_echoes   — messages the business typed on the phone
 *   account_update       — PARTNER_ADDED / PARTNER_REMOVED / ACCOUNT_OFFBOARDED / …
 */

import { normalizePhone } from './phone-utils'
import {
  resolveInboundIdentity,
  type WaContactPayload,
  type WaIdentity,
} from './wa-identity'

/** Window Meta gives us, from onboarding, to request the SMB App Data syncs. */
export const COEXISTENCE_SYNC_WINDOW_MS = 24 * 60 * 60 * 1000

/** Webhook `change.field` values handled by the coexistence handlers. */
const COEXISTENCE_FIELDS = new Set([
  'history',
  'smb_app_state_sync',
  'smb_message_echoes',
  'account_update',
])

export function isCoexistenceWebhookField(field: string): boolean {
  return COEXISTENCE_FIELDS.has(field)
}

// ------------------------------------------------------------------
// Message payloads (history + echoes)
// ------------------------------------------------------------------

/** A message as it appears in `history[].threads[].messages[]` or
 *  `message_echoes[]`. The content lives under a key named after `type`. */
export interface CoexistenceMessage {
  id?: string
  timestamp?: string | number
  type?: string
  from?: string
  from_user_id?: string
  from_parent_user_id?: string
  to?: string
  to_user_id?: string
  to_parent_user_id?: string
  history_context?: { status?: string }
  [key: string]: unknown
}

export interface ParsedContent {
  /** Value for `messages.content_type` (constrained set). */
  contentType: 'text' | 'image' | 'document' | 'audio' | 'video' | 'location' | 'template' | 'interactive'
  contentText: string | null
  /** Meta media id when the message carries downloadable media. */
  mediaId: string | null
  mediaMime: string | null
  fileName: string | null
}

function obj(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}
function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

/** Turn one Meta message into what we store. Never throws. */
export function parseCoexistenceContent(message: CoexistenceMessage): ParsedContent {
  const type = message.type ?? 'text'
  const body = obj(message[type])
  const base: ParsedContent = {
    contentType: 'text',
    contentText: null,
    mediaId: null,
    mediaMime: null,
    fileName: null,
  }

  switch (type) {
    case 'text':
      return { ...base, contentText: str(body.body) }

    case 'image':
    case 'video':
    case 'audio':
    case 'document':
    case 'sticker': {
      const contentType = type === 'sticker' ? 'image' : type
      return {
        ...base,
        contentType,
        contentText: str(body.caption) ?? (type === 'document' ? str(body.filename) : null),
        mediaId: str(body.id),
        mediaMime: str(body.mime_type),
        fileName: type === 'document' ? str(body.filename) : null,
      }
    }

    case 'location': {
      const text = [str(body.name), str(body.address), `${body.latitude},${body.longitude}`]
        .filter(Boolean)
        .join(' - ')
      return { ...base, contentType: 'location', contentText: text }
    }

    // History omits the bytes of media older than 14 days (and sends a
    // follow-up only for recent ones) — keep a visible marker in the thread.
    case 'media_placeholder':
      return { ...base, contentText: '[Media not available]' }

    case 'reaction':
      return { ...base, contentText: str(body.emoji) }

    case 'button':
      return { ...base, contentType: 'interactive', contentText: str(body.text) ?? str(body.payload) }

    case 'interactive': {
      const reply = obj(body.button_reply ?? body.list_reply)
      return {
        ...base,
        contentType: 'interactive',
        contentText: str(reply.title) ?? str(body.body && obj(body.body).text) ?? '[Interactive message]',
      }
    }

    case 'template':
      return { ...base, contentType: 'template', contentText: str(body.name) ? `[Template: ${body.name}]` : '[Template]' }

    default:
      return { ...base, contentText: `[Unsupported message type: ${type}]` }
  }
}

/** Meta timestamps are unix seconds, as a string or number. */
export function metaTimestampToIso(value: string | number | undefined): string {
  const seconds = typeof value === 'number' ? value : parseInt(String(value ?? ''), 10)
  return Number.isFinite(seconds) && seconds > 0
    ? new Date(seconds * 1000).toISOString()
    : new Date().toISOString()
}

/** `history_context.status` → the `messages.status` CHECK set. */
export function mapHistoryStatus(status: string | undefined): 'sent' | 'delivered' | 'read' | 'failed' {
  switch (status) {
    case 'delivered':
      return 'delivered'
    case 'read':
    case 'played':
      return 'read'
    case 'error':
      return 'failed'
    default:
      return 'sent' // sent, pending, or anything unknown
  }
}

// ------------------------------------------------------------------
// Identity
// ------------------------------------------------------------------

/** The customer an echoed (business → customer) message was sent to. */
export function identityFromEcho(
  echo: CoexistenceMessage,
  contacts: WaContactPayload[] | undefined,
): WaIdentity {
  const to = echo.to
  const match =
    contacts?.find(
      (c) =>
        (to && c.wa_id && normalizePhone(c.wa_id) === normalizePhone(to)) ||
        (echo.to_user_id && c.user_id === echo.to_user_id),
    ) ?? contacts?.[0]
  return resolveInboundIdentity(
    { from: to, from_user_id: echo.to_user_id, from_parent_user_id: echo.to_parent_user_id },
    match,
  )
}

export interface HistoryThread {
  id?: string
  context?: { wa_id?: string; user_id?: string; parent_user_id?: string; username?: string }
  messages?: CoexistenceMessage[]
}

/** The customer a history thread belongs to. */
export function identityFromThread(thread: HistoryThread): WaIdentity {
  const ctx = thread.context ?? {}
  // `thread.id` is the customer's phone when no context is supplied.
  const fallbackPhone = !ctx.wa_id && !ctx.user_id && /^\d{6,}$/.test(thread.id ?? '') ? thread.id : undefined
  return resolveInboundIdentity(
    {
      from: ctx.wa_id ?? fallbackPhone,
      from_user_id: ctx.user_id,
      from_parent_user_id: ctx.parent_user_id,
    },
    { profile: { username: ctx.username }, wa_id: ctx.wa_id ?? fallbackPhone, user_id: ctx.user_id, parent_user_id: ctx.parent_user_id },
  )
}

/**
 * Did the BUSINESS send this history message (as opposed to the
 * customer)? History lists both directions in one thread.
 */
export function isHistoryMessageFromBusiness(
  message: CoexistenceMessage,
  thread: HistoryThread,
  businessPhone: string | null | undefined,
): boolean {
  const from = normalizePhone(message.from ?? '')
  const business = normalizePhone(businessPhone ?? '')
  const customerPhone = normalizePhone(thread.context?.wa_id ?? '')

  if (from) {
    if (customerPhone && from === customerPhone) return false
    if (business && from === business) return true
  }
  if (message.from_user_id && thread.context?.user_id) {
    return message.from_user_id !== thread.context.user_id
  }
  // A phone that is neither the customer nor the business: treat a
  // known customer phone as the discriminator, else assume the customer.
  if (from && customerPhone) return true
  return false
}

// ------------------------------------------------------------------
// History progress + errors
// ------------------------------------------------------------------

export interface HistoryChunkMeta {
  phase?: number
  chunk_order?: number
  progress?: number
}

/** `history[].errors[]` code Meta sends when the business turned history sharing off. */
export const HISTORY_DECLINED_CODE = 2593109

export function clampProgress(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return null
  return Math.max(0, Math.min(100, Math.round(n)))
}

// ------------------------------------------------------------------
// account_update
// ------------------------------------------------------------------

export interface AccountUpdateEffect {
  /** `connected` again, `disconnected`, or leave the status alone. */
  status: 'connected' | 'disconnected' | null
  /** Text to record in `coexistence_disconnect_reason` (null clears it). */
  reason: string | null
}

const REASON_LABELS: Record<string, string> = {
  ACCOUNT_DISCONNECTED: 'the account was disconnected',
  BUSINESS_DOWNGRADE: 'the business downgraded its account',
  CHANGE_NUMBER: 'the phone number was changed',
  COMPANION_INACTIVITY: 'the Cloud API side was inactive too long',
  PRIMARY_INACTIVITY: 'the WhatsApp Business app was not opened for 14 days',
  USER_RE_REGISTERED: 'the number was re-registered on a phone',
}

/** What an `account_update` webhook value means for the saved connection. */
export function interpretAccountUpdate(value: unknown): AccountUpdateEffect {
  const v = obj(value)
  const event = str(v.event)
  switch (event) {
    case 'PARTNER_ADDED':
      return { status: 'connected', reason: null }
    case 'ACCOUNT_RECONNECTED':
      return { status: 'connected', reason: null }
    case 'ACCOUNT_OFFBOARDED':
      return {
        status: 'disconnected',
        reason: 'Number was moved off this connection (device change or re-registration). Reconnect it.',
      }
    case 'PARTNER_REMOVED': {
      const info = obj(v.disconnection_info)
      const why = str(info.reason)
      const label = why ? (REASON_LABELS[why] ?? why.toLowerCase().replace(/_/g, ' ')) : null
      return {
        status: 'disconnected',
        reason: label
          ? `Meta removed this connection: ${label}. Reconnect the number.`
          : 'Meta removed this connection. Reconnect the number.',
      }
    }
    default:
      return { status: null, reason: null }
  }
}

// ------------------------------------------------------------------
// Contacts (smb_app_state_sync)
// ------------------------------------------------------------------

export interface StateSyncContact {
  action: 'add' | 'edit' | 'remove' | 'unknown'
  fullName: string | null
  phone: string
  waUserId: string | null
  waUsername: string | null
}

/** Normalise one `state_sync[]` item; returns null for non-contact items. */
export function parseStateSyncItem(item: unknown): StateSyncContact | null {
  const i = obj(item)
  if (i.type !== 'contact') return null
  const c = obj(i.contact)
  const action = i.action === 'add' || i.action === 'edit' || i.action === 'remove' ? i.action : 'unknown'
  const full = str(c.full_name) ?? [str(c.first_name), str(c.last_name)].filter(Boolean).join(' ')
  return {
    action,
    fullName: full || null,
    phone: normalizePhone(str(c.phone_number) ?? ''),
    waUserId: str(c.user_id),
    waUsername: str(c.username),
  }
}

// ------------------------------------------------------------------
// SMB App Data sync planning
// ------------------------------------------------------------------

export interface SyncState {
  onboardedAt: string | null | undefined
  contactsRequestedAt: string | null | undefined
  historyRequestedAt: string | null | undefined
}

export interface SyncPlan {
  /** Contacts sync still has to be requested. */
  contacts: boolean
  /** History sync still has to be requested (always after contacts). */
  history: boolean
  /** The 24h window has closed with work still outstanding. */
  expired: boolean
  /** ISO time the window closes, or null when onboarding time is unknown. */
  deadline: string | null
}

/**
 * Which SMB App Data syncs are still owed. Each sync may run only once,
 * so one already requested is never planned again; and nothing is planned
 * once 24h have passed since onboarding (Meta has disconnected the number
 * by then and the customer has to onboard again).
 */
export function planCoexistenceSync(state: SyncState, now: Date = new Date()): SyncPlan {
  const contacts = !state.contactsRequestedAt
  const history = !state.historyRequestedAt
  const onboarded = state.onboardedAt ? new Date(state.onboardedAt) : null
  const deadlineMs = onboarded ? onboarded.getTime() + COEXISTENCE_SYNC_WINDOW_MS : null
  const deadline = deadlineMs !== null ? new Date(deadlineMs).toISOString() : null
  const expired = deadlineMs !== null && now.getTime() > deadlineMs && (contacts || history)
  return {
    contacts: contacts && !expired,
    history: history && !expired,
    expired,
    deadline,
  }
}
