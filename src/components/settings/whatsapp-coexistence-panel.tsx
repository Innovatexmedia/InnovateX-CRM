'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { AlertTriangle, CheckCircle2, Loader2, Smartphone } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';

interface CoexistenceStatus {
  is_coexistence: boolean;
  deadline?: string | null;
  contacts_requested?: boolean;
  history_requested?: boolean;
  history_status?: 'requested' | 'in_progress' | 'complete' | 'declined' | null;
  history_progress?: number | null;
  error?: string | null;
  disconnect_reason?: string | null;
  can_retry?: boolean;
  expired?: boolean;
}

/**
 * Status of a number connected from the WhatsApp Business app
 * (Coexistence): the contacts / chat-history import and its 24-hour
 * window. Renders nothing for any other connection.
 */
export function WhatsAppCoexistencePanel() {
  const t = useTranslations('Settings.whatsapp');
  const [status, setStatus] = useState<CoexistenceStatus | null>(null);
  const [retrying, setRetrying] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/whatsapp/coexistence', { cache: 'no-store' });
      if (!res.ok) return null;
      return (await res.json()) as CoexistenceStatus;
    } catch {
      return null;
    }
  }, []);

  // setState only inside the promise callback (react-hooks/set-state-in-effect).
  useEffect(() => {
    let cancelled = false;
    void load().then((s) => {
      if (!cancelled && s) setStatus(s);
    });
    return () => {
      cancelled = true;
    };
  }, [load]);

  async function retry() {
    setRetrying(true);
    try {
      const res = await fetch('/api/whatsapp/coexistence', { method: 'POST' });
      const payload = await res.json().catch(() => ({}));
      if (res.ok && payload.success) {
        toast.success(t('coexRetryDone'));
      } else {
        toast.error(payload.error || t('coexRetryFailed'));
      }
      const next = await load();
      if (next) setStatus(next);
    } finally {
      setRetrying(false);
    }
  }

  if (!status?.is_coexistence) return null;

  const historyLine = (() => {
    switch (status.history_status) {
      case 'complete':
        return t('coexHistoryComplete');
      case 'declined':
        return t('coexHistoryDeclined');
      case 'in_progress':
        return t('coexHistoryProgress', { progress: status.history_progress ?? 0 });
      case 'requested':
        return t('coexHistoryRequested');
      default:
        return t('coexHistoryNotStarted');
    }
  })();

  return (
    <Alert className="border-border bg-card/50">
      <div className="flex items-center gap-2">
        <Smartphone className="size-4 text-primary" />
        <AlertTitle className="mb-0 text-foreground">{t('coexTitle')}</AlertTitle>
      </div>
      <AlertDescription className="mt-2 space-y-2 text-muted-foreground">
        <p>{t('coexDesc')}</p>
        <ul className="space-y-1 text-sm">
          <li className="flex items-center gap-2">
            {status.contacts_requested ? (
              <CheckCircle2 className="size-3.5 text-emerald-500" />
            ) : (
              <AlertTriangle className="size-3.5 text-amber-500" />
            )}
            {status.contacts_requested ? t('coexContactsDone') : t('coexContactsPending')}
          </li>
          <li className="flex items-center gap-2">
            {status.history_status === 'complete' ? (
              <CheckCircle2 className="size-3.5 text-emerald-500" />
            ) : status.history_status === 'declined' || !status.history_requested ? (
              <AlertTriangle className="size-3.5 text-amber-500" />
            ) : (
              <Loader2 className="size-3.5 animate-spin text-primary" />
            )}
            {historyLine}
          </li>
        </ul>

        {status.can_retry && status.deadline && (
          <p className="text-xs text-amber-400">
            {t('coexDeadline', { time: new Date(status.deadline).toLocaleString() })}
          </p>
        )}
        {status.expired && <p className="text-xs text-amber-400">{t('coexExpired')}</p>}
        {status.error && <p className="text-xs text-red-400">{status.error}</p>}
        {status.disconnect_reason && (
          <p className="text-xs text-red-400">{t('coexDisconnected', { reason: status.disconnect_reason })}</p>
        )}

        {status.can_retry && (
          <Button size="sm" variant="outline" onClick={retry} disabled={retrying}>
            {retrying && <Loader2 className="size-4 animate-spin" />}
            {retrying ? t('coexRetrying') : t('coexRetry')}
          </Button>
        )}
      </AlertDescription>
    </Alert>
  );
}
