'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import {
  ArrowLeft,
  Ban,
  Building2,
  CircleCheck,
  Clock,
  Loader2,
  PauseCircle,
  PlayCircle,
  RefreshCw,
  Search,
  ShieldCheck,
  Undo2,
  Users,
  type LucideIcon,
} from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import type { AccountStatus } from '@/lib/account-status'

interface AdminAccount {
  id: string
  name: string
  owner_email: string | null
  owner_name: string | null
  approval_status: AccountStatus
  created_at: string
  paused_at: string | null
  suspended_reason: string | null
}

interface Stats {
  total_users: number
  total_accounts: number
  pending: number
  approved: number
  paused: number
  suspended: number
}

type Action = 'approve' | 'pause' | 'suspend' | 'reinstate'
type Filter = AccountStatus | 'all'

const STATUS: Record<AccountStatus, { label: string; Icon: LucideIcon; text: string; pill: string }> = {
  approved: { label: 'Active', Icon: CircleCheck, text: 'text-emerald-500', pill: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-500' },
  pending: { label: 'Pending', Icon: Clock, text: 'text-sky-500', pill: 'border-sky-500/30 bg-sky-500/10 text-sky-500' },
  paused: { label: 'Paused', Icon: PauseCircle, text: 'text-amber-500', pill: 'border-amber-500/30 bg-amber-500/10 text-amber-500' },
  suspended: { label: 'Suspended', Icon: Ban, text: 'text-red-500', pill: 'border-red-500/30 bg-red-500/10 text-red-500' },
}

const FILTERS: Filter[] = ['all', 'pending', 'approved', 'paused', 'suspended']

const DONE: Record<Exclude<Action, 'reinstate'>, string> = {
  approve: 'Account approved',
  pause: 'Account paused',
  suspend: 'Account suspended',
}

const CONFIRM = {
  pause: {
    title: 'Pause this account?',
    text: 'Everyone in this account can still log in, but will only see the "subscription ended" screen. No data is deleted. Use Renew to activate it again.',
    button: 'Pause account',
  },
  suspend: {
    title: 'Suspend this account?',
    text: 'Everyone in this account loses access and sees the "account suspended" page. No data is deleted.',
    button: 'Suspend account',
  },
}

const formatDate = (iso: string) =>
  new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })

