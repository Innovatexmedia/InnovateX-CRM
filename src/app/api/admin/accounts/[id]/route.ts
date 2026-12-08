// ============================================================
// PATCH /api/admin/accounts/[id] — approve / pause / suspend / reinstate
//
// One endpoint, four actions via `{ action: 'approve' | 'suspend' |
// 'reinstate' }` in the body, rather than three routes — they're the
// same resource transition (accounts.approval_status) with
// different audit fields, and a single handler keeps that logic in
// one place instead of drifting across files.
//
//   approve   — pending|suspended -> approved. Stamps approved_at /
//               approved_by (the calling admin). Clears any prior
//               suspension fields, so re-approving after a suspend
//               doesn't leave a stale suspended_reason visible.
//   suspend   — approved|pending -> suspended. Stamps suspended_at
//               and, optionally, suspended_reason from the body.
//               This is what actually cuts off login — see the
//               middleware.ts gate.
//   pause     — approved -> paused (subscription ended). The user can
//               still sign in but only sees the renewal screen.
//   reinstate — alias for approve, kept as a separate action name in
//               the request so the /admin UI's button label
//               ("Reinstate" on a suspended row vs "Approve" on a
//               pending row) can stay honest about which state it's
//               leaving, even though the resulting write is
//               identical.
// ============================================================

import { NextResponse } from 'next/server'

import { requirePlatformAdmin, NotPlatformAdminError } from '@/lib/admin/auth'
import { supabaseAdmin } from '@/lib/admin/admin-client'

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type Action = 'approve' | 'pause' | 'suspend' | 'reinstate'

function isAction(v: unknown): v is Action {
  return v === 'approve' || v === 'pause' || v === 'suspend' || v === 'reinstate'
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  let admin
  try {
    admin = await requirePlatformAdmin()
  } catch (err) {
    if (err instanceof NotPlatformAdminError) {
      return NextResponse.json({ error: err.message }, { status: err.status })
    }
    throw err
  }

  const { id } = await context.params
  if (!UUID_RE.test(id)) {
    return NextResponse.json({ error: 'Invalid account id.' }, { status: 400 })
  }

  const body = (await request.json().catch(() => null)) as
    | { action?: unknown; reason?: unknown }
    | null
  if (!body || !isAction(body.action)) {
    return NextResponse.json(
      { error: "'action' must be one of: approve, pause, suspend, reinstate" },
      { status: 400 },
    )
  }
  const reason =
    typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim() : null

  const db = supabaseAdmin()
  const now = new Date().toISOString()

  const update =
    body.action === 'pause'
      ? { approval_status: 'paused' as const, paused_at: now }
      : body.action === 'suspend'
        ? {
            approval_status: 'suspended' as const,
            suspended_at: now,
            suspended_reason: reason,
            paused_at: null,
          }
        : {
            // approve + reinstate both land here.
            approval_status: 'approved' as const,
            approved_at: now,
            approved_by: admin.userId,
            suspended_at: null,
            suspended_reason: null,
            paused_at: null,
          }

  let query = db.from('accounts').update(update).eq('id', id)
  // Only an active account can be paused: pausing a pending or suspended
  // one would swap its state for a milder one.
  if (body.action === 'pause') query = query.eq('approval_status', 'approved')
  const { data, error } = await query
    .select('id, name, approval_status, approved_at, suspended_at, suspended_reason, paused_at')
    .maybeSingle()

  if (error) {
    console.error('[api/admin/accounts/[id]] update error:', error)
    return NextResponse.json({ error: 'Failed to update account' }, { status: 500 })
  }
  if (!data) {
    return NextResponse.json({ error: 'Account not found, or not in a state that allows this' }, { status: 404 })
  }

  return NextResponse.json({ account: data })
}