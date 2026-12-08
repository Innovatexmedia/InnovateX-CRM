/** Account access states (accounts.approval_status). Client- and server-safe. */
export type AccountStatus = 'pending' | 'approved' | 'paused' | 'suspended'

const BLOCKED_PAGES: Partial<Record<AccountStatus, string>> = {
  pending: '/account-pending',
  paused: '/account-paused',
  suspended: '/account-suspended',
}

export const BLOCKED_MESSAGES: Partial<Record<AccountStatus, string>> = {
  pending: 'Account pending approval',
  paused: 'Subscription ended. Account paused',
  suspended: 'Account suspended',
}

/** The page a user in this state is held on, or null if they may use the CRM. */
export function blockedPage(status: string | null | undefined): string | null {
  return BLOCKED_PAGES[status as AccountStatus] ?? null
}
