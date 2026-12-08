'use client'

import { useEffect } from 'react'

import { blockedPage } from '@/lib/account-status'
import { fetchOwnAccountStatus } from '@/lib/account-status-client'

const CHECK_EVERY_MS = 30_000

/**
 * Middleware only runs on navigation, so a tab left open would keep
 * working after its account is paused. Re-check and lock it. Headless.
 */
export function AccountStatusGuard() {
  useEffect(() => {
    const check = async () => {
      const { status } = await fetchOwnAccountStatus()
      const page = blockedPage(status)
      // A full navigation, so no CRM screen or subscription survives it.
      if (page) window.location.replace(page)
    }
    const timer = setInterval(check, CHECK_EVERY_MS)
    window.addEventListener('focus', check)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', check)
    }
  }, [])
  return null
}
