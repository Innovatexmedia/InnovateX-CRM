import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit'
import { decrypt } from '@/lib/whatsapp/encryption'
import { planCoexistenceSync } from '@/lib/whatsapp/coexistence'
import { runCoexistenceSync } from '@/lib/whatsapp/coexistence-sync'

/**
 * WhatsApp Business app coexistence status + sync retry.
 *
 *   GET  → { is_coexistence, … } for the Settings panel.
 *   POST → request whichever SMB App Data syncs (contacts, history) have
 *          not been requested yet, if the 24h window is still open. Each
 *          sync can run once, so one already requested is never repeated.
 *
 * Admin or owner only (same as the rest of the connection settings).
 */

const COLUMNS =
  'phone_number_id, access_token, is_coexistence, coexistence_onboarded_at, coexistence_contacts_requested_at, coexistence_history_requested_at, coexistence_history_status, coexistence_history_progress, coexistence_sync_error, coexistence_disconnect_reason'

export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('admin')
    const { data: c, error } = await supabase
      .from('whatsapp_config')
      .select(COLUMNS)
      .eq('account_id', accountId)
      .maybeSingle()
    if (error) {
      // Most likely migration 054 has not been applied yet.
      return NextResponse.json({ is_coexistence: false })
    }
    if (!c || !c.is_coexistence) return NextResponse.json({ is_coexistence: false })

    const plan = planCoexistenceSync({
      onboardedAt: c.coexistence_onboarded_at,
      contactsRequestedAt: c.coexistence_contacts_requested_at,
      historyRequestedAt: c.coexistence_history_requested_at,
    })
    return NextResponse.json({
      is_coexistence: true,
      onboarded_at: c.coexistence_onboarded_at ?? null,
      deadline: plan.deadline,
      contacts_requested: !!c.coexistence_contacts_requested_at,
      history_requested: !!c.coexistence_history_requested_at,
      history_status: c.coexistence_history_status ?? null,
      history_progress: c.coexistence_history_progress ?? null,
      error: c.coexistence_sync_error ?? null,
      disconnect_reason: c.coexistence_disconnect_reason ?? null,
      can_retry: !plan.expired && (plan.contacts || plan.history),
      expired: plan.expired,
    })
  } catch (error) {
    return toErrorResponse(error)
  }
}

export async function POST() {
  try {
    const { supabase, userId, accountId } = await requireRole('admin')

    const limit = checkRateLimit(`coexistence-sync:${userId}`, { limit: 5, windowMs: 60_000 })
    if (!limit.success) return rateLimitResponse(limit)

    const { data: c, error } = await supabase
      .from('whatsapp_config')
      .select(COLUMNS)
      .eq('account_id', accountId)
      .maybeSingle()
    if (error || !c) {
      return NextResponse.json({ error: 'WhatsApp is not connected.' }, { status: 400 })
    }
    if (!c.is_coexistence) {
      return NextResponse.json(
        { error: 'This number was not connected from the WhatsApp Business app.' },
        { status: 400 },
      )
    }

    const result = await runCoexistenceSync({
      db: supabase,
      accountId,
      phoneNumberId: c.phone_number_id,
      accessToken: decrypt(c.access_token),
      state: {
        onboardedAt: c.coexistence_onboarded_at,
        contactsRequestedAt: c.coexistence_contacts_requested_at,
        historyRequestedAt: c.coexistence_history_requested_at,
      },
    })

    if (result.error) {
      return NextResponse.json({ success: false, error: result.error, result }, { status: result.expired ? 409 : 502 })
    }
    return NextResponse.json({ success: true, result })
  } catch (error) {
    console.error('Error in WhatsApp coexistence POST:', error)
    return toErrorResponse(error)
  }
}
