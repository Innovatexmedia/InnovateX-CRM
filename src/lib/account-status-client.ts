import { createClient } from '@/lib/supabase/client'

/**
 * The signed-in user's account state, read fresh from the database.
 * `signedOut` when there is no session; `status: null` if it can't be read.
 */
export async function fetchOwnAccountStatus(): Promise<{
  signedOut: boolean
  status: string | null
  accountName: string | null
}> {
  const supabase = createClient()
  const {
    data: { session },
  } = await supabase.auth.getSession()
  if (!session) return { signedOut: true, status: null, accountName: null }

  const { data: profile } = await supabase
    .from('profiles')
    .select('account_id')
    .eq('user_id', session.user.id)
    .maybeSingle()
  if (!profile?.account_id) return { signedOut: false, status: null, accountName: null }

  const { data: account } = await supabase
    .from('accounts')
    .select('name, approval_status')
    .eq('id', profile.account_id)
    .maybeSingle()
  return {
    signedOut: false,
    status: account?.approval_status ?? null,
    accountName: account?.name ?? null,
  }
}