export function AdminAccountsClient() {
  const [accounts, setAccounts] = useState<AdminAccount[]>([])
  const [stats, setStats] = useState<Stats | null>(null)
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const [confirm, setConfirm] = useState<{ account: AdminAccount; action: 'pause' | 'suspend' } | null>(null)
  // Per-row in-flight id so only the clicked row shows a busy state.
  const [busyId, setBusyId] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetch('/api/admin/accounts')
      const payload = await res.json()
      if (!res.ok) throw new Error(payload.error || 'Failed to load accounts')
      setAccounts(payload.accounts)
      setStats(payload.stats)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load accounts')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const act = async (account: AdminAccount, action: Action) => {
    const { id, approval_status: from } = account
    setConfirm(null)
    setBusyId(id)
    try {
      const res = await fetch(`/api/admin/accounts/${id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action }),
      })
      const payload = await res.json()
      if (!res.ok) throw new Error(payload.error || 'Update failed')
      toast.success(
        action !== 'reinstate' ? DONE[action] : from === 'paused' ? 'Subscription renewed, account is active' : 'Account unsuspended',
      )
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Update failed')
    } finally {
      setBusyId(null)
    }
  }

  const needle = query.trim().toLowerCase()
  const visible = accounts.filter(
    (a) =>
      (filter === 'all' || a.approval_status === filter) &&
      (!needle || [a.name, a.owner_name, a.owner_email].some((v) => v?.toLowerCase().includes(needle))),
  )
  const countOf = (f: Filter) => (f === 'all' ? stats?.total_accounts : stats?.[f]) ?? 0

  return (
    <div className="space-y-6">
      <header className="rounded-2xl border border-border bg-gradient-to-br from-primary/20 via-card to-card p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-lg shadow-primary/30">
              <ShieldCheck className="h-6 w-6" />
            </span>
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-foreground">Platform Admin</h1>
              <p className="text-sm text-muted-foreground">Approve signups, pause expired subscriptions and manage access.</p>
            </div>
          </div>
          <div className="flex gap-2">
            <Link
              href="/dashboard"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-background px-3 text-sm text-foreground transition hover:bg-muted"
            >
              <ArrowLeft className="h-4 w-4" /> Back to CRM
            </Link>
            <Button variant="outline" onClick={load} disabled={loading}>
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Refresh
            </Button>
          </div>
        </div>
      </header>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <StatTile label="Total users" value={stats?.total_users} Icon={Users} tone="text-primary" />
        <StatTile label="Accounts" value={stats?.total_accounts} Icon={Building2} tone="text-primary" />
        {(['pending', 'approved', 'paused', 'suspended'] as const).map((s) => (
          <StatTile key={s} label={STATUS[s].label} value={stats?.[s]} Icon={STATUS[s].Icon} tone={STATUS[s].text} />
        ))}
      </div>

      <section className="overflow-hidden rounded-2xl border border-border bg-card">
        <div className="flex flex-col gap-3 border-b border-border p-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap gap-1">
            {FILTERS.map((f) => (
              <button
                key={f}
                type="button"
                aria-pressed={filter === f}
                onClick={() => setFilter(f)}
                className={`rounded-lg px-3 py-1.5 text-sm font-medium transition ${
                  filter === f ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                }`}
              >
                {f === 'all' ? 'All' : STATUS[f].label}
                <span className="ml-1.5 text-xs opacity-70">{countOf(f)}</span>
              </button>
            ))}
          </div>
          <label className="relative block lg:w-72">
            <Search className="absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search name or email"
              aria-label="Search accounts"
              className="h-9 w-full rounded-lg border border-border bg-background pr-3 pl-9 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-primary focus-visible:outline-none"
            />
          </label>
        </div>

        {loading && accounts.length === 0 ? (
          <div className="flex justify-center p-12">
            <Loader2 className="h-6 w-6 animate-spin text-primary" />
          </div>
        ) : visible.length === 0 ? (
          <p className="p-12 text-center text-sm text-muted-foreground">No accounts match.</p>
        ) : (
          <ul className="divide-y divide-border">
            {visible.map((a) => {
              const s = STATUS[a.approval_status]
              const busy = busyId === a.id
              return (
                <li key={a.id} className="flex flex-col gap-3 p-4 transition hover:bg-muted/40 md:flex-row md:items-center">
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/15 text-sm font-semibold text-primary">
                      {a.name.trim().charAt(0).toUpperCase() || '?'}
                    </span>
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-foreground">{a.name}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        {a.owner_name || '—'} · {a.owner_email || 'no email'}
                      </p>
                    </div>
                  </div>
                  <div className="md:w-40">
                    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${s.pill}`}>
                      <s.Icon className="h-3.5 w-3.5" /> {s.label}
                    </span>
                    {a.approval_status === 'paused' && a.paused_at && (
                      <p className="mt-1 text-xs text-muted-foreground">since {formatDate(a.paused_at)}</p>
                    )}
                    {a.approval_status === 'suspended' && a.suspended_reason && (
                      <p className="mt-1 text-xs text-muted-foreground">{a.suspended_reason}</p>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground md:w-28">
                    <span className="md:hidden">Signed up </span>
                    {formatDate(a.created_at)}
                  </p>
                  <div className="flex items-center gap-2 md:w-56 md:justify-end">
                    {busy && <Loader2 className="h-4 w-4 animate-spin text-primary" />}
                    {a.approval_status === 'pending' && (
                      <Button size="sm" disabled={busy} onClick={() => act(a, 'approve')}>
                        <CircleCheck className="h-4 w-4" /> Approve
                      </Button>
                    )}
                    {a.approval_status === 'approved' && (
                      <>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          className="border-amber-500/40 text-amber-500 hover:bg-amber-500/10 hover:text-amber-500"
                          onClick={() => setConfirm({ account: a, action: 'pause' })}
                        >
                          <PauseCircle className="h-4 w-4" /> Pause
                        </Button>
                        <Button size="sm" variant="destructive" disabled={busy} onClick={() => setConfirm({ account: a, action: 'suspend' })}>
                          <Ban className="h-4 w-4" /> Suspend
                        </Button>
                      </>
                    )}
                    {a.approval_status === 'paused' && (
                      <Button
                        size="sm"
                        disabled={busy}
                        className="bg-emerald-600 text-white hover:bg-emerald-500"
                        onClick={() => act(a, 'reinstate')}
                      >
                        <PlayCircle className="h-4 w-4" /> Renew
                      </Button>
                    )}
                    {a.approval_status === 'suspended' && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        className="border-sky-500/40 text-sky-500 hover:bg-sky-500/10 hover:text-sky-500"
                        onClick={() => act(a, 'reinstate')}
                      >
                        <Undo2 className="h-4 w-4" /> Unsuspend
                      </Button>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <Dialog open={confirm !== null} onOpenChange={(o) => !o && setConfirm(null)}>
        <DialogContent className="sm:max-w-md">
          {confirm && (
            <>
              <DialogHeader>
                <DialogTitle>{CONFIRM[confirm.action].title}</DialogTitle>
              </DialogHeader>
              <div className="rounded-lg border border-border bg-muted/40 p-3">
                <p className="font-semibold text-foreground">{confirm.account.name}</p>
                <p className="text-xs text-muted-foreground">{confirm.account.owner_email}</p>
              </div>
              <p className="text-sm text-muted-foreground">{CONFIRM[confirm.action].text}</p>
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => setConfirm(null)}>
                  Cancel
                </Button>
                <Button
                  variant={confirm.action === 'suspend' ? 'destructive' : 'default'}
                  onClick={() => act(confirm.account, confirm.action)}
                >
                  {CONFIRM[confirm.action].button}
                </Button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}

function StatTile({ label, value, Icon, tone }: { label: string; value: number | undefined; Icon: LucideIcon; tone: string }) {
  return (
    <div className="rounded-2xl border border-border bg-card p-4 transition hover:border-primary/40">
      <Icon className={`h-5 w-5 ${tone}`} />
      <p className="mt-3 text-2xl font-bold text-foreground tabular-nums">{value ?? '–'}</p>
      <p className="text-xs text-muted-foreground">{label}</p>
    </div>
  )
}
