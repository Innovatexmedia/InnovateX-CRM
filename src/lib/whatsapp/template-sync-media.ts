import { isMediaHeaderKind } from '@/lib/whatsapp/media-header-types'

/**
 * Decide what `header_media_url` a template row should carry after
 * "Sync from Meta".
 *
 * For a template created in Meta Business Manager, Meta returns the
 * approved sample in `components[HEADER].example.header_handle[0]` — on
 * read-back that is an https URL (scontent.whatsapp.net), not an upload
 * handle. Using it as the send-time media link means the template can be
 * sent without anyone re-uploading the image.
 *
 * Never overwrites media the user already set (`existingUrl`), and only
 * accepts an http(s) URL — an opaque Resumable-Upload handle is not a
 * usable link. Returns `undefined` when the stored value should be left
 * alone, so the caller can omit the column from its UPDATE.
 */
export function resolveSyncedHeaderMediaUrl(args: {
  headerType: string | null
  metaSample: string | null | undefined
  existingUrl: string | null | undefined
}): string | undefined {
  const { headerType, metaSample, existingUrl } = args
  if (!isMediaHeaderKind(headerType)) return undefined
  if (existingUrl && existingUrl.trim()) return undefined
  const sample = metaSample?.trim()
  if (!sample || !/^https?:\/\//i.test(sample)) return undefined
  return sample
}
