import { NextResponse } from 'next/server'
import {
  ForbiddenError,
  UnauthorizedError,
  requireRole,
  toErrorResponse,
} from '@/lib/auth/account'
import { isMediaHeaderKind } from '@/lib/whatsapp/media-header-types'

/**
 * PATCH /api/whatsapp/templates/[id]/media
 *
 * Sets (or changes) the header media link of an IMAGE / VIDEO / DOCUMENT
 * template WITHOUT touching Meta. The link is only the send-time media
 * (`header_media_url`); Meta's approved sample is unaffected, so nothing
 * is resubmitted and the template stays APPROVED. This is the fix for
 * templates pulled in with "Sync from Meta" that arrive without usable
 * media.
 *
 * Body: { header_media_url: string }
 */

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params
    if (!UUID_RE.test(id)) {
      return NextResponse.json({ error: 'Invalid template id.' }, { status: 400 })
    }

    // Same gate as the rest of the template catalog (settings-class data).
    const { supabase, accountId } = await requireRole('admin')

    let body: { header_media_url?: unknown }
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
    }

    const raw = typeof body.header_media_url === 'string' ? body.header_media_url.trim() : ''
    if (!raw) {
      return NextResponse.json({ error: 'A media link is required.' }, { status: 400 })
    }
    try {
      const u = new URL(raw)
      if (u.protocol !== 'http:' && u.protocol !== 'https:') {
        throw new Error('scheme')
      }
    } catch {
      return NextResponse.json(
        { error: 'The media link must be a valid http(s) URL.' },
        { status: 400 },
      )
    }

    const { data: existing, error: lookupErr } = await supabase
      .from('message_templates')
      .select('id, header_type')
      .eq('id', id)
      .eq('account_id', accountId)
      .maybeSingle()
    if (lookupErr || !existing) {
      return NextResponse.json({ error: 'Template not found.' }, { status: 404 })
    }
    if (!isMediaHeaderKind(existing.header_type)) {
      return NextResponse.json(
        { error: 'This template has no image, video or document header.' },
        { status: 400 },
      )
    }

    const { data: row, error: updErr } = await supabase
      .from('message_templates')
      .update({ header_media_url: raw, updated_at: new Date().toISOString() })
      .eq('id', id)
      .eq('account_id', accountId)
      .select()
      .single()
    if (updErr) {
      return NextResponse.json({ error: updErr.message }, { status: 500 })
    }

    return NextResponse.json({ success: true, template: row })
  } catch (error) {
    if (error instanceof UnauthorizedError || error instanceof ForbiddenError) {
      return toErrorResponse(error)
    }
    console.error('Error updating template media:', error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to update media.' },
      { status: 500 },
    )
  }
}
