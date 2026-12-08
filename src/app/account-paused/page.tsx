'use client'

import { useCallback, useEffect, useState } from 'react'
import { Loader2, LogOut, Mail, MessageCircle, PauseCircle, RefreshCw, ShieldCheck } from 'lucide-react'
import { toast } from 'sonner'

import { AuthBrand } from '@/components/auth/auth-brand'
import { blockedPage } from '@/lib/account-status'
import { fetchOwnAccountStatus } from '@/lib/account-status-client'
import { createClient } from '@/lib/supabase/client'

// Inlined at build time. A button is shown only for what is configured.
const SUPPORT_WHATSAPP = (process.env.NEXT_PUBLIC_SUPPORT_WHATSAPP ?? '').replace(/\D/g, '')
const SUPPORT_EMAIL = (process.env.NEXT_PUBLIC_SUPPORT_EMAIL ?? '').trim()

const primaryButton =
  'flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-primary text-sm font-semibold text-primary-foreground shadow-lg shadow-primary/30 transition hover:bg-primary-hover'
const secondaryButton =
  'flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-border bg-background/60 text-sm font-medium text-foreground transition hover:bg-muted disabled:opacity-60'

/**
 * The lock screen for a `paused` account (subscription ended). It is a
 * page of its own, not a dismissible overlay: middleware redirects every
 * CRM page here, so there is nothing behind it to reveal. The blurred
 * "app" is decoration only.
 */
export default function AccountPausedPage() {
  const [accountName, setAccountName] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)

  const check = useCallback(async (manual: boolean) => {
    if (manual) setChecking(true)
    const { signedOut, status, accountName } = await fetchOwnAccountStatus()
    if (signedOut) return window.location.replace('/login')
    setAccountName(accountName)
    // Re-activated (or moved to another state): leave this screen.
    if (status && status !== 'paused') {
      return window.location.replace(blockedPage(status) ?? '/dashboard')
    }
    if (manual) {
      setChecking(false)
      toast.info('Your account is still paused. Contact your admin to renew.')
    }
  }, [])

  useEffect(() => {
    const first = setTimeout(() => void check(false), 0)
    const timer = setInterval(() => void check(false), 30_000)
    return () => {
      clearTimeout(first)
      clearInterval(timer)
    }
  }, [check])

  const signOut = async () => {
    await createClient().auth.signOut()
    window.location.replace('/login')
  }

  const renewText = encodeURIComponent(
    `Hi, I want to renew the CRM subscription${accountName ? ` for "${accountName}"` : ''}.`,
  )

  return (
    <main className="relative min-h-screen overflow-hidden bg-background">
      <AppSilhouette />
      <div className="absolute inset-0 bg-background/70 backdrop-blur-md" />

      <div className="relative flex min-h-screen items-center justify-center p-4">
        <section
          role="alertdialog"
          aria-labelledby="paused-title"
          aria-describedby="paused-text"
          className="w-full max-w-md animate-in rounded-3xl bg-gradient-to-b from-primary/60 via-border to-border p-px shadow-2xl shadow-primary/20 duration-500 fade-in-0 zoom-in-95"
        >
          <div className="rounded-[calc(1.5rem-1px)] bg-card px-6 py-8 text-center sm:px-8">
            <AuthBrand />

            <div className="relative mx-auto mt-5 flex h-16 w-16 items-center justify-center">
              <span className="absolute inset-0 animate-ping rounded-full bg-amber-500/20 [animation-duration:2.5s]" />
              <span className="relative flex h-16 w-16 items-center justify-center rounded-full border border-amber-500/40 bg-amber-500/10">
                <PauseCircle className="h-8 w-8 text-amber-500" />
              </span>
            </div>

            <h1 id="paused-title" className="mt-5 text-2xl font-bold tracking-tight text-foreground">
              Your subscription has ended
            </h1>
            <p id="paused-text" className="mt-2 text-sm leading-relaxed text-muted-foreground">
              {accountName ? <strong className="text-foreground">{accountName}</strong> : 'Your account'} is paused.
              Renew your plan with your admin to get back into your CRM.
            </p>

            <p className="mt-4 flex items-center justify-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-foreground">
              <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-500" />
              Your contacts, chats and campaigns are safe.
            </p>

            <div className="mt-6 space-y-2.5">
              {SUPPORT_WHATSAPP && (
                <a
                  href={`https://wa.me/${SUPPORT_WHATSAPP}?text=${renewText}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={primaryButton}
                >
                  <MessageCircle className="h-4 w-4" /> Renew on WhatsApp
                </a>
              )}
              {SUPPORT_EMAIL && (
                <a
                  href={`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent('Renew CRM subscription')}&body=${renewText}`}
                  className={SUPPORT_WHATSAPP ? secondaryButton : primaryButton}
                >
                  <Mail className="h-4 w-4" /> Email your admin
                </a>
              )}
              {!SUPPORT_WHATSAPP && !SUPPORT_EMAIL && (
                <p className="text-sm font-medium text-foreground">Please contact your InnovateX admin to renew.</p>
              )}
              <button type="button" onClick={() => void check(true)} disabled={checking} className={secondaryButton}>
                {checking ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                I have renewed, check again
              </button>
              <button
                type="button"
                onClick={signOut}
                className="mx-auto flex items-center gap-1.5 pt-2 text-sm text-muted-foreground transition hover:text-foreground"
              >
                <LogOut className="h-4 w-4" /> Log out
              </button>
            </div>
          </div>
        </section>
      </div>
    </main>
  )
}

/** A faint, data-free outline of the CRM behind the blur. */
function AppSilhouette() {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 flex select-none">
      <div className="hidden w-60 space-y-3 border-r border-border bg-card p-5 md:block">
        {Array.from({ length: 9 }, (_, i) => (
          <div key={i} className={`h-8 rounded-lg ${i === 1 ? 'bg-primary/40' : 'bg-muted'}`} />
        ))}
      </div>
      <div className="flex-1 space-y-5 p-6">
        <div className="h-10 w-64 rounded-lg bg-muted" />
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {Array.from({ length: 4 }, (_, i) => (
            <div key={i} className="h-28 rounded-2xl border border-border bg-card" />
          ))}
        </div>
        <div className="h-72 rounded-2xl border border-border bg-gradient-to-br from-primary/20 to-card" />
        <div className="h-40 rounded-2xl border border-border bg-card" />
      </div>
    </div>
  )
}
