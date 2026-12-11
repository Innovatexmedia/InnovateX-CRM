/**
 * Requests the SMB App Data syncs (contacts, then chat history) after a
 * WhatsApp Business app number is onboarded. Meta disconnects the number
 * if this is not done within 24 hours, and each sync can run only once —
 * so what was already requested is recorded on `whatsapp_config` and is
 * never requested again.
 */

import { MetaApiError, describeMetaError, requestSmbAppData } from './meta-api'
import { planCoexistenceSync, type SyncState } from './coexistence'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any

export type SyncStepResult = 'requested' | 'skipped' | 'failed'

export interface CoexistenceSyncResult {
  contacts: SyncStepResult
  history: SyncStepResult
  /** Human-readable reason when a step failed or the window expired. */
  error: string | null
  expired: boolean
}

export async function runCoexistenceSync(args: {
  /** Client allowed to UPDATE whatsapp_config for this account. */
  db: Db
  accountId: string
  phoneNumberId: string
  accessToken: string
  state: SyncState
  now?: Date
}): Promise<CoexistenceSyncResult> {
  const { db, accountId, phoneNumberId, accessToken, state } = args
  const plan = planCoexistenceSync(state, args.now)
  const result: CoexistenceSyncResult = {
    contacts: 'skipped',
    history: 'skipped',
    error: null,
    expired: plan.expired,
  }

  if (plan.expired) {
    result.error =
      'The 24-hour window to import contacts and chat history has passed. Disconnect and connect the number again to import them.'
    await save(db, accountId, { coexistence_sync_error: result.error })
    return result
  }

  const step = async (syncType: 'smb_app_state_sync' | 'history'): Promise<boolean> => {
    try {
      const { requestId } = await requestSmbAppData({ phoneNumberId, accessToken, syncType })
      const now = new Date().toISOString()
      await save(
        db,
        accountId,
        syncType === 'smb_app_state_sync'
          ? { coexistence_contacts_request_id: requestId, coexistence_contacts_requested_at: now }
          : {
              coexistence_history_request_id: requestId,
              coexistence_history_requested_at: now,
              coexistence_history_status: 'requested',
            },
      )
      return true
    } catch (err) {
      const e = err instanceof MetaApiError ? err : null
      console.error(`[coexistence] ${syncType} request failed:`, describeMetaError(err, 'failed'), {
        code: e?.code,
        subcode: e?.subcode,
        fbtrace_id: e?.fbtraceId,
      })
      result.error = `${syncType === 'history' ? 'Chat history' : 'Contacts'} sync could not be started: ${describeMetaError(err, 'Meta rejected the request.')}`
      return false
    }
  }

  // Contacts first, then history (Meta's documented order).
  if (plan.contacts) {
    const ok = await step('smb_app_state_sync')
    result.contacts = ok ? 'requested' : 'failed'
    if (!ok) {
      await save(db, accountId, { coexistence_sync_error: result.error })
      return result
    }
  }
  if (plan.history) {
    const ok = await step('history')
    result.history = ok ? 'requested' : 'failed'
    if (!ok) {
      await save(db, accountId, { coexistence_sync_error: result.error })
      return result
    }
  }

  await save(db, accountId, { coexistence_sync_error: null })
  return result
}

async function save(db: Db, accountId: string, patch: Record<string, unknown>): Promise<void> {
  const { error } = await db
    .from('whatsapp_config')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('account_id', accountId)
  if (error) console.error('[coexistence] saving sync state failed:', error.message)
}
